/**
 * Plugin contract: snapshot · observe · diff · restore.
 * Also hosts span/observation ALS + sandbox binding (shared by SDK + plugins).
 * Reference impls: @alibi/plugin-sql, @alibi/plugin-redis.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { MutationObservation, ReadObservation } from "@alibi/domain";

export type AlibiMode = "off" | "record" | "verify";

export interface SpanContext {
  spanId: string;
  requestId: string;
  projectId: string;
  mode: AlibiMode;
  sessionId?: string;
  runId?: string;
  caseId?: string;
  stepOrder?: number;
  extras?: Record<string, unknown>;
}

export interface SnapshotHandle {
  plugin: string;
  /** Opaque ref written by snapshot(); used by restore(). */
  ref: string;
  createdAt: string;
  /** Inline snapshot payload (tables / keys) for baseline restore. */
  data?: Record<string, unknown>;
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

/* ─── Observation buffer (per-span) ─── */

export class ObservationBuffer {
  mutations: MutationObservation[] = [];
  reads: ReadObservation[] = [];

  clear(): void {
    this.mutations = [];
    this.reads = [];
  }

  addMutation(input: {
    plugin: string;
    op: string;
    target: string;
    before?: unknown;
    after?: unknown;
  }): void {
    this.mutations.push({
      plugin: input.plugin,
      op: input.op,
      target: input.target,
      before: input.before,
      after: input.after,
    });
  }

  addRead(input: {
    plugin: string;
    op: string;
    target: string;
    result?: unknown;
  }): void {
    this.reads.push({
      plugin: input.plugin,
      op: input.op,
      target: input.target,
      result: input.result,
    });
  }
}

interface SpanStore {
  span: SpanContext;
  buffer: ObservationBuffer;
}

const spanAls = new AsyncLocalStorage<SpanStore>();

export function getSpan(): SpanContext | undefined {
  return spanAls.getStore()?.span;
}

export function getBuffer(): ObservationBuffer | undefined {
  return spanAls.getStore()?.buffer;
}

/** Run fn with a fresh span + observation buffer (request middleware). */
export function runWithSpan<T>(span: SpanContext, fn: () => T): T {
  return spanAls.run({ span, buffer: new ObservationBuffer() }, fn);
}

export async function runWithSpanAsync<T>(
  span: SpanContext,
  fn: () => Promise<T>,
): Promise<T> {
  return spanAls.run({ span, buffer: new ObservationBuffer() }, fn);
}

/**
 * Run fn without appending to the current span's observation buffer.
 * Nested ALS keeps the same span but uses a throwaway buffer so demo
 * auto-seed (etc.) does not pollute record/verify mutations.
 */
export function suspendObservations<T>(fn: () => T): T {
  const store = spanAls.getStore();
  if (!store) return fn();
  return spanAls.run({ span: store.span, buffer: new ObservationBuffer() }, fn);
}

export async function suspendObservationsAsync<T>(
  fn: () => Promise<T>,
): Promise<T> {
  const store = spanAls.getStore();
  if (!store) return fn();
  return spanAls.run({ span: store.span, buffer: new ObservationBuffer() }, fn);
}

/* ─── Sandbox binding (isolation modes 1–6) ─── */

export type IsolationMode =
  | "schema_prefix"
  | "dedicated_db"
  | "warm_pool"
  | "docker_session"
  | "k8s_job"
  | "branch_db";

export type DataPlane =
  | "schema_prefix"
  | "dedicated_db"
  | "docker_session"
  | "k8s_job"
  | "branch_db";

export interface SandboxBinding {
  id: string;
  projectId: string;
  mode: string;
  dataPlane: string;
  sqlSchema: string;
  sqlDatabase?: string;
  sqlConnectionString?: string;
  redisPrefix: string;
  redisDb: number;
  redisUrl?: string;
  docker?: Record<string, unknown>;
  k8s?: Record<string, unknown>;
  branch?: Record<string, unknown>;
  recorder?: string;
  extras?: Record<string, unknown>;
}

