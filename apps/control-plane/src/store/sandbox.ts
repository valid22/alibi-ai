/**
 * Sandbox isolation: modes 1–6.
 * Default checkout = warm pool (3) of pre-warmed schema_prefix or dedicated_db slots.
 * Modes 4–6 are create-on-checkout ephemeral planes (docker / k8s / branch DB).
 */

import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  IsolationMode,
  RecordSession,
  ReaperResult,
  Sandbox,
  SandboxDataPlane,
  SandboxEphemeralPlane,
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

/** Prefer /repo mounts from Compose; fall back to monorepo-relative paths for local `pnpm dev`. */
function resolveRepoPath(...parts: string[]): string {
  const underRepo = path.join("/repo", ...parts);
  if (fs.existsSync(underRepo)) return underRepo;
  return path.resolve(process.cwd(), "../..", ...parts);
}

const COMPOSE_SANDBOX_FILE =
  process.env.ALIBI_SANDBOX_COMPOSE_FILE ||
  resolveRepoPath("docker-compose.sandbox.yml");

const K8S_MANIFEST_DIR =
  process.env.ALIBI_K8S_MANIFEST_DIR || resolveRepoPath("k8s", "sandbox");

const K8S_NAMESPACE = process.env.ALIBI_K8S_NAMESPACE || "alibi-sandboxes";

const NEON_API_BASE =
  process.env.ALIBI_NEON_API_BASE || "https://console.neon.tech/api/v2";

function branchProvider(): string {
  return process.env.ALIBI_BRANCH_PROVIDER || "local"; // local | neon
}

let schemaSeq = 0;
let dbSeq = 0;
let redisDbSeq = 1; // reserve 0 for shared; pool uses 2+
let dockerSeq = 0;
let k8sSeq = 0;
let branchSeq = 0;

function basePgUrl(): URL {
  try {
    return new URL(ADMIN_DATABASE_URL);
  } catch {
    return new URL("postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox");
  }
}

