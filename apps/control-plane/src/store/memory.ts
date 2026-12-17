/**
 * In-memory store for the control plane.
 * Optional JSON persistence via ALIBI_DATA_DIR.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  Actor,
  ApiKey,
  AuditEvent,
  Baseline,
  BaselineMigrateHook,
  Case,
  CiVerifyJob,
  Project,
  ProjectPolicy,
  BrowserAction,
  HostedEnvironment,
  RecordSession,
  Run,
  Sandbox,
  SandboxPoolConfig,
  Step,
  StepDiff,
  Suite,
} from "@alibi/domain";

const now = () => new Date().toISOString();

export type BaselineWithSnapshot = Baseline & {
  /** Inline plugin snapshot payloads (SQL tables / Redis keys). */
  snapshot?: Record<string, unknown>;
};

export type RunWithActuals = Run & {
  stepActuals?: Array<{
    stepId?: string;
    order?: number;
    actual?: unknown;
  }>;
};

export const db = {
  projects: new Map<string, Project>(),
  suites: new Map<string, Suite>(),
  cases: new Map<string, Case>(),
  baselines: new Map<string, BaselineWithSnapshot>(),
  sessions: new Map<string, RecordSession>(),
  runs: new Map<string, RunWithActuals>(),
  sandboxes: new Map<string, Sandbox>(),
  poolConfigs: new Map<string, SandboxPoolConfig>(),
  actors: new Map<string, Actor>(),
  apiKeys: new Map<string, ApiKey>(),
  auditEvents: new Map<string, AuditEvent>(),
  policies: new Map<string, ProjectPolicy>(),
  ciJobs: new Map<string, CiVerifyJob>(),
  migrateHooks: new Map<string, BaselineMigrateHook[]>(),
  hostedEnvs: new Map<string, HostedEnvironment>(),
};

const dataDir = process.env.ALIBI_DATA_DIR;

function persistPath(): string | null {
  if (!dataDir) return null;
  return path.join(dataDir, "control-plane.json");
}

export function persist(): void {
  const file = persistPath();
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = {
    projects: [...db.projects.entries()],
    suites: [...db.suites.entries()],
    cases: [...db.cases.entries()],
    baselines: [...db.baselines.entries()],
    sessions: [...db.sessions.entries()],
    runs: [...db.runs.entries()],
    sandboxes: [...db.sandboxes.entries()],
    poolConfigs: [...db.poolConfigs.entries()],
    actors: [...db.actors.entries()],
    apiKeys: [...db.apiKeys.entries()],
    auditEvents: [...db.auditEvents.entries()],
    policies: [...db.policies.entries()],
    ciJobs: [...db.ciJobs.entries()],
    migrateHooks: [...db.migrateHooks.entries()],
    hostedEnvs: [...db.hostedEnvs.entries()],
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
}

export function loadPersisted(): boolean {
  const file = persistPath();
  if (!file || !fs.existsSync(file)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      projects: [string, Project][];
      suites: [string, Suite][];
      cases: [string, Case][];
      baselines: [string, BaselineWithSnapshot][];
      sessions: [string, RecordSession][];
      runs: [string, RunWithActuals][];
      sandboxes?: [string, Sandbox][];
      poolConfigs?: [string, SandboxPoolConfig][];
      actors?: [string, Actor][];
      apiKeys?: [string, ApiKey][];
      auditEvents?: [string, AuditEvent][];
      policies?: [string, ProjectPolicy][];
      ciJobs?: [string, CiVerifyJob][];
      migrateHooks?: [string, BaselineMigrateHook[]][];
      hostedEnvs?: [string, HostedEnvironment][];
    };
    db.projects = new Map(raw.projects);
    db.suites = new Map(raw.suites);
    db.cases = new Map(raw.cases);
    db.baselines = new Map(raw.baselines);
    db.sessions = new Map(raw.sessions ?? []);
    db.runs = new Map(raw.runs);
    db.sandboxes = new Map(raw.sandboxes ?? []);
    db.poolConfigs = new Map(raw.poolConfigs ?? []);
    db.actors = new Map(raw.actors ?? []);
    db.apiKeys = new Map(raw.apiKeys ?? []);
    db.auditEvents = new Map(raw.auditEvents ?? []);
    db.policies = new Map(raw.policies ?? []);
    db.ciJobs = new Map(raw.ciJobs ?? []);
    db.migrateHooks = new Map(raw.migrateHooks ?? []);
    db.hostedEnvs = new Map(raw.hostedEnvs ?? []);
    return true;
  } catch {
    return false;
  }
}

