/**
 * PostgreSQL plugin — sandbox schema isolation + query observation.
 *
 * Apps use plugin.execute / plugin.fetch so mutations and in-span reads
 * land in the observation buffer.
 */

import pg from "pg";
import type {
  AlibiPlugin,
  DiffResult,
  ObserveResult,
  SnapshotHandle,
  SpanContext,
} from "@alibi/plugin-contract";
import {
  BasePlugin,
  connectionPinKey,
  emptyObserve,
  getBuffer,
  getSandboxBinding,
} from "@alibi/plugin-contract";

const { Pool } = pg;

const MUTATION_RE =
  /^\s*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP|REPLACE)\b/i;

export interface PostgresPluginOptions {
  connectionString?: string;
  schema?: string;
  tables?: string[];
}

export class PostgresPlugin extends BasePlugin implements AlibiPlugin {
  override name = "postgres";
  connectionString?: string;
  schema: string;
  tables: string[];
  private pools = new Map<string, pg.Pool>();

  constructor(options: PostgresPluginOptions = {}) {
    super();
    this.connectionString = options.connectionString;
    this.schema = options.schema ?? "alibi_sandbox";
    this.tables = options.tables ?? ["orders", "payments", "menu_items"];
  }

  activeSchema(): string {
    const binding = getSandboxBinding();
    if (binding?.sqlSchema) return binding.sqlSchema;
    return this.schema;
  }

  activeConnectionString(): string {
    const binding = getSandboxBinding();
    if (binding?.sqlConnectionString) return binding.sqlConnectionString;
    if (!this.connectionString) {
      throw new Error(
        "DATABASE_URL / connectionString required for postgres plugin",
      );
    }
    return this.connectionString;
  }

  async connect(): Promise<pg.Pool> {
    const dsn = this.activeConnectionString();
    let cacheKey = connectionPinKey(getSandboxBinding(), "sql");
    if (cacheKey === "sql:unbound") {
      cacheKey = `sql:${dsn}#${this.activeSchema()}`;
    } else {
      cacheKey = `${cacheKey}#${dsn}`;
    }
    const existing = this.pools.get(cacheKey);
    if (existing) return existing;
    const pool = new Pool({ connectionString: dsn, max: 5 });
    this.pools.set(cacheKey, pool);
    await this.ensureSchema({ pool, schema: this.activeSchema() });
    return pool;
  }

  async close(): Promise<void> {
    for (const pool of this.pools.values()) {
      await pool.end();
    }
    this.pools.clear();
  }

