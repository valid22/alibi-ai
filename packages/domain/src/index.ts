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
  /** Opaque object-store refs (local FS or S3-compatible). */
  storageRefs: {
    sql?: string;
    redis?: string;
    /** Combined snapshot object key when using object store. */
    object?: string;
  };
  /** Content checksums for integrity verification. */
  checksums?: BaselineChecksums;
  /** Env this baseline was captured/promoted into. */
  env?: string;
  /** Parent baseline id when rebased after schema drift. */
  rebasedFromId?: Id;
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

/** Browser UI action captured into a case (optional; API steps remain primary). */
export type BrowserActionType =
  | "navigate"
  | "click"
  | "fill"
  | "select"
  | "submit"
  | "wait"
  | "assert_text"
  | "keydown";

export interface BrowserAction {
  type: BrowserActionType;
  url?: string;
  selector?: string;
  value?: string;
  label?: string;
  timestamp: IsoTimestamp;
}

/**
 * One inbound API call = one step; plugins attach via request/trace span.
 * Browser-driven captures may set `source: "browser"` with a `browser` action.
 */
export interface Step {
  id: Id;
  order: number;
  /** Origin of the step — API (default) or browser UI recorder. */
  source?: "api" | "browser";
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
  /** Present when source is browser (or when a browser action preceded an API step). */
  browser?: BrowserAction;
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

/**
 * Isolation modes (architecture lock):
 * 1 schema_prefix — SQL schema + Redis key prefix
 * 2 dedicated_db — dedicated Postgres DB + Redis DB index
 * 3 warm_pool — DEFAULT; checkout a pre-warmed (1) or (2) sandbox
 * 4 docker_session — per-session Docker/compose stack
 * 5 k8s_job — per-session Kubernetes Job/Pod sandbox
 * 6 branch_db — branchable Postgres (+ Redis prefix)
 */
export type IsolationMode =
  | "schema_prefix"
  | "dedicated_db"
  | "warm_pool"
  | "docker_session"
  | "k8s_job"
  | "branch_db";

/** Concrete data-plane kind used by pool members and direct modes 1/2. */
export type SandboxDataPlane = "schema_prefix" | "dedicated_db";

/** Ephemeral create-on-checkout data planes (not warm-pooled). */
export type SandboxEphemeralPlane =
  | "docker_session"
  | "k8s_job"
  | "branch_db";

export type SandboxStatus =
  | "warming"
  | "ready"
  | "checked_out"
  | "releasing"
  | "error";

export interface SandboxSqlBinding {
  schema?: string;
  database?: string;
  connectionString?: string;
}

export interface SandboxRedisBinding {
  prefix?: string;
  db?: number;
  url?: string;
}

export interface SandboxDockerBinding {
  composeProject: string;
  composeFile?: string;
  status?: string;
  endpoints?: {
    postgres?: string;
    redis?: string;
    app?: string;
  };
}

/** Mode 5 — per-session k8s Job/Pod (logical when cluster/kubectl absent). */
export interface SandboxK8sBinding {
  namespace: string;
  jobName: string;
  podName?: string;
  manifestDir?: string;
  status?: string;
  /** Background `kubectl port-forward` PID when NodePort is unreachable from the host. */
  portForwardPid?: number;
  endpoints?: {
    postgres?: string;
    redis?: string;
    app?: string;
  };
}

/**
 * Mode 6 — branchable Postgres + Redis prefix.
 * provider=local uses CREATE DATABASE TEMPLATE (CI-friendly);
 * provider=neon calls Neon API when ALIBI_BRANCH_API_KEY is set.
 */
export interface SandboxBranchBinding {
  provider: "local" | "neon" | string;
  branchId: string;
  parentBranch?: string;
  database?: string;
  status?: string;
  connectionString?: string;
  redisPrefix?: string;
}

/** One isolated data plane checked out to at most one Record session. */
export interface Sandbox {
  id: Id;
  projectId: Id;
  /** Effective isolation for this instance (never warm_pool — that is a checkout strategy). */
  mode: Exclude<IsolationMode, "warm_pool">;
  /** For pool members: underlying (1) or (2); ephemeral modes carry their own plane. */
  dataPlane: SandboxDataPlane | SandboxEphemeralPlane;
  status: SandboxStatus;
  label?: string;
  sessionId?: Id;
  recorder?: string;
  sql: SandboxSqlBinding;
  redis: SandboxRedisBinding;
  docker?: SandboxDockerBinding;
  k8s?: SandboxK8sBinding;
  branch?: SandboxBranchBinding;
  createdAt: IsoTimestamp;
  checkedOutAt?: IsoTimestamp;
}

export interface SandboxPoolConfig {
  projectId: Id;
  /** Default checkout strategy — always warm_pool for V1 product default. */
  defaultMode: IsolationMode;
  /** Underlying kind for warm pool slots. */
  poolDataPlane: SandboxDataPlane;
  /** Target number of ready sandboxes. */
  poolSize: number;
  /**
   * Checked-out sandboxes older than this (ms) are orphans and reaped.
   * Default: 30 minutes (ALIBI_SANDBOX_ORPHAN_TTL_MS).
   */
  orphanTtlMs?: number;
  /**
   * How long checkout waits (with backoff) for a ready slot before overflow create.
   * Default: 0 (immediate overflow). ALIBI_POOL_WAIT_MS.
   */
  poolWaitMs?: number;
  updatedAt: IsoTimestamp;
}

/** Result of one orphan-reaper pass. */
export interface ReaperResult {
  scanned: number;
  reaped: Id[];
  reasons: Record<Id, string>;
  at: IsoTimestamp;
}

export interface RecordSession {
  id: Id;
  projectId: Id;
  suiteId?: Id;
  status: RecordSessionStatus;
  steps: Step[];
  /** Isolation strategy requested at Start (default warm_pool). */
  isolationMode?: IsolationMode;
  /** Checked-out sandbox — Junnu ≠ Laddu. */
  sandboxId?: Id;
  /** Live sessions are private to this recorder until save-case. */
  recorder?: string;
  startedAt?: IsoTimestamp;
  stoppedAt?: IsoTimestamp;
}

/* ─── Auth & tenancy (production foundations) ─── */

export type ActorRole = "admin" | "recorder" | "approver" | "viewer";

export interface Actor {
  id: Id;
  workspaceId: Id;
  displayName: string;
  roles: ActorRole[];
  /** Project ids this actor may access; empty = all in workspace. */
  projectIds?: Id[];
}

export interface ApiKey {
  id: Id;
  workspaceId: Id;
  actorId: Id;
  /** Public prefix for display; secret is hashed at rest. */
  prefix: string;
  secretHash: string;
  label?: string;
  createdAt: IsoTimestamp;
  revokedAt?: IsoTimestamp;
}

export type AuditAction =
  | "approve"
  | "re_record"
  | "activate_baseline"
  | "promote_baseline"
  | "capture_baseline"
  | "rebase_baseline"
  | "save_case"
  | "start_session"
  | "stop_session"
  | "policy_update"
  | "ci_enqueue"
  | "ci_run"
  | "hosted_create"
  | "hosted_provision"
  | "hosted_stop"
  | "browser_step";

export interface AuditEvent {
  id: Id;
  workspaceId: Id;
  projectId?: Id;
  actorId: Id;
  actorName: string;
  action: AuditAction;
  targetType: string;
  targetId: string;
  detail?: Record<string, unknown>;
  createdAt: IsoTimestamp;
}

/* ─── Policy ─── */

export interface ProjectPolicy {
  projectId: Id;
  /** Days to retain runs/sessions before scrub; 0 = keep forever. */
  retentionDays: number;
  /** Scrub PII fields from stored step bodies. */
  piiScrub: boolean;
  /** Extra paths treated as PII (dot paths). */
  piiPaths: string[];
  /** Roles allowed to approve case goldens. */
  approveRoles: ActorRole[];
  /** Env promotion chain (e.g. dev → staging → prod). */
  envPromotion: string[];
  /** Current env label for this project's active baselines. */
  currentEnv: string;
  updatedAt: IsoTimestamp;
}

/* ─── Baseline object storage ─── */

export interface BaselineChecksums {
  /** sha256 of the serialized snapshot payload. */
  snapshotSha256?: string;
  sql?: string;
  redis?: string;
}

export interface BaselineMigrateHook {
  fromFingerprint: string;
  toFingerprint: string;
  /** Named strategy: copy | rebase | custom. */
  strategy: "copy" | "rebase" | "custom";
  note?: string;
}

/* ─── CI verify jobs ─── */

export type CiVerifyMode = "immediate" | "queued";
export type CiJobStatus =
  | "queued"
  | "running"
  | "passed"
  | "failed"
  | "cancelled"
  | "error";

export interface CiVerifyJob {
  id: Id;
  projectId: Id;
  mode: CiVerifyMode;
  status: CiJobStatus;
  /** GitHub PR number or push SHA context. */
  trigger: {
    kind: "pull_request" | "push" | "manual" | "batch";
    ref?: string;
    sha?: string;
    prNumber?: number;
  };
  caseIds: Id[];
  runIds: Id[];
  /** Absolute or relative paths for artifacts. */
  artifacts?: {
    junit?: string;
    sarif?: string;
  };
  queuedAt: IsoTimestamp;
  startedAt?: IsoTimestamp;
  finishedAt?: IsoTimestamp;
  batchId?: Id;
}

/* ─── Hosted environments (optional managed staging) ─── */

export type HostedEnvProvider = "compose" | "managed" | "byo";
export type HostedEnvStatus =
  | "pending"
  | "provisioning"
  | "ready"
  | "error"
  | "stopped";

export interface HostedEnvironmentEndpoints {
  app?: string;
  postgres?: string;
  redis?: string;
  controlPlane?: string;
  kafka?: string;
  s3?: string;
}

/**
 * Optional Alibi-managed (or compose-templated) staging environment.
 * Users may still BYO staging; this is the hosted path when enabled.
 */
export interface HostedEnvironment {
  id: Id;
  projectId: Id;
  name: string;
  status: HostedEnvStatus;
  provider: HostedEnvProvider;
  region?: string;
  isolationMode?: IsolationMode;
  endpoints?: HostedEnvironmentEndpoints;
  /** Opaque provider config / template vars (no secrets). */
  config?: Record<string, unknown>;
  lastError?: string;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

/** Config file shape for hosted env templates (see docker/hosted.example.json). */
export interface HostedEnvTemplate {
  version: 1;
  provider: HostedEnvProvider;
  name: string;
  region?: string;
  isolationMode?: IsolationMode;
  composeFile?: string;
  services?: {
    app?: { image?: string; port?: number };
    postgres?: { image?: string; database?: string };
    redis?: { image?: string; db?: number };
    kafka?: { image?: string };
    minio?: { image?: string; bucket?: string };
  };
  env?: Record<string, string>;
}
