/**
 * Redis plugin — DB index / key-prefix isolation + observation wrappers.
 * Supports strings, hashes, and streams (parity with Python SDK).
 */

import { createClient, type RedisClientType } from "redis";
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

export interface RedisPluginOptions {
  url?: string;
  prefix?: string;
  db?: number;
}

type RedisClient = RedisClientType;

export class RedisPlugin extends BasePlugin implements AlibiPlugin {
  override name = "redis";
  url?: string;
  prefix: string;
  db: number;
  private clients = new Map<string, RedisClient>();

  constructor(options: RedisPluginOptions = {}) {
    super();
    this.url = options.url;
    this.prefix = options.prefix ?? "alibi:";
    this.db = options.db ?? 1;
  }

  activePrefix(): string {
    const binding = getSandboxBinding();
    if (binding?.redisPrefix) return binding.redisPrefix;
    return this.prefix;
  }

  activeDb(): number {
    const binding = getSandboxBinding();
    if (binding && binding.redisDb != null) return binding.redisDb;
    return this.db;
  }

  activeUrl(): string {
    const binding = getSandboxBinding();
    if (binding?.redisUrl) return binding.redisUrl;
    if (!this.url) {
      throw new Error("REDIS_URL / url required for redis plugin");
    }
    return this.url;
  }

  key(key: string): string {
    const prefix = this.activePrefix();
    if (key.startsWith(prefix)) return key;
    return `${prefix}${key}`;
  }

  async connect(): Promise<RedisClient> {
    const url = this.activeUrl();
    const db = this.activeDb();
    const pin = connectionPinKey(getSandboxBinding(), "redis");
    const cacheKey = `${pin}|${url}#${db}`;
    const existing = this.clients.get(cacheKey);
    if (existing) return existing;
    const client = createClient({
      url,
      database: db,
    }) as RedisClient;
    client.on("error", (err) => {
      console.error("alibi redis client error", err);
    });
    await client.connect();
    this.clients.set(cacheKey, client);
    return client;
  }

  async close(): Promise<void> {
    for (const client of this.clients.values()) {
      await client.quit().catch(() => undefined);
    }
    this.clients.clear();
  }

  async get(key: string): Promise<unknown> {
    const client = await this.connect();
    const full = this.key(key);
    const raw = await client.get(full);
    const result = decode(raw);
    const buf = getBuffer();
    if (buf) {
      buf.addRead({ plugin: this.name, op: "GET", target: key, result });
    }
    return result;
  }

  async set(
    key: string,
    value: unknown,
    opts?: { ex?: number },
  ): Promise<boolean> {
    const client = await this.connect();
    const full = this.key(key);
    const before = decode(await client.get(full));
    const encoded = encode(value);
    if (opts?.ex != null) {
      await client.set(full, encoded, { EX: opts.ex });
    } else {
      await client.set(full, encoded);
    }
    const buf = getBuffer();
    if (buf) {
      buf.addMutation({
        plugin: this.name,
        op: "SET",
        target: key,
        before,
        after: value,
      });
    }
    return true;
  }