export function sandboxBindingFromApi(
  payload: Record<string, unknown>,
): SandboxBinding {
  const sql = (payload.sql as Record<string, unknown> | undefined) ?? {};
  const redis = (payload.redis as Record<string, unknown> | undefined) ?? {};
  return {
    id: String(payload.id),
    projectId: String(payload.projectId ?? ""),
    mode: String(payload.mode ?? "schema_prefix"),
    dataPlane: String(
      payload.dataPlane ?? payload.mode ?? "schema_prefix",
    ),
    sqlSchema: String(sql.schema ?? "alibi_sandbox"),
    sqlDatabase: sql.database != null ? String(sql.database) : undefined,
    sqlConnectionString:
      sql.connectionString != null
        ? String(sql.connectionString)
        : undefined,
    redisPrefix: String(redis.prefix ?? "alibi:"),
    redisDb:
      redis.db != null && redis.db !== ""
        ? Number(redis.db)
        : 1,
    redisUrl: redis.url != null ? String(redis.url) : undefined,
    docker: payload.docker as Record<string, unknown> | undefined,
    k8s: payload.k8s as Record<string, unknown> | undefined,
    branch: payload.branch as Record<string, unknown> | undefined,
    recorder: payload.recorder != null ? String(payload.recorder) : undefined,
  };
}

const sandboxAls = new AsyncLocalStorage<SandboxBinding | null>();

export function getSandboxBinding(): SandboxBinding | undefined {
  const v = sandboxAls.getStore();
  return v ?? undefined;
}

export function runWithSandbox<T>(
  binding: SandboxBinding | null | undefined,
  fn: () => T,
): T {
  return sandboxAls.run(binding ?? null, fn);
}

export async function runWithSandboxAsync<T>(
  binding: SandboxBinding | null | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return sandboxAls.run(binding ?? null, fn);
}

export class SandboxSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxSafetyError";
  }
}

/**
 * Fail-closed: a sandbox binding must be active and optionally match expectedId.
 */
export function requirePinnedBinding(expectedId?: string): SandboxBinding {
  const binding = getSandboxBinding();
  if (!binding) {
    throw new SandboxSafetyError(
      "sandbox binding required (fail-closed); missing x-alibi-sandbox-id pin",
    );
  }
  if (expectedId && binding.id !== expectedId) {
    throw new SandboxSafetyError(
      `sandbox pin mismatch: expected ${expectedId}, got ${binding.id}`,
    );
  }
  return binding;
}

/**
 * Cache key that includes schema/DB so pooled clients cannot leak across sandboxes.
 */
export function connectionPinKey(
  binding: SandboxBinding | undefined,
  kind: "sql" | "redis" | string,
): string {
  if (!binding) return `${kind}:unbound`;
  if (kind === "sql") {
    return `sql:${binding.sqlConnectionString ?? ""}#${binding.sqlDatabase ?? ""}#${binding.sqlSchema}`;
  }
  if (kind === "redis") {
    return `redis:${binding.redisUrl ?? ""}#${binding.redisDb}#${binding.redisPrefix}`;
  }
  return `${kind}:${binding.id}`;
}

/* ─── Base plugin with default observe/diff ─── */

function norm(value: unknown): string {
  return JSON.stringify(value, (_k, v) => v, 0);
}

export class BasePlugin implements AlibiPlugin {
  name = "base";

  async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
    return {
      plugin: this.name,
      ref: `${this.name}-empty`,
      createdAt: new Date().toISOString(),
    };
  }

  async observe(_ctx: SpanContext): Promise<ObserveResult> {
    const buf = getBuffer();
    if (!buf) return emptyObserve();
    return {
      mutations: buf.mutations.filter((m) => m.plugin === this.name),
      reads: buf.reads.filter((r) => r.plugin === this.name),
    };
  }

  async diff(
    _ctx: SpanContext,
    expected: ObserveResult,
    actual: ObserveResult,
  ): Promise<DiffResult> {
    const entries: DiffEntry[] = [];
    const expM = expected.mutations ?? [];
    const actM = actual.mutations ?? [];
    if (norm(expM) !== norm(actM)) {
      entries.push({
        target: `${this.name}:mutations`,
        message: "mutation set differs",
        expected: expM,
        actual: actM,
      });
    }
    const expR = expected.reads ?? [];
    const actR = actual.reads ?? [];
    if (norm(expR) !== norm(actR)) {
      entries.push({
        target: `${this.name}:reads`,
        message: "read set differs",
        expected: expR,
        actual: actR,
      });
    }
    return { passed: entries.length === 0, entries };
  }

  async restore(_ctx: SpanContext, _handle: SnapshotHandle): Promise<void> {
    return;
  }
}