export function seedDemoProject(): Project {
  if (loadPersisted() && db.projects.has("demo-coffee")) {
    return db.projects.get("demo-coffee")!;
  }

  const project: Project = {
    id: "demo-coffee",
    workspaceId: "default",
    name: "Coffee Shop Demo",
    createdAt: now(),
    updatedAt: now(),
  };
  db.projects.set(project.id, project);

  const baseline: BaselineWithSnapshot = {
    id: randomUUID(),
    projectId: project.id,
    version: 3,
    label: "menu + empty orders",
    schemaFingerprint: "pg:alibi_sandbox+redis:1",
    storageRefs: {
      sql: "baselines/demo-coffee/v3.sql",
      redis: "baselines/demo-coffee/v3.rdb",
    },
    snapshot: {
      postgres: {
        tables: {
          menu_items: [
            { id: "latte", name: "Latte", price_cents: 450 },
            { id: "espresso", name: "Espresso", price_cents: 300 },
            { id: "drip", name: "House Drip", price_cents: 250 },
          ],
          orders: [],
          payments: [],
        },
      },
      redis: {
        keys: {
          "menu:v1": {
            type: "string",
            value: [
              { id: "latte", name: "Latte", priceCents: 450 },
              { id: "espresso", name: "Espresso", priceCents: 300 },
              { id: "drip", name: "House Drip", priceCents: 250 },
            ],
          },
          "seq:ord": { type: "string", value: "0" },
          "seq:pay": { type: "string", value: "0" },
        },
        prefix: "alibi:",
        db: 1,
      },
    },
    createdAt: now(),
  };
  db.baselines.set(baseline.id, baseline);
  project.activeBaselineId = baseline.id;
  project.updatedAt = now();

  const prior: BaselineWithSnapshot = {
    id: randomUUID(),
    projectId: project.id,
    version: 2,
    label: "pre-tax fields",
    schemaFingerprint: "pg:alibi_sandbox+redis:1",
    storageRefs: { sql: "baselines/demo-coffee/v2.sql" },
    createdAt: now(),
  };
  db.baselines.set(prior.id, prior);

  const suiteCheckout: Suite = {
    id: randomUUID(),
    projectId: project.id,
    name: "checkout",
    description: "Order → pay happy path",
    createdAt: now(),
  };
  const suiteAuth: Suite = {
    id: randomUUID(),
    projectId: project.id,
    name: "menu",
    description: "Catalog reads",
    createdAt: now(),
  };
  db.suites.set(suiteCheckout.id, suiteCheckout);
  db.suites.set(suiteAuth.id, suiteAuth);

  const demoCase: Case = {
    id: "case-checkout-happy",
    suiteId: suiteCheckout.id,
    projectId: project.id,
    name: "happy path — latte then pay",
    tags: ["smoke", "checkout"],
    owner: "platform",
    caseVersion: 2,
    baselineVersion: 3,
    schemaFingerprint: baseline.schemaFingerprint,
    steps: [
      {
        id: randomUUID(),
        order: 1,
        request: {
          method: "GET",
          path: "/menu",
          headers: {
            "x-alibi-sandbox": "1",
            accept: "application/json",
          },
        },
        response: {
          status: 200,
          body: {
            items: [
              { id: "latte", name: "Latte", priceCents: 450 },
              { id: "espresso", name: "Espresso", priceCents: 300 },
              { id: "drip", name: "House Drip", priceCents: 250 },
            ],
          },
        },
        mutations: [],
        reads: [
          {
            plugin: "redis",
            op: "GET",
            target: "menu:v1",
            result: [
              { id: "latte", name: "Latte", priceCents: 450 },
              { id: "espresso", name: "Espresso", priceCents: 300 },
              { id: "drip", name: "House Drip", priceCents: 250 },
            ],
          },
        ],
        assertions: [
          { id: randomUUID(), path: "reads[0].result", kind: "exists" },
        ],
        ignoreRules: [{ path: "*.updatedAt", reason: "volatile" }],
      },
      {
        id: randomUUID(),
        order: 2,
        request: {
          method: "POST",
          path: "/orders",
          headers: {
            "x-alibi-sandbox": "1",
            "content-type": "application/json",
          },
          body: { drinkId: "latte", qty: 1 },
        },
        response: {
          status: 201,
          body: { id: "ord_1", drinkId: "latte", qty: 1, status: "open" },
        },
        mutations: [
          {
            plugin: "postgres",
            op: "INSERT",
            target: "orders",
            before: null,
            after: {
              id: "ord_1",
              drink_id: "latte",
              qty: 1,
              status: "open",
            },
          },
          {
            plugin: "redis",
            op: "SET",
            target: "order:ord_1",
            before: null,
            after: { status: "open", drinkId: "latte", qty: 1 },
          },
        ],
        reads: [],
        assertions: [
          {
            id: randomUUID(),
            path: "mutations[0].after.status",
            kind: "equals",
            expected: "open",
          },
        ],
        ignoreRules: [{ path: "mutations[0].after.id", reason: "generated id" }],
      },
      {
        id: randomUUID(),
        order: 3,
        request: {
          method: "POST",
          path: "/orders/ord_1/pay",
          headers: {
            "x-alibi-sandbox": "1",
            "content-type": "application/json",
          },
          body: {},
        },
        response: {
          status: 200,
          body: { id: "ord_1", drinkId: "latte", qty: 1, status: "paid" },
        },
        mutations: [
          {
            plugin: "postgres",
            op: "UPDATE",
            target: "orders",
            before: { id: "ord_1", status: "open" },
            after: { id: "ord_1", status: "paid" },
          },
          {
            plugin: "redis",
            op: "SET",
            target: "order:ord_1",
            before: { status: "open" },
            after: { status: "paid" },
          },
        ],
        reads: [
          {
            plugin: "postgres",
            op: "SELECT",
            target: "orders",
            result: [{ id: "ord_1", status: "paid" }],
          },
        ],
        assertions: [
          {
            id: randomUUID(),
            path: "mutations[0].after.status",
            kind: "equals",
            expected: "paid",
          },
        ],
        ignoreRules: [],
      },
    ],
    createdAt: now(),
    updatedAt: now(),
  };
  db.cases.set(demoCase.id, demoCase);

  const menuCase: Case = {
    id: "case-menu-read",
    suiteId: suiteAuth.id,
    projectId: project.id,
    name: "menu catalog read",
    tags: ["smoke", "menu"],
    owner: "platform",
    caseVersion: 1,
    baselineVersion: 3,
    schemaFingerprint: baseline.schemaFingerprint,
    steps: [
      {
        id: randomUUID(),
        order: 1,
        request: {
          method: "GET",
          path: "/menu",
          headers: { "x-alibi-sandbox": "1", accept: "application/json" },
        },
        response: {
          status: 200,
          body: {
            items: [
              { id: "latte", name: "Latte", priceCents: 450 },
              { id: "espresso", name: "Espresso", priceCents: 300 },
              { id: "drip", name: "House Drip", priceCents: 250 },
            ],
          },
        },
        mutations: [],
        reads: [
          {
            plugin: "redis",
            op: "GET",
            target: "menu:v1",
            result: [
              { id: "latte", name: "Latte", priceCents: 450 },
              { id: "espresso", name: "Espresso", priceCents: 300 },
              { id: "drip", name: "House Drip", priceCents: 250 },
            ],
          },
        ],
        assertions: [
          { id: randomUUID(), path: "response.status", kind: "equals", expected: 200 },
        ],
        ignoreRules: [],
      },
    ],
    createdAt: now(),
    updatedAt: now(),
  };
  db.cases.set(menuCase.id, menuCase);

  const passedRun: RunWithActuals = {
    id: randomUUID(),
    projectId: project.id,
    caseId: demoCase.id,
    mode: "verify",
    status: "passed",
    baselineVersion: 3,
    stepResults: demoCase.steps.map((s) => ({
      stepId: s.id,
      passed: true,
      diffs: [],
    })),
    startedAt: now(),
    finishedAt: now(),
  };
  const failedRun: RunWithActuals = {
    id: randomUUID(),
    projectId: project.id,
    caseId: demoCase.id,
    mode: "verify",
    status: "failed",
    baselineVersion: 3,
    stepResults: [
      { stepId: demoCase.steps[0].id, passed: true, diffs: [] },
      {
        stepId: demoCase.steps[1].id,
        passed: false,
        diffs: [
          {
            plugin: "postgres",
            target: "orders",
            message: "status expected open, got pending_payment",
            expected: "open",
            actual: "pending_payment",
          },
        ],
      },
      { stepId: demoCase.steps[2].id, passed: false, diffs: [] },
    ],
    startedAt: now(),
    finishedAt: now(),
  };
  db.runs.set(passedRun.id, passedRun);
  db.runs.set(failedRun.id, failedRun);

  // Warm pool is seeded lazily via sandbox.seedSandboxPool to avoid circular import.
  persist();
  return project;
}