  async delete(...keys: string[]): Promise<number> {
    const client = await this.connect();
    const fullKeys = keys.map((k) => this.key(k));
    const befores: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) {
      befores[keys[i]!] = decode(await client.get(fullKeys[i]!));
    }
    const n = fullKeys.length
      ? await client.del(fullKeys)
      : 0;
    const buf = getBuffer();
    if (buf) {
      for (const k of keys) {
        buf.addMutation({
          plugin: this.name,
          op: "DEL",
          target: k,
          before: befores[k],
          after: null,
        });
      }
    }
    return Number(n);
  }

  async hset(key: string, mapping: Record<string, unknown>): Promise<number> {
    const client = await this.connect();
    const full = this.key(key);
    const beforeRaw = await client.hGetAll(full);
    const before =
      beforeRaw && Object.keys(beforeRaw).length
        ? Object.fromEntries(
            Object.entries(beforeRaw).map(([k, v]) => [k, decode(v)]),
          )
        : null;
    const encoded: Record<string, string> = {};
    for (const [k, v] of Object.entries(mapping)) {
      encoded[k] = encode(v);
    }
    const n = await client.hSet(full, encoded);
    const buf = getBuffer();
    if (buf) {
      buf.addMutation({
        plugin: this.name,
        op: "HSET",
        target: key,
        before,
        after: mapping,
      });
    }
    return Number(n);
  }

  async hgetall(key: string): Promise<Record<string, unknown>> {
    const client = await this.connect();
    const full = this.key(key);
    const raw = await client.hGetAll(full);
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw ?? {})) {
      result[k] = decode(v);
    }
    const buf = getBuffer();
    if (buf) {
      buf.addRead({
        plugin: this.name,
        op: "HGETALL",
        target: key,
        result,
      });
    }
    return result;
  }

  async xadd(
    key: string,
    fields: Record<string, unknown>,
    opts?: { id?: string; maxlen?: number },
  ): Promise<string> {
    const client = await this.connect();
    const full = this.key(key);
    const encoded: Record<string, string> = {};
    for (const [k, v] of Object.entries(fields)) {
      encoded[k] = encode(v);
    }
    const entryId = await client.xAdd(
      full,
      opts?.id ?? "*",
      encoded,
      opts?.maxlen != null
        ? { TRIM: { strategy: "MAXLEN", threshold: opts.maxlen } }
        : undefined,
    );
    const buf = getBuffer();
    if (buf) {
      buf.addMutation({
        plugin: this.name,
        op: "XADD",
        target: key,
        before: null,
        after: { id: entryId, fields },
      });
    }
    return String(entryId);
  }

  async xread(
    streams: Record<string, string>,
    opts?: { count?: number; block?: number },
  ): Promise<unknown[]> {
    const client = await this.connect();
    const mapped: Record<string, string> = {};
    for (const [k, v] of Object.entries(streams)) {
      mapped[this.key(k)] = v;
    }
    const raw = await client.xRead(
      Object.entries(mapped).map(([key, id]) => ({ key, id })),
      {
        COUNT: opts?.count,
        BLOCK: opts?.block,
      },
    );
    const prefix = this.activePrefix();
    const result: unknown[] = [];
    for (const stream of raw ?? []) {
      const name = stream.name;
      const short =
        typeof name === "string" && name.startsWith(prefix)
          ? name.slice(prefix.length)
          : name;
      const decodedEntries = stream.messages.map((msg) => [
        msg.id,
        Object.fromEntries(
          Object.entries(msg.message).map(([fk, fv]) => [fk, decode(fv)]),
        ),
      ]);
      result.push([short, decodedEntries]);
    }
    const buf = getBuffer();
    if (buf) {
      buf.addRead({
        plugin: this.name,
        op: "XREAD",
        target: Object.keys(streams).join(","),
        result,
      });
    }
    return result;
  }

  async xrange(
    key: string,
    start = "-",
    end = "+",
    opts?: { count?: number },
  ): Promise<unknown[]> {
    const client = await this.connect();
    const full = this.key(key);
    const raw = await client.xRange(full, start, end, {
      COUNT: opts?.count,
    });
    const result = raw.map((msg) => [
      msg.id,
      Object.fromEntries(
        Object.entries(msg.message).map(([fk, fv]) => [fk, decode(fv)]),
      ),
    ]);
    const buf = getBuffer();
    if (buf) {
      buf.addRead({
        plugin: this.name,
        op: "XRANGE",
        target: key,
        result,
      });
    }
    return result;
  }

  override async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
    const client = await this.connect();
    const prefix = this.activePrefix();
    const db = this.activeDb();
    const keys: string[] = [];
    for await (const k of client.scanIterator({
      MATCH: `${prefix}*`,
      COUNT: 200,
    })) {
      keys.push(String(k));
    }
    const data: Record<string, unknown> = {};
    for (const full of keys) {
      const short = full.startsWith(prefix) ? full.slice(prefix.length) : full;
      const typ = await client.type(full);
      if (typ === "string") {
        data[short] = {
          type: "string",
          value: decode(await client.get(full)),
        };
      } else if (typ === "hash") {
        const raw = await client.hGetAll(full);
        data[short] = {
          type: "hash",
          value: Object.fromEntries(
            Object.entries(raw ?? {}).map(([k, v]) => [k, decode(v)]),
          ),
        };
      } else if (typ === "stream") {
        const entries = await client.xRange(full, "-", "+");
        data[short] = {
          type: "stream",
          value: entries.map((msg) => ({
            id: msg.id,
            fields: Object.fromEntries(
              Object.entries(msg.message).map(([fk, fv]) => [fk, decode(fv)]),
            ),
          })),
        };
      } else {
        data[short] = { type: typ, value: null };
      }
    }
    return {
      plugin: this.name,
      ref: `redis://db${db}/${prefix}`,
      createdAt: new Date().toISOString(),
      data: { keys: data, prefix, db },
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
    const client = await this.connect();
    const prefix = this.activePrefix();
    const toDelete: string[] = [];
    for await (const k of client.scanIterator({
      MATCH: `${prefix}*`,
      COUNT: 200,
    })) {
      toDelete.push(String(k));
    }
    if (toDelete.length) {
      await client.del(toDelete);
    }
    const keys =
      ((handle.data?.keys as Record<
        string,
        { type?: string; value?: unknown }
      >) ??
        {}) ||
      {};
    for (const [short, entry] of Object.entries(keys)) {
      const full = this.key(short);
      const typ = entry.type ?? "string";
      const value = entry.value;
      if (typ === "string") {
        await client.set(full, encode(value));
      } else if (typ === "hash" && value && typeof value === "object") {
        const mapping = value as Record<string, unknown>;
        if (Object.keys(mapping).length) {
          const encoded: Record<string, string> = {};
          for (const [k, v] of Object.entries(mapping)) {
            encoded[k] = encode(v);
          }
          await client.hSet(full, encoded);
        }
      } else if (typ === "stream" && Array.isArray(value)) {
        for (const streamEntry of value as Array<{
          id?: string;
          fields?: Record<string, unknown>;
        }>) {
          const fields = streamEntry.fields;
          const entryId = streamEntry.id ?? "*";
          if (fields && Object.keys(fields).length) {
            const encoded: Record<string, string> = {};
            for (const [k, v] of Object.entries(fields)) {
              encoded[k] = encode(v);
            }
            await client.xAdd(
              full,
              entryId && entryId !== "" ? entryId : "*",
              encoded,
            );
          }
        }
      }
    }
  }
}

export function createRedisPlugin(
  options: RedisPluginOptions = {},
): RedisPlugin {
  return new RedisPlugin(options);
}

export default createRedisPlugin;

function encode(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function decode(raw: string | null | undefined): unknown {
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
