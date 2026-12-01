/**
 * Sandbox isolation: modes 1–4.
 * Default checkout = warm pool (3) of pre-warmed schema_prefix or dedicated_db slots.
 */

import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";
import type {
  IsolationMode,
  RecordSession,
  ReaperResult,
  Sandbox,
  SandboxDataPlane,
  SandboxPoolConfig,
} from "@alibi/domain";
import { db, persist, stopSession } from "./memory.js";

const now = () => new Date().toISOString();

const DEFAULT_ORPHAN_TTL_MS = Number(
  process.env.ALIBI_SANDBOX_ORPHAN_TTL_MS ?? 30 * 60 * 1000,
);
const DEFAULT_POOL_WAIT_MS = Number(process.env.ALIBI_POOL_WAIT_MS ?? 0);
const DEFAULT_REAP_INTERVAL_MS = Number(
  process.env.ALIBI_SANDBOX_REAP_INTERVAL_MS ?? 60_000,
);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Exponential backoff with full jitter (ms). */
export function poolBackoffMs(
  attempt: number,
  opts?: { baseMs?: number; maxMs?: number },
): number {
  const base = opts?.baseMs ?? 50;
  const max = opts?.maxMs ?? 2_000;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt));
  return Math.floor(Math.random() * (exp + 1));
}

export function defaultOrphanTtlMs(): number {
  return DEFAULT_ORPHAN_TTL_MS;
}

export function defaultReapIntervalMs(): number {
  return DEFAULT_REAP_INTERVAL_MS;
}

const ADMIN_DATABASE_URL =
  process.env.ALIBI_ADMIN_DATABASE_URL ||
  process.env.DATABASE_URL ||
  "postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox";

const REDIS_BASE_URL =
  process.env.ALIBI_REDIS_BASE_URL ||
  process.env.REDIS_URL ||
  "redis://127.0.0.1:6379/0";

const COMPOSE_SANDBOX_FILE =
  process.env.ALIBI_SANDBOX_COMPOSE_FILE ||
  path.resolve(process.cwd(), "../../docker-compose.sandbox.yml");

let schemaSeq = 0;
let dbSeq = 0;
let redisDbSeq = 1; // reserve 0 for shared; pool uses 2+
let dockerSeq = 0;

function basePgUrl(): URL {
  try {
    return new URL(ADMIN_DATABASE_URL);
  } catch {
    return new URL("postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox");
  }
}

function redisUrlForDb(dbIndex: number): string {
  try {
    const u = new URL(REDIS_BASE_URL);
    u.pathname = `/${dbIndex}`;
    return u.toString();
  } catch {
    return `redis://127.0.0.1:6379/${dbIndex}`;
  }
}

function connectionForDatabase(database: string): string {
  const u = basePgUrl();
  u.pathname = `/${database}`;
  return u.toString();
}

export function ensurePoolConfig(projectId: string): SandboxPoolConfig {
  let cfg = db.poolConfigs.get(projectId);
  if (!cfg) {
    cfg = {
      projectId,
      defaultMode: "warm_pool",
      poolDataPlane: (process.env.ALIBI_POOL_DATA_PLANE as SandboxDataPlane) ||
        "schema_prefix",
      poolSize: Number(process.env.ALIBI_POOL_SIZE ?? 4),
      orphanTtlMs: DEFAULT_ORPHAN_TTL_MS,
      poolWaitMs: DEFAULT_POOL_WAIT_MS,
      updatedAt: now(),
    };
    db.poolConfigs.set(projectId, cfg);
    persist();
  } else {
    if (cfg.orphanTtlMs == null) cfg.orphanTtlMs = DEFAULT_ORPHAN_TTL_MS;
    if (cfg.poolWaitMs == null) cfg.poolWaitMs = DEFAULT_POOL_WAIT_MS;
  }
  return cfg;
}