export function startSession(projectId: string, suiteId?: string): RecordSession {
  // Prefer startSessionWithSandbox from ./sandbox.js for isolation-aware Record.
  const session: RecordSession = {
    id: randomUUID(),
    projectId,
    suiteId,
    status: "recording",
    steps: [],
    isolationMode: "warm_pool",
    startedAt: now(),
  };
  db.sessions.set(session.id, session);
  persist();
  return session;
}

export function appendStep(sessionId: string, step: Omit<Step, "id" | "order">): Step {
  const session = db.sessions.get(sessionId);
  if (!session || session.status !== "recording") {
    throw new Error("session not recording");
  }
  const full: Step = {
    ...step,
    source: step.source ?? (step.browser ? "browser" : "api"),
    id: randomUUID(),
    order: session.steps.length + 1,
  };
  session.steps.push(full);
  persist();
  return full;
}

/**
 * Capture a browser UI action into the live record session as a case step.
 * Synthesizes a request envelope so the timeline/diff UI stays uniform.
 */
export function appendBrowserStep(
  sessionId: string,
  action: Omit<BrowserAction, "timestamp"> & { timestamp?: string },
): Step {
  const browser: BrowserAction = {
    type: action.type,
    url: action.url,
    selector: action.selector,
    value: action.value,
    label: action.label,
    timestamp: action.timestamp ?? now(),
  };
  const pathHint =
    action.type === "navigate" && action.url
      ? action.url
      : action.selector
        ? `${action.type}:${action.selector}`
        : action.type;
  return appendStep(sessionId, {
    source: "browser",
    browser,
    request: {
      method: "BROWSER",
      path: pathHint,
      headers: { "x-alibi-source": "browser" },
      body: browser,
    },
    response: { status: 204, body: { recorded: true } },
    mutations: [],
    reads: [],
    assertions: [],
    ignoreRules: [],
  });
}

