/**
 * Redis plugin stub.
 * TODO: wrap ioredis/node-redis for SET/DEL/… mutations + span GETs;
 * TODO: snapshot via DUMP/SCAN under prefix or dedicated DB index; restore likewise.
 */

import type {
  AlibiPlugin,
  DiffResult,
  ObserveResult,
  SnapshotHandle,
  SpanContext,
} from "@alibi/plugin-contract";
import { emptyObserve } from "@alibi/plugin-contract";

export interface RedisPluginOptions {
  url?: string;
  /** Isolation via key prefix and/or DB index. */
  prefix?: string;
  db?: number;
}

export function createRedisPlugin(
  options: RedisPluginOptions = {},
): AlibiPlugin {
  const prefix = options.prefix ?? "alibi:";
  const db = options.db ?? 1;

  return {
    name: "redis",

    async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
      // TODO: SCAN prefix / SELECT db and persist key values
      return {
        plugin: "redis",
        ref: `redis://db${db}/${prefix}baseline-stub`,
        createdAt: new Date().toISOString(),
      };
    },

    async observe(_ctx: SpanContext): Promise<ObserveResult> {
      // TODO: collect SET/DEL/HSET/… mutations and in-span reads
      return emptyObserve();
    },

    async diff(
      _ctx: SpanContext,
      expected: ObserveResult,
      actual: ObserveResult,
    ): Promise<DiffResult> {
      // TODO: key-level diff for touched keys + watch lists
      const stubEqual =
        JSON.stringify(expected.mutations) === JSON.stringify(actual.mutations);
      return {
        passed: stubEqual,
        entries: stubEqual
          ? []
          : [
              {
                target: `${prefix}*`,
                message: "redis stub diff — wire real comparison",
                expected: expected.mutations,
                actual: actual.mutations,
              },
            ],
      };
    },

    async restore(_ctx: SpanContext, handle: SnapshotHandle): Promise<void> {
      // TODO: flush prefix/db then restore snapshot keys
      void handle;
    },
  };
}

export default createRedisPlugin;
