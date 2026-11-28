/**
 * Shared Alibi.AI domain types.
 * @see docs/architecture-mvp.md — Workspace → Project → Suite/Case/Step + Baseline + Run
 */

export type Id = string;
export type IsoTimestamp = string;

/** Modes for SDK middleware. Default `off` = zero-overhead path. */
export type AlibiMode = "off" | "record" | "verify";

export interface Workspace {
  id: Id;
  name: string;
  createdAt: IsoTimestamp;
}

/** One integrated product with the Alibi SDK installed. */
export interface Project {
  id: Id;
  workspaceId: Id;
  name: string;
  /** Active baseline version id (optional until first capture). */
  activeBaselineId?: Id;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

/** Versioned SQL+Redis snapshot used for reset-to-baseline. */
export interface Baseline {
  id: Id;
  projectId: Id;
  version: number;
  label?: string;
  /** Schema / plugin fingerprint for drift detection. */
  schemaFingerprint?: string;
  /** Opaque storage refs (filesystem / object store TBD). */
  storageRefs: {
    sql?: string;
    redis?: string;
  };
  createdAt: IsoTimestamp;
}

/** Journey / domain grouping (checkout, auth, …). */
export interface Suite {
  id: Id;
  projectId: Id;
  name: string;
  description?: string;
  createdAt: IsoTimestamp;
}

export type AssertionKind = "equals" | "exists" | "ignore";

export interface Assertion {
  id: Id;
  /** Dot path into observed mutation/read payload. */
  path: string;
  kind: AssertionKind;
  expected?: unknown;
}

/** Selective ignore for volatiles (timestamps, generated ids). */
export interface IgnoreRule {
  path: string;
  reason?: string;
}

export interface MutationObservation {
  plugin: string;
  op: string;
  target: string;
  before?: unknown;
  after?: unknown;
}

export interface ReadObservation {
  plugin: string;
  op: string;
  target: string;
  result?: unknown;
}

/**
 * One inbound API call = one step; plugins attach via request/trace span.
 */
export interface Step {
  id: Id;
  order: number;
  request: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
  };
  response?: {
    status: number;
    body?: unknown;
  };
  mutations: MutationObservation[];
  reads: ReadObservation[];
  assertions: Assertion[];
  ignoreRules: IgnoreRule[];
}

/**
 * Recorded path; pins a baseline version.
 * On failure: approve · re-record · suppress field · fix code.
 */
export interface Case {
  id: Id;
  suiteId: Id;
  projectId: Id;
  name: string;
  tags: string[];
  owner?: string;
  caseVersion: number;
  baselineVersion: number;
  schemaFingerprint?: string;
  steps: Step[];
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export type RunStatus = "pending" | "running" | "passed" | "failed" | "error";

export interface StepDiff {
  stepId: Id;
  passed: boolean;
  /** Human-readable mutation/read diffs for fail surfaces. */
  diffs: Array<{
    plugin: string;
    target: string;
    message: string;
    expected?: unknown;
    actual?: unknown;
  }>;
}

/** Execution of a case or suite; step-level pass/fail + diffs. */
export interface Run {
  id: Id;
  projectId: Id;
  caseId?: Id;
  suiteId?: Id;
  mode: Extract<AlibiMode, "record" | "verify">;
  status: RunStatus;
  baselineVersion?: number;
  stepResults: StepDiff[];
  startedAt: IsoTimestamp;
  finishedAt?: IsoTimestamp;
}

export type RecordSessionStatus = "idle" | "recording" | "stopped";

export interface RecordSession {
  id: Id;
  projectId: Id;
  suiteId?: Id;
  status: RecordSessionStatus;
  steps: Step[];
  startedAt?: IsoTimestamp;
  stoppedAt?: IsoTimestamp;
}