/** Idempotent stop — already-stopped sessions return as-is. */
export function stopSession(sessionId: string): RecordSession {
  const session = db.sessions.get(sessionId);
  if (!session) throw new Error("session not found");
  if (session.status === "stopped") {
    return session;
  }
  session.status = "stopped";
  session.stoppedAt = now();
  persist();
  return session;
}


export function saveCaseFromSession(
  sessionId: string,
  opts: { name: string; suiteId?: string; tags?: string[]; owner?: string },
): Case {
  const session = db.sessions.get(sessionId);
  if (!session) throw new Error("session not found");
  if (session.status === "recording") {
    session.status = "stopped";
    session.stoppedAt = now();
  }
  const project = db.projects.get(session.projectId);
  if (!project) throw new Error("project not found");

  let suiteId = opts.suiteId ?? session.suiteId;
  if (!suiteId) {
    const existing = [...db.suites.values()].find((s) => s.projectId === project.id);
    if (existing) suiteId = existing.id;
    else {
      const suite: Suite = {
        id: randomUUID(),
        projectId: project.id,
        name: "recorded",
        createdAt: now(),
      };
      db.suites.set(suite.id, suite);
      suiteId = suite.id;
    }
  }

  const active = project.activeBaselineId
    ? db.baselines.get(project.activeBaselineId)
    : undefined;

  // Saved cases are shared project-wide (Laddu sees Junnu's after save).
  const c: Case = {
    id: randomUUID(),
    suiteId,
    projectId: project.id,
    name: opts.name,
    tags: opts.tags ?? ["recorded"],
    owner: opts.owner ?? session.recorder ?? "sdk",
    caseVersion: 1,
    baselineVersion: active?.version ?? 1,
    schemaFingerprint: active?.schemaFingerprint,
    steps: session.steps.map((s) => ({ ...s })),
    createdAt: now(),
    updatedAt: now(),
  };
  db.cases.set(c.id, c);
  persist();
  return c;
}

export function captureBaseline(
  projectId: string,
  opts: {
    label?: string;
    schemaFingerprint?: string;
    storageRefs?: Baseline["storageRefs"];
    snapshot?: Record<string, unknown>;
  },
): BaselineWithSnapshot {
  const project = db.projects.get(projectId);
  if (!project) throw new Error("project not found");
  const versions = [...db.baselines.values()]
    .filter((b) => b.projectId === projectId)
    .map((b) => b.version);
  const version = (versions.length ? Math.max(...versions) : 0) + 1;
  const baseline: BaselineWithSnapshot = {
    id: randomUUID(),
    projectId,
    version,
    label: opts.label ?? `baseline v${version}`,
    schemaFingerprint: opts.schemaFingerprint,
    storageRefs: opts.storageRefs ?? {},
    snapshot: opts.snapshot,
    createdAt: now(),
  };
  db.baselines.set(baseline.id, baseline);
  project.activeBaselineId = baseline.id;
  project.updatedAt = now();
  persist();
  return baseline;
}