export function configurePool(
  projectId: string,
  opts: {
    poolSize?: number;
    poolDataPlane?: SandboxDataPlane;
    defaultMode?: IsolationMode;
    orphanTtlMs?: number;
    poolWaitMs?: number;
  },
): SandboxPoolConfig {
  const cfg = ensurePoolConfig(projectId);
  if (opts.poolSize != null) cfg.poolSize = opts.poolSize;
  if (opts.poolDataPlane) cfg.poolDataPlane = opts.poolDataPlane;
  if (opts.defaultMode) cfg.defaultMode = opts.defaultMode;
  if (opts.orphanTtlMs != null) cfg.orphanTtlMs = opts.orphanTtlMs;
  if (opts.poolWaitMs != null) cfg.poolWaitMs = opts.poolWaitMs;
  cfg.updatedAt = now();
  persist();
  return cfg;
}

function buildSchemaPrefixSandbox(projectId: string, label?: string): Sandbox {
  schemaSeq += 1;
  const slot = `s${schemaSeq}`;
  const schema = `alibi_${slot}`;
  const prefix = `alibi:${slot}:`;
  return {
    id: randomUUID(),
    projectId,
    mode: "schema_prefix",
    dataPlane: "schema_prefix",
    status: "ready",
    label: label ?? `schema/${slot}`,
    sql: {
      schema,
      database: basePgUrl().pathname.replace(/^\//, "") || "alibi_sandbox",
      connectionString: ADMIN_DATABASE_URL,
    },
    redis: {
      prefix,
      db: 1,
      url: redisUrlForDb(1),
    },
    createdAt: now(),
  };
}

function buildDedicatedDbSandbox(projectId: string, label?: string): Sandbox {
  dbSeq += 1;
  redisDbSeq += 1;
  const slot = `d${dbSeq}`;
  const database = `alibi_sbx_${slot}`;
  const redisDb = redisDbSeq;
  return {
    id: randomUUID(),
    projectId,
    mode: "dedicated_db",
    dataPlane: "dedicated_db",
    status: "ready",
    label: label ?? `db/${slot}`,
    sql: {
      schema: "public",
      database,
      connectionString: connectionForDatabase(database),
    },
    redis: {
      prefix: "alibi:",
      db: redisDb,
      url: redisUrlForDb(redisDb),
    },
    createdAt: now(),
  };
}

function buildDockerSandbox(projectId: string, label?: string): Sandbox {
  dockerSeq += 1;
  const slot = `x${dockerSeq}`;
  const composeProject = `alibi-sbx-${slot}`;
  const pgPort = 5432 + dockerSeq;
  const redisPort = 6379 + dockerSeq;
  const appPort = 4200 + dockerSeq;
  return {
    id: randomUUID(),
    projectId,
    mode: "docker_session",
    dataPlane: "docker_session",
    status: "warming",
    label: label ?? `docker/${slot}`,
    sql: {
      schema: "alibi_sandbox",
      database: "alibi_sandbox",
      connectionString: `postgres://alibi:alibi@127.0.0.1:${pgPort}/alibi_sandbox`,
    },
    redis: {
      prefix: "alibi:",
      db: 1,
      url: `redis://127.0.0.1:${redisPort}/1`,
    },
    docker: {
      composeProject,
      composeFile: COMPOSE_SANDBOX_FILE,
      status: "pending",
      endpoints: {
        postgres: `127.0.0.1:${pgPort}`,
        redis: `127.0.0.1:${redisPort}`,
        app: `http://127.0.0.1:${appPort}`,
      },
    },
    createdAt: now(),
  };
}

/** Best-effort provision for dedicated DB (CREATE DATABASE). No-op if unavailable. */
export function provisionDedicatedDatabase(database: string): { ok: boolean; detail?: string } {
  // Use psql when present; ignore failures in unit tests / CI without Postgres.
  const admin = ADMIN_DATABASE_URL;
  const result = spawnSync(
    "psql",
    [admin, "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE ${database}`],
    { encoding: "utf8" },
  );
  if (result.status === 0) return { ok: true };
  const err = (result.stderr || result.stdout || "").trim();
  if (/already exists/i.test(err)) return { ok: true, detail: "exists" };
  return { ok: false, detail: err || `exit ${result.status}` };
}

/** Best-effort schema create for mode 1. */
export function provisionSchema(schema: string): { ok: boolean; detail?: string } {
  const sql = `CREATE SCHEMA IF NOT EXISTS "${schema}"`;
  const result = spawnSync(
    "psql",
    [ADMIN_DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-c", sql],
    { encoding: "utf8" },
  );
  if (result.status === 0) return { ok: true };
  return {
    ok: false,
    detail: (result.stderr || result.stdout || "").trim() || `exit ${result.status}`,
  };
}

function tryDockerComposeUp(sandbox: Sandbox): void {
  if (!sandbox.docker) return;
  const file = sandbox.docker.composeFile || COMPOSE_SANDBOX_FILE;
  const project = sandbox.docker.composeProject;
  const ep = sandbox.docker.endpoints;
  const env = {
    ...process.env,
    COMPOSE_PROJECT_NAME: project,
    ALIBI_SBX_PG_PORT: String(ep?.postgres?.split(":")[1] ?? 5432),
    ALIBI_SBX_REDIS_PORT: String(ep?.redis?.split(":")[1] ?? 6379),
    ALIBI_SBX_APP_PORT: String(ep?.app?.match(/:(\d+)/)?.[1] ?? 4200),
  };
  const result = spawnSync(
    "docker",
    ["compose", "-f", file, "-p", project, "up", "-d", "--build"],
    { encoding: "utf8", env, timeout: 120_000 },
  );
  if (result.status === 0) {
    sandbox.docker.status = "up";
    sandbox.status = "ready";
  } else {
    sandbox.docker.status = "skipped";
    sandbox.status = "ready"; // still usable as logical binding when docker absent
    sandbox.docker.status =
      result.error?.message ||
      (result.stderr || "").trim().slice(0, 200) ||
      "docker unavailable — logical sandbox only";
  }
}

function tryDockerComposeDown(sandbox: Sandbox): void {
  if (!sandbox.docker) return;
  const file = sandbox.docker.composeFile || COMPOSE_SANDBOX_FILE;
  spawnSync(
    "docker",
    ["compose", "-f", file, "-p", sandbox.docker.composeProject, "down", "-v"],
    { encoding: "utf8", timeout: 60_000 },
  );
  sandbox.docker.status = "down";
}

export function createSandbox(
  projectId: string,
  mode: SandboxDataPlane | "docker_session",
  opts?: { label?: string; provision?: boolean },
): Sandbox {
  const provision = opts?.provision !== false;
  let sandbox: Sandbox;
  if (mode === "schema_prefix") {
    sandbox = buildSchemaPrefixSandbox(projectId, opts?.label);
    if (provision && sandbox.sql.schema) {
      provisionSchema(sandbox.sql.schema);
    }
  } else if (mode === "dedicated_db") {
    sandbox = buildDedicatedDbSandbox(projectId, opts?.label);
    if (provision && sandbox.sql.database) {
      provisionDedicatedDatabase(sandbox.sql.database);
    }
  } else {
    sandbox = buildDockerSandbox(projectId, opts?.label);
    if (provision) {
      tryDockerComposeUp(sandbox);
    } else {
      sandbox.status = "ready";
      if (sandbox.docker) sandbox.docker.status = "logical";
    }
  }
  db.sandboxes.set(sandbox.id, sandbox);
  persist();
  return sandbox;
}

/** Fill warm pool to configured size with ready slots. */
export function warmPool(projectId: string): {
  config: SandboxPoolConfig;
  ready: number;
  created: Sandbox[];
} {
  const cfg = ensurePoolConfig(projectId);
  const ready = [...db.sandboxes.values()].filter(
    (s) =>
      s.projectId === projectId &&
      s.status === "ready" &&
      s.dataPlane === cfg.poolDataPlane,
  );
  const created: Sandbox[] = [];
  while (ready.length + created.length < cfg.poolSize) {
    created.push(createSandbox(projectId, cfg.poolDataPlane));
  }
  persist();
  return {
    config: cfg,
    ready: ready.length + created.length,
    created,
  };
}

export function listSandboxes(projectId: string): Sandbox[] {
  return [...db.sandboxes.values()].filter((s) => s.projectId === projectId);
}

export function getSandbox(id: string): Sandbox | undefined {
  return db.sandboxes.get(id);
}

function findReadyPoolMember(
  projectId: string,
  dataPlane: SandboxDataPlane,
): Sandbox | undefined {
  return [...db.sandboxes.values()].find(
    (s) =>
      s.projectId === projectId &&
      s.status === "ready" &&
      s.dataPlane === dataPlane,
  );
}

/** Sync checkout (immediate overflow create when warm pool empty). */
export function checkoutSandbox(
  projectId: string,
  opts: {
    isolationMode?: IsolationMode;
    sessionId: string;
    recorder?: string;
  },
): Sandbox {
  const cfg = ensurePoolConfig(projectId);
  const mode = opts.isolationMode ?? cfg.defaultMode;

  if (mode === "k8s_job" || mode === "branch_db") {
    throw new Error(
      `isolation mode ${mode} is roadmap-only (not shipped in V1)`,
    );
  }

  let sandbox: Sandbox | undefined;

  if (mode === "warm_pool") {
    warmPool(projectId);
    sandbox = findReadyPoolMember(projectId, cfg.poolDataPlane);
    if (!sandbox) {
      sandbox = createSandbox(projectId, cfg.poolDataPlane);
    }
  } else if (mode === "schema_prefix") {
    sandbox = createSandbox(projectId, "schema_prefix");
  } else if (mode === "dedicated_db") {
    sandbox = createSandbox(projectId, "dedicated_db");
  } else if (mode === "docker_session") {
    sandbox = createSandbox(projectId, "docker_session");
  }

  if (!sandbox) throw new Error("failed to allocate sandbox");

  sandbox.status = "checked_out";
  sandbox.sessionId = opts.sessionId;
  sandbox.recorder = opts.recorder;
  sandbox.checkedOutAt = now();
  db.sandboxes.set(sandbox.id, sandbox);
  persist();
  return sandbox;
}

/**
 * Async checkout: wait with exponential backoff for a ready warm-pool slot
 * before overflow-creating. Used when poolWaitMs > 0.
 */
export async function checkoutSandboxAsync(
  projectId: string,
  opts: {
    isolationMode?: IsolationMode;
    sessionId: string;
    recorder?: string;
    poolWaitMs?: number;
    nowMs?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
  },
): Promise<Sandbox> {
  const cfg = ensurePoolConfig(projectId);
  const mode = opts.isolationMode ?? cfg.defaultMode;
  const waitBudget =
    opts.poolWaitMs ?? cfg.poolWaitMs ?? DEFAULT_POOL_WAIT_MS;
  const clock = opts.nowMs ?? Date.now;
  const sleeper = opts.sleepFn ?? sleep;

  // Non-warm or zero wait: sync path (also rejects roadmap modes).
  if (mode !== "warm_pool" || waitBudget <= 0) {
    return checkoutSandbox(projectId, opts);
  }

  warmPool(projectId);
  const started = clock();
  let attempt = 0;
  let sandbox = findReadyPoolMember(projectId, cfg.poolDataPlane);
  while (!sandbox && clock() - started < waitBudget) {
    const delay = poolBackoffMs(attempt);
    const remaining = waitBudget - (clock() - started);
    if (remaining <= 0) break;
    await sleeper(Math.min(delay, remaining));
    attempt += 1;
    // Reap orphans mid-wait so stuck checkouts free slots.
    reapOrphans(projectId, { nowMs: clock });
    warmPool(projectId);
    sandbox = findReadyPoolMember(projectId, cfg.poolDataPlane);
  }
  if (!sandbox) {
    sandbox = createSandbox(projectId, cfg.poolDataPlane);
  }

  sandbox.status = "checked_out";
  sandbox.sessionId = opts.sessionId;
  sandbox.recorder = opts.recorder;
  sandbox.checkedOutAt = now();
  db.sandboxes.set(sandbox.id, sandbox);
  persist();
  return sandbox;
}

/** Idempotent release — already-ready / missing after docker delete is OK. */
export function releaseSandbox(sandboxId: string): Sandbox {
  const sandbox = db.sandboxes.get(sandboxId);
  if (!sandbox) throw new Error("sandbox not found");
  if (sandbox.status === "ready" && !sandbox.sessionId) {
    return sandbox;
  }
  sandbox.status = "releasing";
  sandbox.sessionId = undefined;
  sandbox.recorder = undefined;
  sandbox.checkedOutAt = undefined;

  if (sandbox.mode === "docker_session") {
    tryDockerComposeDown(sandbox);
    sandbox.status = "ready"; // recycled logical slot; next checkout may recreate
    // For docker, destroy and drop from pool — next docker_session creates fresh
    db.sandboxes.delete(sandbox.id);
    persist();
    return sandbox;
  }

  // Pool members return to ready
  sandbox.status = "ready";
  db.sandboxes.set(sandbox.id, sandbox);
  persist();
  return sandbox;
}

function isOrphan(
  sandbox: Sandbox,
  opts: { orphanTtlMs: number; nowMs: number },
): { orphan: boolean; reason?: string } {
  if (sandbox.status !== "checked_out") {
    return { orphan: false };
  }
  const session = sandbox.sessionId
    ? db.sessions.get(sandbox.sessionId)
    : undefined;
  if (!sandbox.sessionId || !session) {
    return { orphan: true, reason: "missing_session" };
  }
  if (session.status === "stopped") {
    return { orphan: true, reason: "session_stopped" };
  }
  const checkedOutAt = sandbox.checkedOutAt
    ? Date.parse(sandbox.checkedOutAt)
    : NaN;
  if (
    Number.isFinite(checkedOutAt) &&
    opts.nowMs - checkedOutAt >= opts.orphanTtlMs
  ) {
    return { orphan: true, reason: "ttl_exceeded" };
  }
  return { orphan: false };
}

/**
 * Reclaim orphaned checked-out sandboxes for a project (or all projects).
 * Orphans: missing/stopped session, or checkedOutAt older than orphan TTL.
 * TTL orphans also force-stop the stuck recording session (idempotent).
 */
export function reapOrphans(
  projectId?: string,
  opts?: { orphanTtlMs?: number; nowMs?: () => number },
): ReaperResult {
  const clock = opts?.nowMs ?? Date.now;
  const atMs = clock();
  const reaped: string[] = [];
  const reasons: Record<string, string> = {};
  let scanned = 0;

  for (const sandbox of db.sandboxes.values()) {
    if (projectId && sandbox.projectId !== projectId) continue;
    scanned += 1;
    const cfg = ensurePoolConfig(sandbox.projectId);
    const orphanTtlMs =
      opts?.orphanTtlMs ?? cfg.orphanTtlMs ?? DEFAULT_ORPHAN_TTL_MS;
    const check = isOrphan(sandbox, { orphanTtlMs, nowMs: atMs });
    if (!check.orphan) continue;

    if (
      check.reason === "ttl_exceeded" &&
      sandbox.sessionId &&
      db.sessions.get(sandbox.sessionId)?.status === "recording"
    ) {
      try {
        stopSession(sandbox.sessionId);
      } catch {
        /* session may already be gone */
      }
    }

    try {
      releaseSandbox(sandbox.id);
      reaped.push(sandbox.id);
      reasons[sandbox.id] = check.reason ?? "orphan";
    } catch {
      /* docker delete race — ignore */
    }
  }

  if (reaped.length) persist();
  return {
    scanned,
    reaped,
    reasons,
    at: new Date(atMs).toISOString(),
  };
}

let reaperTimer: ReturnType<typeof setInterval> | null = null;

/** Start background orphan reaper (no-op if already running or interval <= 0). */
export function startSandboxReaper(opts?: {
  intervalMs?: number;
  orphanTtlMs?: number;
}): void {
  const interval =
    opts?.intervalMs ?? DEFAULT_REAP_INTERVAL_MS;
  if (interval <= 0 || reaperTimer) return;
  reaperTimer = setInterval(() => {
    try {
      const result = reapOrphans(undefined, {
        orphanTtlMs: opts?.orphanTtlMs,
      });
      if (result.reaped.length) {
        console.info(
          JSON.stringify({
            msg: "alibi.sandbox.reaper",
            reaped: result.reaped.length,
            ids: result.reaped,
            reasons: result.reasons,
          }),
        );
      }
    } catch (err) {
      console.error("alibi.sandbox.reaper failed", err);
    }
  }, interval);
  // Don't keep process alive solely for the reaper in tests/scripts.
  if (typeof reaperTimer === "object" && "unref" in reaperTimer) {
    reaperTimer.unref();
  }
}

export function stopSandboxReaper(): void {
  if (reaperTimer) {
    clearInterval(reaperTimer);
    reaperTimer = null;
  }
}

export function startSessionWithSandbox(
  projectId: string,
  opts?: {
    suiteId?: string;
    isolationMode?: IsolationMode;
    recorder?: string;
  },
): { session: RecordSession; sandbox: Sandbox } {
  const cfg = ensurePoolConfig(projectId);
  const isolationMode = opts?.isolationMode ?? cfg.defaultMode;
  const session: RecordSession = {
    id: randomUUID(),
    projectId,
    suiteId: opts?.suiteId,
    status: "recording",
    steps: [],
    isolationMode,
    recorder: opts?.recorder,
    startedAt: now(),
  };
  db.sessions.set(session.id, session);

  const sandbox = checkoutSandbox(projectId, {
    isolationMode,
    sessionId: session.id,
    recorder: opts?.recorder,
  });
  session.sandboxId = sandbox.id;
  db.sessions.set(session.id, session);
  persist();
  return { session, sandbox };
}

/** Async Record Start — waits with pool backoff when configured. */
export async function startSessionWithSandboxAsync(
  projectId: string,
  opts?: {
    suiteId?: string;
    isolationMode?: IsolationMode;
    recorder?: string;
    poolWaitMs?: number;
  },
): Promise<{ session: RecordSession; sandbox: Sandbox }> {
  const cfg = ensurePoolConfig(projectId);
  const isolationMode = opts?.isolationMode ?? cfg.defaultMode;
  const waitBudget = opts?.poolWaitMs ?? cfg.poolWaitMs ?? DEFAULT_POOL_WAIT_MS;
  if (waitBudget <= 0) {
    return startSessionWithSandbox(projectId, opts);
  }

  const session: RecordSession = {
    id: randomUUID(),
    projectId,
    suiteId: opts?.suiteId,
    status: "recording",
    steps: [],
    isolationMode,
    recorder: opts?.recorder,
    startedAt: now(),
  };
  db.sessions.set(session.id, session);

  const sandbox = await checkoutSandboxAsync(projectId, {
    isolationMode,
    sessionId: session.id,
    recorder: opts?.recorder,
    poolWaitMs: waitBudget,
  });
  session.sandboxId = sandbox.id;
  db.sessions.set(session.id, session);
  persist();
  return { session, sandbox };
}

/** Seed a warm pool for the demo project. */
export function seedSandboxPool(projectId: string): void {
  ensurePoolConfig(projectId);
  warmPool(projectId);
}