  async ensureSchema(opts?: {
    pool?: pg.Pool;
    schema?: string;
  }): Promise<void> {
    const pool = opts?.pool ?? (await this.connect());
    const schema = opts?.schema ?? this.activeSchema();
    const client = await pool.connect();
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await client.query(`
        CREATE TABLE IF NOT EXISTS "${schema}".menu_items (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          price_cents INT NOT NULL
        )
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS "${schema}".orders (
          id TEXT PRIMARY KEY,
          drink_id TEXT NOT NULL,
          qty INT NOT NULL,
          status TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS "${schema}".payments (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL REFERENCES "${schema}".orders(id),
          amount_cents INT NOT NULL,
          status TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    } finally {
      client.release();
    }
  }

  /** Rewrite bare table names to schema-qualified forms for demo tables. */
  qualify(sql: string): string {
    const schema = this.activeSchema();
    let out = sql;
    for (const table of this.tables) {
      const re = new RegExp(`(?<![.".\\w])${table}(?![."\\w])`, "gi");
      out = out.replace(re, `"${schema}".${table}`);
    }
    return out;
  }

  isMutation(sql: string): boolean {
    return MUTATION_RE.test(sql);
  }

  targetFromSql(sql: string): string {
    const m = sql.match(
      /\b(?:INTO|UPDATE|FROM|TABLE)\s+"?(?:\w+"?\.)?"?(\w+)"?/i,
    );
    return m?.[1] ?? "unknown";
  }

  /** Convert `$1` style placeholders to pg `$n` (already pg-compatible). */
  async execute(sql: string, ...args: unknown[]): Promise<string> {
    const pool = await this.connect();
    const q = this.qualify(sql);
    const client = await pool.connect();
    try {
      const target = this.targetFromSql(sql);
      let before: unknown = null;
      if (this.isMutation(sql) && this.tables.includes(target)) {
        before = await this.rowSnapshot(client, target, args);
      }
      const result = await client.query(q, args);
      let after: unknown = null;
      if (this.isMutation(sql) && this.tables.includes(target)) {
        after = await this.rowSnapshot(client, target, args);
      }
      const buf = getBuffer();
      if (buf && this.isMutation(sql)) {
        const op = sql.trim().split(/\s+/, 1)[0]!.toUpperCase();
        buf.addMutation({
          plugin: this.name,
          op,
          target,
          before,
          after: after ?? { rowCount: result.rowCount },
        });
      }
      return result.command ?? "OK";
    } finally {
      client.release();
    }
  }

  async fetch(
    sql: string,
    ...args: unknown[]
  ): Promise<Record<string, unknown>[]> {
    const pool = await this.connect();
    const q = this.qualify(sql);
    const result = await pool.query(q, args);
    const rows = result.rows.map((r) => jsonable(r) as Record<string, unknown>);
    const buf = getBuffer();
    if (buf) {
      buf.addRead({
        plugin: this.name,
        op: "SELECT",
        target: this.targetFromSql(sql),
        result: rows,
      });
    }
    return rows;
  }

  async fetchrow(
    sql: string,
    ...args: unknown[]
  ): Promise<Record<string, unknown> | null> {
    const rows = await this.fetch(sql, ...args);
    return rows[0] ?? null;
  }

  private async rowSnapshot(
    client: pg.PoolClient,
    table: string,
    args: unknown[],
  ): Promise<unknown> {
    if (!args.length) return null;
    const pk = args[0];
    if (typeof pk !== "string") return null;
    const schema = this.activeSchema();
    try {
      const res = await client.query(
        `SELECT * FROM "${schema}".${table} WHERE id = $1`,
        [pk],
      );
      return res.rows[0] ? jsonable(res.rows[0]) : null;
    } catch {
      return null;
    }
  }

  override async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
    const pool = await this.connect();
    const schema = this.activeSchema();
    const data: Record<string, Record<string, unknown>[]> = {};
    const client = await pool.connect();
    try {
      for (const table of this.tables) {
        try {
          const res = await client.query(
            `SELECT * FROM "${schema}".${table} ORDER BY id`,
          );
          data[table] = res.rows.map(
            (r) => jsonable(r) as Record<string, unknown>,
          );
        } catch {
          data[table] = [];
        }
      }
    } finally {
      client.release();
    }
    return {
      plugin: this.name,
      ref: `postgres://${schema}/inline`,
      createdAt: new Date().toISOString(),
      data: { tables: data, schema },
    };
  }

  override async observe(_ctx: SpanContext): Promise<ObserveResult> {
    const buf = getBuffer();
    if (!buf) return emptyObserve();
    return {
      mutations: buf.mutations.filter((m) => m.plugin === this.name),
      reads: buf.reads.filter((r) => r.plugin === this.name),
    };
  }

  override async diff(
    ctx: SpanContext,
    expected: ObserveResult,
    actual: ObserveResult,
  ): Promise<DiffResult> {
    return super.diff(ctx, expected, actual);
  }

  override async restore(
    _ctx: SpanContext,
    handle: SnapshotHandle,
  ): Promise<void> {
    const pool = await this.connect();
    const schema = this.activeSchema();
    await this.ensureSchema({ pool, schema });
    const tables =
      ((handle.data?.tables as Record<string, Record<string, unknown>[]>) ??
        {}) ||
      {};
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const table of ["payments", "orders", "menu_items"]) {
        await client.query(`TRUNCATE TABLE "${schema}".${table} CASCADE`);
      }
      for (const table of ["menu_items", "orders", "payments"]) {
        const rows = tables[table] ?? [];
        for (const row of rows) {
          const cols = Object.keys(row);
          if (!cols.length) continue;
          const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
          const colList = cols.map((c) => `"${c}"`).join(", ");
          await client.query(
            `INSERT INTO "${schema}".${table} (${colList}) VALUES (${placeholders})`,
            cols.map((c) => row[c]),
          );
        }
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}

export function createPostgresPlugin(
  options: PostgresPluginOptions = {},
): PostgresPlugin {
  return new PostgresPlugin(options);
}

export default createPostgresPlugin;

function jsonable(obj: unknown): unknown {
  if (obj == null) return obj;
  if (obj instanceof Date) return obj.toISOString();
  if (Array.isArray(obj)) return obj.map(jsonable);
  if (typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] = jsonable(v);
    }
    return out;
  }
  return obj;
}