export function activateBaseline(baselineId: string): BaselineWithSnapshot {
  const baseline = db.baselines.get(baselineId);
  if (!baseline) throw new Error("baseline not found");
  const project = db.projects.get(baseline.projectId);
  if (!project) throw new Error("project not found");
  project.activeBaselineId = baseline.id;
  project.updatedAt = now();
  persist();
  return baseline;
}

export function startRun(
  projectId: string,
  opts: { caseId: string; baselineVersion?: number; mode?: "record" | "verify" },
): RunWithActuals {
  const project = db.projects.get(projectId);
  if (!project) throw new Error("project not found");
  const c = db.cases.get(opts.caseId);
  if (!c || c.projectId !== projectId) throw new Error("case not found");
  const active = project.activeBaselineId
    ? db.baselines.get(project.activeBaselineId)
    : undefined;
  const run: RunWithActuals = {
    id: randomUUID(),
    projectId,
    caseId: opts.caseId,
    mode: opts.mode ?? "verify",
    status: "running",
    baselineVersion: opts.baselineVersion ?? active?.version ?? c.baselineVersion,
    stepResults: [],
    stepActuals: [],
    startedAt: now(),
  };
  db.runs.set(run.id, run);
  persist();
  return run;
}

export function appendRunStep(
  runId: string,
  result: {
    stepId?: string;
    order?: number;
    passed: boolean;
    diffs?: StepDiff["diffs"];
    actual?: unknown;
  },
): RunWithActuals {
  const run = db.runs.get(runId);
  if (!run) throw new Error("run not found");
  if (run.status !== "running" && run.status !== "pending") {
    throw new Error("run not active");
  }
  run.status = "running";
  const stepId = result.stepId ?? randomUUID();
  run.stepResults.push({
    stepId,
    passed: result.passed,
    diffs: result.diffs ?? [],
  });
  run.stepActuals = run.stepActuals ?? [];
  run.stepActuals.push({
    stepId,
    order: result.order,
    actual: result.actual,
  });
  persist();
  return run;
}

export function finishRun(
  runId: string,
  opts?: { status?: Run["status"] },
): RunWithActuals {
  const run = db.runs.get(runId);
  if (!run) throw new Error("run not found");
  const steps = db.cases.get(run.caseId ?? "")?.steps ?? [];
  const complete = steps.length > 0 &&
    steps.length === run.stepResults.length &&
    new Set(run.stepResults.map(r => r.stepId)).size === steps.length &&
    steps.every((step, i) => {
      const result = run.stepResults[i];
      return result?.stepId === step.id && result.passed === true && result.diffs.length === 0;
    });
  run.status = opts?.status === "error" ? "error"
    : complete && (!opts?.status || opts.status === "passed") ? "passed" : "failed";
  run.finishedAt = now();
  persist();
  return run;
}

export function approveCaseFromRun(
  caseId: string,
  runId: string,
  opts?: { approvedBy?: string },
): Case {
  const c = db.cases.get(caseId);
  if (!c) throw new Error("case not found");
  const run = db.runs.get(runId);
  if (!run || run.caseId !== caseId) throw new Error("run not found for case");
  const actuals = run.stepActuals ?? [];
  for (const a of actuals) {
    const step =
      c.steps.find((s) => s.id === a.stepId) ||
      (a.order ? c.steps.find((s) => s.order === a.order) : undefined);
    if (!step || !a.actual || typeof a.actual !== "object") continue;
    const actual = a.actual as {
      response?: Step["response"];
      mutations?: Step["mutations"];
      reads?: Step["reads"];
    };
    if (actual.response) step.response = actual.response;
    if (actual.mutations) step.mutations = actual.mutations;
    if (actual.reads) step.reads = actual.reads;
  }
  c.caseVersion += 1;
  if (opts?.approvedBy) c.owner = opts.approvedBy;
  c.updatedAt = now();
  persist();
  return c;
}

export function startReRecordSession(caseId: string): RecordSession {
  const c = db.cases.get(caseId);
  if (!c) throw new Error("case not found");
  // Routes should prefer startSessionWithSandbox; this fallback keeps suite id.
  const session = startSession(c.projectId, c.suiteId);
  return session;
}
