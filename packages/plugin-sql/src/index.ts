/**
 * PostgreSQL plugin stub.
 * TODO: intercept pg / node-postgres (or drizzle) for mutations + span reads;
 * TODO: pg_dump / COPY based snapshot + restore into sandbox schema/DB.
 */

import type {
  AlibiPlugin,
  DiffResult,
  ObserveResult,
  SnapshotHandle,
  SpanContext,
} from "@alibi/plugin-contract";
import { emptyObserve } from "@alibi/plugin-contract";

export interface PostgresPluginOptions {
  /** Connection string for the sandbox DB / schema. */
  connectionString?: string;
  /** Prefer dedicated schema or DB for isolation. */
  schema?: string;
}

export function createPostgresPlugin(
  options: PostgresPluginOptions = {},
): AlibiPlugin {
  const schema = options.schema ?? "alibi_sandbox";

  return {
    name: "postgres",

    async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
      // TODO: dump schema tables into versioned baseline storage
      return {
        plugin: "postgres",
        ref: `postgres://${schema}/baseline-stub`,
        createdAt: new Date().toISOString(),
      };
    },

    async observe(_ctx: SpanContext): Promise<ObserveResult> {
      // TODO: return mutations (INSERT/UPDATE/DELETE/TRUNCATE/DDL-in-span)
      // and reads issued in this span only
      return emptyObserve();
    },

    async diff(
      _ctx: SpanContext,
      expected: ObserveResult,
      actual: ObserveResult,
    ): Promise<DiffResult> {
      // TODO: row-level diff of touched tables; honor ignore rules upstream
      const stubEqual =
        JSON.stringify(expected.mutations) === JSON.stringify(actual.mutations);
      return {
        passed: stubEqual,
        entries: stubEqual
          ? []
          : [
              {
                target: schema,
                message: "postgres stub diff — wire real comparison",
                expected: expected.mutations,
                actual: actual.mutations,
              },
            ],
      };
    },

    async restore(_ctx: SpanContext, handle: SnapshotHandle): Promise<void> {
      // TODO: restore snapshot ref into sandbox schema/DB
      void handle;
    },
  };
}

export default createPostgresPlugin;