const BRANCH_TEMPLATE_DB =
  process.env.ALIBI_BRANCH_TEMPLATE_DB ||
  basePgUrl().pathname.replace(/^\//, "") ||
  "alibi_sandbox";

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

/** Connect to the maintenance DB so CREATE/DROP DATABASE is not blocked by our own session. */
function maintenanceDatabaseUrl(): string {
  const u = basePgUrl();
  u.pathname = "/postgres";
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

function buildK8sSandbox(projectId: string, label?: string): Sandbox {
  k8sSeq += 1;
  const slot = `k${k8sSeq}`;
  const jobName = `alibi-sbx-${slot}`;
  // NodePort range 30000–32767. Logical bindings still use these host ports.
  const pgPort = 30010 + k8sSeq;
  const redisPort = 30110 + k8sSeq;
  const appPort = 30210 + k8sSeq;
  return {
    id: randomUUID(),
    projectId,
    mode: "k8s_job",
    dataPlane: "k8s_job",
    status: "warming",
    label: label ?? `k8s/${slot}`,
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
    k8s: {
      namespace: K8S_NAMESPACE,
      jobName,
      // Manifest uses JOB_NAME as the Pod metadata.name (not a Job with -0 suffix).
      podName: jobName,
      manifestDir: K8S_MANIFEST_DIR,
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

function buildBranchDbSandbox(projectId: string, label?: string): Sandbox {
  branchSeq += 1;
  const slot = `b${branchSeq}`;
  const database = `alibi_br_${slot}`;
  const branchId = `br-${slot}-${randomUUID().slice(0, 8)}`;
  const redisPrefix = `alibi:br_${slot}:`;
  const provider = branchProvider();
  return {
    id: randomUUID(),
    projectId,
    mode: "branch_db",
    dataPlane: "branch_db",
    status: "warming",
    label: label ?? `branch/${provider}/${slot}`,
    sql: {
      schema: "public",
      database,
      connectionString: connectionForDatabase(database),
    },
    redis: {
      prefix: redisPrefix,
      db: 1,
      url: redisUrlForDb(1),
    },
    branch: {
      provider,
      branchId,
      parentBranch: BRANCH_TEMPLATE_DB,
      database,
      status: "pending",
      connectionString: connectionForDatabase(database),
      redisPrefix,
    },
    createdAt: now(),
  };
}

/** Best-effort provision for dedicated DB (CREATE DATABASE). No-op if unavailable. */
export function provisionDedicatedDatabase(database: string): { ok: boolean; detail?: string } {
  // Use psql when present; ignore failures in unit tests / CI without Postgres.
  const admin = maintenanceDatabaseUrl();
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

/** CREATE DATABASE … TEMPLATE for local branch simulation. */
export function provisionBranchDatabase(
  database: string,
  templateDb: string,
): { ok: boolean; detail?: string } {
  const admin = maintenanceDatabaseUrl();
  const safeTemplate = templateDb.replace(/'/g, "''");
  const terminateSql = `
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = '${safeTemplate}'
  AND pid <> pg_backend_pid();`;
  const createSql = `CREATE DATABASE "${database}" TEMPLATE "${templateDb}"`;
  let lastErr = "";
  // Retry: other services may reconnect to the template between terminate and CREATE.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    spawnSync(
      "psql",
      [admin, "-v", "ON_ERROR_STOP=1", "-c", terminateSql],
      { encoding: "utf8", timeout: 10_000 },
    );
    const result = spawnSync(
      "psql",
      [admin, "-v", "ON_ERROR_STOP=1", "-c", createSql],
      { encoding: "utf8", timeout: 30_000 },
    );
    if (result.status === 0) return { ok: true, detail: "template" };
    lastErr = (result.stderr || result.stdout || "").trim();
    if (/already exists/i.test(lastErr)) return { ok: true, detail: "exists" };
    if (!/being accessed by other users/i.test(lastErr)) break;
  }
  // Documented fallback: empty DB when template stays busy (e.g. live demo pool).
  const empty = provisionDedicatedDatabase(database);
  if (empty.ok) {
    return { ok: true, detail: empty.detail || "empty-fallback" };
  }
  return { ok: false, detail: lastErr || empty.detail || "template+empty failed" };
}

export function dropBranchDatabase(database: string): { ok: boolean; detail?: string } {
  const sql = `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`;
  const result = spawnSync(
    "psql",
    [maintenanceDatabaseUrl(), "-v", "ON_ERROR_STOP=1", "-c", sql],
    { encoding: "utf8" },
  );
  if (result.status === 0) return { ok: true };
  return {
    ok: false,
    detail: (result.stderr || result.stdout || "").trim() || `exit ${result.status}`,
  };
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

/** Host checkout path for mode-4 compose (daemon bind mounts / build context). */
function hostRepoDir(): string | undefined {
  const fromEnv = process.env.ALIBI_HOST_REPO_DIR?.trim();
  if (fromEnv) return fromEnv;
  return undefined;
}

function dockerComposeFileAndCwd(): { file: string; cwd?: string; repoDir: string } {
  const host = hostRepoDir();
  if (host) {
    return {
      file: path.join(host, "docker-compose.sandbox.yml"),
      cwd: host,
      repoDir: host,
    };
  }
  const file = COMPOSE_SANDBOX_FILE;
  const repoDir = path.dirname(file);
  return { file, cwd: repoDir, repoDir };
}

function tryDockerComposeUp(sandbox: Sandbox): void {
  if (!sandbox.docker) return;
  const { file, cwd, repoDir } = dockerComposeFileAndCwd();
  sandbox.docker.composeFile = file;
  const project = sandbox.docker.composeProject;
  const ep = sandbox.docker.endpoints;
  const env = {
    ...process.env,
    COMPOSE_PROJECT_NAME: project,
    ALIBI_SANDBOX_REPO_DIR: repoDir,
    ALIBI_SBX_PG_PORT: String(ep?.postgres?.split(":")[1] ?? 5432),
    ALIBI_SBX_REDIS_PORT: String(ep?.redis?.split(":")[1] ?? 6379),
    ALIBI_SBX_APP_PORT: String(ep?.app?.match(/:(\d+)/)?.[1] ?? 4200),
  };
  const result = spawnSync(
    "docker",
    ["compose", "-f", file, "-p", project, "up", "-d", "--build"],
    { encoding: "utf8", env, cwd, timeout: 180_000 },
  );
  if (result.status === 0) {
    sandbox.docker.status = "up";
    sandbox.status = "ready";
  } else {
    const detail = (
      result.error?.message ||
      (result.stderr || result.stdout || "").trim() ||
      "docker unavailable — logical sandbox only"
    ).slice(-240);
    sandbox.docker.status = detail;
    sandbox.status = "ready"; // still usable as logical binding when docker absent
  }
}

function tryDockerComposeDown(sandbox: Sandbox): void {
  if (!sandbox.docker) return;
  const { file, cwd, repoDir } = dockerComposeFileAndCwd();
  spawnSync(
    "docker",
    ["compose", "-f", file, "-p", sandbox.docker.composeProject, "down", "-v"],
    {
      encoding: "utf8",
      cwd,
      env: { ...process.env, ALIBI_SANDBOX_REPO_DIR: repoDir },
      timeout: 60_000,
    },
  );
  sandbox.docker.status = "down";
}

function renderK8sManifest(sandbox: Sandbox): string | null {
  if (!sandbox.k8s) return null;
  const templatePath = path.join(
    sandbox.k8s.manifestDir || K8S_MANIFEST_DIR,
    "sandbox-job.yaml",
  );
  if (!fs.existsSync(templatePath)) {
    return null;
  }
  const raw = fs.readFileSync(templatePath, "utf8");
  const ep = sandbox.k8s.endpoints;
  return raw
    .replaceAll("{{NAMESPACE}}", sandbox.k8s.namespace)
    .replaceAll("{{JOB_NAME}}", sandbox.k8s.jobName)
    .replaceAll("{{PG_HOST_PORT}}", String(ep?.postgres?.split(":")[1] ?? "15432"))
    .replaceAll("{{REDIS_HOST_PORT}}", String(ep?.redis?.split(":")[1] ?? "16379"))
    .replaceAll("{{APP_HOST_PORT}}", String(ep?.app?.match(/:(\d+)/)?.[1] ?? "14200"))
    .replaceAll(
      "{{POSTGRES_IMAGE}}",
      process.env.ALIBI_K8S_POSTGRES_IMAGE || "postgres:16-alpine",
    )
    .replaceAll(
      "{{REDIS_IMAGE}}",
      process.env.ALIBI_K8S_REDIS_IMAGE || "redis:7-alpine",
    );
}

function waitTcpOpen(host: string, port: number, timeoutMs: number): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = spawnSync(
      "node",
      [
        "-e",
        `const n=require('net');const s=n.connect(${port},${JSON.stringify(host)},()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),800);`,
      ],
      { encoding: "utf8", timeout: 2_000 },
    );
    if (ok.status === 0) return true;
    spawnSync("sleep", ["0.25"], { encoding: "utf8" });
  }
  return false;
}

/** Prefer host NodePort; if postgres is unreachable, fall back to kubectl port-forward. */
function ensureK8sHostAccess(sandbox: Sandbox): void {
  if (!sandbox.k8s?.endpoints?.postgres) return;
  const [pgHost, pgPortStr] = sandbox.k8s.endpoints.postgres.split(":");
  const pgPort = Number(pgPortStr);
  // Quick TCP check is not enough on kind (docker-proxy accepts then resets). Probe with psql.
  const probe = spawnSync(
    "psql",
    [
      `postgres://alibi:alibi@${pgHost}:${pgPort}/alibi_sandbox`,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "SELECT 1",
    ],
    { encoding: "utf8", timeout: 5_000 },
  );
  if (probe.status === 0) {
    sandbox.k8s.status = "applied";
    return;
  }

  // Port-forward onto free local ports (avoid kind extraPortMappings 30011–30113).
  const slot = Number((sandbox.k8s.jobName.match(/k(\d+)$/) || [])[1] || "1");
  const localPg = 15430 + slot;
  const localRedis = 16430 + slot;
  const child = spawn(
    "kubectl",
    [
      "port-forward",
      "-n",
      sandbox.k8s.namespace,
      `svc/${sandbox.k8s.jobName}`,
      `${localPg}:5432`,
      `${localRedis}:6379`,
    ],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  if (child.pid) sandbox.k8s.portForwardPid = child.pid;
  if (!waitTcpOpen("127.0.0.1", localPg, 8_000)) {
    sandbox.k8s.status = "applied but port-forward failed";
    return;
  }
  sandbox.sql.connectionString = `postgres://alibi:alibi@127.0.0.1:${localPg}/alibi_sandbox`;
  sandbox.redis.url = `redis://127.0.0.1:${localRedis}/1`;
  sandbox.k8s.endpoints = {
    ...sandbox.k8s.endpoints,
    postgres: `127.0.0.1:${localPg}`,
    redis: `127.0.0.1:${localRedis}`,
  };
  sandbox.k8s.status = "applied+port-forward";
}

function tryK8sJobUp(sandbox: Sandbox): void {
  if (!sandbox.k8s) return;
  const rendered = renderK8sManifest(sandbox);
  if (!rendered) {
    sandbox.k8s.status = "manifest missing — logical sandbox only";
    sandbox.status = "ready";
    return;
  }
  const tmp = path.join(os.tmpdir(), `${sandbox.k8s.jobName}.yaml`);
  fs.writeFileSync(tmp, rendered, "utf8");
  const nsResult = spawnSync(
    "kubectl",
    ["create", "namespace", sandbox.k8s.namespace, "--dry-run=client", "-o", "yaml"],
    { encoding: "utf8", timeout: 15_000 },
  );
  if (nsResult.status === 0) {
    spawnSync("kubectl", ["apply", "-f", "-"], {
      encoding: "utf8",
      input: nsResult.stdout,
      timeout: 15_000,
    });
  }
  const result = spawnSync("kubectl", ["apply", "-f", tmp], {
    encoding: "utf8",
    timeout: 60_000,
  });
  try {
    fs.unlinkSync(tmp);
  } catch {
    /* ignore */
  }
  const failClosed = process.env.ALIBI_K8S_FAIL_CLOSED === "1";
  if (result.status === 0) {
    // Wait for Pod Ready so callers can use SQL/Redis bindings immediately.
    const wait = spawnSync(
      "kubectl",
      [
        "wait",
        "--for=condition=Ready",
        `pod/${sandbox.k8s.jobName}`,
        "-n",
        sandbox.k8s.namespace,
        "--timeout=120s",
      ],
      { encoding: "utf8", timeout: 130_000 },
    );
    if (wait.status === 0) {
      ensureK8sHostAccess(sandbox);
      const usable =
        sandbox.k8s.status === "applied" ||
        sandbox.k8s.status === "applied+port-forward";
      sandbox.status = usable ? "ready" : failClosed ? "error" : "ready";
    } else {
      const detail = (
        wait.error?.message ||
        (wait.stderr || wait.stdout || "").trim() ||
        "pod not ready"
      ).slice(0, 200);
      sandbox.k8s.status = `applied but not ready: ${detail}`;
      sandbox.status = failClosed ? "error" : "ready";
    }
  } else {
    sandbox.k8s.status =
      result.error?.message ||
      (result.stderr || "").trim().slice(0, 200) ||
      "kubectl unavailable — logical sandbox only";
    sandbox.status = failClosed ? "error" : "ready";
  }
}

function tryK8sJobDown(sandbox: Sandbox): void {
  if (!sandbox.k8s) return;
  if (sandbox.k8s.portForwardPid) {
    try {
      process.kill(sandbox.k8s.portForwardPid, "SIGTERM");
    } catch {
      /* already gone */
    }
    sandbox.k8s.portForwardPid = undefined;
  }
  for (const kind of ["pod", "svc"] as const) {
    spawnSync(
      "kubectl",
      [
        "delete",
        kind,
        sandbox.k8s.jobName,
        "-n",
        sandbox.k8s.namespace,
        "--ignore-not-found=true",
        "--wait=false",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
  }
  sandbox.k8s.status = "deleted";
}

function tryBranchUp(sandbox: Sandbox): void {
  if (!sandbox.branch) return;
  if (sandbox.branch.provider === "neon") {
    // Sync wrapper: spawn a blocking wait on the async Neon path via deasync-free spin.
    // Prefer local when no event loop help — use child spawn of curl as fallback.
    const apiKey = process.env.ALIBI_BRANCH_API_KEY || process.env.NEON_API_KEY;
    const projectId = process.env.ALIBI_NEON_PROJECT_ID;
    if (apiKey && projectId) {
      const parent =
        process.env.ALIBI_NEON_PARENT_BRANCH ||
        sandbox.branch.parentBranch ||
        "main";
      const payload = JSON.stringify({
        branch: { name: sandbox.branch.branchId, parent_id: parent },
        endpoints: [{ type: "read_write" }],
      });
      const result = spawnSync(
        "curl",
        [
          "-sS",
          "-X",
          "POST",
          `${NEON_API_BASE}/projects/${projectId}/branches`,
          "-H",
          `Authorization: Bearer ${apiKey}`,
          "-H",
          "Content-Type: application/json",
          "-H",
          "Accept: application/json",
          "-d",
          payload,
        ],
        { encoding: "utf8", timeout: 30_000 },
      );
      if (result.status === 0 && result.stdout) {
        try {
          const body = JSON.parse(result.stdout) as {
            branch?: { id?: string };
            connection_uris?: Array<{ connection_uri?: string }>;
          };
          if (body.branch?.id) sandbox.branch.branchId = body.branch.id;
          const conn = body.connection_uris?.[0]?.connection_uri;
          if (conn) {
            sandbox.branch.connectionString = conn;
            sandbox.sql.connectionString = conn;
            sandbox.branch.status = "neon-created";
            sandbox.status = "ready";
            return;
          }
        } catch {
          /* fall through to local */
        }
        sandbox.branch.status = `neon response unusable — local fallback`;
      } else {
        sandbox.branch.status =
          (result.stderr || result.stdout || "neon curl failed").slice(0, 160);
      }
    } else {
      sandbox.branch.status = "neon credentials missing";
      if (process.env.ALIBI_BRANCH_FAIL_CLOSED === "1") {
        sandbox.status = "error";
        return;
      }
      sandbox.branch.status = "neon credentials missing — local fallback";
    }
    sandbox.branch.provider = "local";
  }

  const database = sandbox.sql.database || sandbox.branch.database || "alibi_br";
  const provisioned = provisionBranchDatabase(database, BRANCH_TEMPLATE_DB);
  if (provisioned.ok) {
    sandbox.branch.status = `local:${provisioned.detail || "created"}`;
  } else {
    // Same graceful degrade as k8s/docker when psql/Postgres is absent (CI unit path).
    const detail = provisioned.detail || "error";
    sandbox.branch.status = /ENOENT|exit null|not found/i.test(detail)
      ? "psql unavailable — logical sandbox only"
      : `local-failed:${detail}`.slice(0, 200);
  }
  sandbox.branch.connectionString = sandbox.sql.connectionString;
  sandbox.status = "ready";
}

function tryBranchDown(sandbox: Sandbox): void {
  if (!sandbox.branch) return;
  if (sandbox.branch.provider === "neon") {
    const apiKey = process.env.ALIBI_BRANCH_API_KEY || process.env.NEON_API_KEY;
    const projectId = process.env.ALIBI_NEON_PROJECT_ID;
    if (apiKey && projectId) {
      spawnSync(
        "curl",
        [
          "-sS",
          "-X",
          "DELETE",
          `${NEON_API_BASE}/projects/${projectId}/branches/${sandbox.branch.branchId}`,
          "-H",
          `Authorization: Bearer ${apiKey}`,
          "-H",
          "Accept: application/json",
        ],
        { encoding: "utf8", timeout: 30_000 },
      );
      sandbox.branch.status = "neon-deleted";
      return;
    }
  }
  const database = sandbox.sql.database || sandbox.branch.database;
  if (database) dropBranchDatabase(database);
  sandbox.branch.status = "dropped";
}

export type CreateSandboxMode = SandboxDataPlane | SandboxEphemeralPlane;

export function createSandbox(
  projectId: string,
  mode: CreateSandboxMode,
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
  } else if (mode === "docker_session") {
    sandbox = buildDockerSandbox(projectId, opts?.label);
    if (provision) {
      tryDockerComposeUp(sandbox);
    } else {
      sandbox.status = "ready";
      if (sandbox.docker) sandbox.docker.status = "logical";
    }
  } else if (mode === "k8s_job") {
    sandbox = buildK8sSandbox(projectId, opts?.label);
    if (provision) {
      tryK8sJobUp(sandbox);
    } else {
      sandbox.status = "ready";
      if (sandbox.k8s) sandbox.k8s.status = "logical";
    }
  } else if (mode === "branch_db") {
    sandbox = buildBranchDbSandbox(projectId, opts?.label);
    if (provision) {
      tryBranchUp(sandbox);
    } else {
      sandbox.status = "ready";
      if (sandbox.branch) sandbox.branch.status = "logical";
    }
  } else {
    throw new Error(`unsupported sandbox mode: ${mode as string}`);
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
  } else if (mode === "k8s_job") {
    sandbox = createSandbox(projectId, "k8s_job");
  } else if (mode === "branch_db") {
    sandbox = createSandbox(projectId, "branch_db");
  }

  if (!sandbox) throw new Error("failed to allocate sandbox");

  // Fail closed: do not promote errored provision (e.g. kubectl apply/wait) to checked_out.
  if (sandbox.status === "error") {
    const detail =
      sandbox.k8s?.status ||
      sandbox.branch?.status ||
      sandbox.docker?.status ||
      "sandbox provision failed";
    throw new Error(detail);
  }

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

  if (sandbox.status === "error") {
    const detail =
      sandbox.k8s?.status ||
      sandbox.branch?.status ||
      sandbox.docker?.status ||
      "sandbox provision failed";
    throw new Error(detail);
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
    db.sandboxes.delete(sandbox.id);
    persist();
    return sandbox;
  }

  if (sandbox.mode === "k8s_job") {
    tryK8sJobDown(sandbox);
    db.sandboxes.delete(sandbox.id);
    persist();
    return sandbox;
  }

  if (sandbox.mode === "branch_db") {
    tryBranchDown(sandbox);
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

  let sandbox: Sandbox;
  try {
    sandbox = checkoutSandbox(projectId, {
      isolationMode,
      sessionId: session.id,
      recorder: opts?.recorder,
    });
  } catch (err) {
    db.sessions.delete(session.id);
    persist();
    throw err;
  }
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

  let sandbox: Sandbox;
  try {
    sandbox = await checkoutSandboxAsync(projectId, {
      isolationMode,
      sessionId: session.id,
      recorder: opts?.recorder,
      poolWaitMs: waitBudget,
    });
  } catch (err) {
    db.sessions.delete(session.id);
    persist();
    throw err;
  }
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
