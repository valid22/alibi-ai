/**
 * Plugin contract: snapshot · observe · diff · restore.
 * Reference impls: @alibi/plugin-sql, @alibi/plugin-redis.
 */

import type { MutationObservation, ReadObservation } from "@alibi/domain";

export interface SpanContext {
  spanId: string;
  requestId: string;
  projectId: string;
  mode: "off" | "record" | "verify";
}

export interface SnapshotHandle {
  plugin: string;
  /** Opaque ref written by snapshot(); used by restore(). */
  ref: string;
  createdAt: string;
}

export interface ObserveResult {
  mutations: MutationObservation[];
  reads: ReadObservation[];
}

export interface DiffEntry {
  target: string;
  message: string;
  expected?: unknown;
  actual?: unknown;
}

export interface DiffResult {
  passed: boolean;
  entries: DiffEntry[];
}

/**
 * Every data-plane plugin implements these four operations.
 * TODO: wire real capture around driver clients (pg, ioredis, …).
 */
export interface AlibiPlugin {
  readonly name: string;

  /** Capture a versioned baseline slice for this plugin. */
  snapshot(ctx: SpanContext): Promise<SnapshotHandle>;

  /**
   * Collect mutations + in-span reads for the current request span.
   * Mutations = all state-changing ops; reads = only queries in the span.
   */
  observe(ctx: SpanContext): Promise<ObserveResult>;

  /**
   * Diff expected (case golden) vs actual observe() result.
   * Scope: touched rows/keys + optional watch lists; honor ignore rules upstream.
   */
  diff(
    ctx: SpanContext,
    expected: ObserveResult,
    actual: ObserveResult,
  ): Promise<DiffResult>;

  /** Reset sandbox state to a baseline snapshot handle. */
  restore(ctx: SpanContext, handle: SnapshotHandle): Promise<void>;
}

/** No-op helper for scaffolding / tests. */
export function emptyObserve(): ObserveResult {
  return { mutations: [], reads: [] };
}
