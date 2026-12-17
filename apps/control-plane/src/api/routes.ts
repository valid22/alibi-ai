import { Router, type Request as ExpressRequest } from "express";
import type { AuditAction, IsolationMode } from "@alibi/domain";
import {
  activateBaseline,
  appendBrowserStep,
  appendRunStep,
  appendStep,
  approveCaseFromRun,
  db,
  finishRun,
  seedDemoProject,
  startRun,
  stopSession,
  saveCaseFromSession,
} from "../store/memory.js";
import {
  createHostedEnv,
  getHostedEnv,
  listHostedEnvs,
  loadHostedTemplate,
  provisionHostedEnv,
  seedDemoHostedEnv,
  stopHostedEnv,
} from "../store/hosted.js";
import {
  checkoutSandbox,
  configurePool,
  createSandbox,
  ensurePoolConfig,
  getSandbox,
  listSandboxes,
  reapOrphans,
  releaseSandbox,
  seedSandboxPool,
  startSessionWithSandbox,
  startSessionWithSandboxAsync,
  warmPool,
} from "../store/sandbox.js";
import {
  actorFromRequest,
  appendAudit,
  canApprove,
  canViewSession,
  listAudit,
  mintApiKey,
  seedAuth,
} from "../store/auth.js";
import {
  applyRetention,
  ensurePolicy,
  promoteBaselineEnv,
  scrubPii,
  updatePolicy,
} from "../store/policy.js";
import {
  captureBaselineToStore,
  ensureDemoBaselineObjects,
  listMigrateHooks,
  rebaseBaseline,
  verifyBaselineChecksum,
} from "../store/baseline-store.js";
import {
  enqueueVerifyJob,
  finalizeCiJob,
  listCiJobs,
  runCiJob,
  runQueuedBatch,
  toJunit,
  toSarif,
} from "../store/ci.js";

seedDemoProject();
seedSandboxPool("demo-coffee");
seedAuth();
ensurePolicy("demo-coffee");
ensureDemoBaselineObjects("demo-coffee");
seedDemoHostedEnv("demo-coffee");

export const api = Router();

type AuthedRequest = ExpressRequest & {
  alibiActor?: ReturnType<typeof actorFromRequest>;
};

api.use((req, _res, next) => {
  const actor = actorFromRequest({
    authorization: req.header("authorization") ?? undefined,
    "x-alibi-api-key": req.header("x-alibi-api-key") ?? undefined,
    "x-alibi-actor": req.header("x-alibi-actor") ?? undefined,
  });
  (req as AuthedRequest).alibiActor = actor;
  next();
});

// Dedicated verification deployments can freeze reference data even for direct API calls.
api.use((req, res, next) => {
  if (process.env.ALIBI_FREEZE_REFERENCES === "1" && req.method !== "GET" &&
      /\/(baselines|approve)(\/|$)/i.test(req.path)) {
    res.status(403).json({ error: "reference data frozen" });
    return;
  }
  next();
});

api.get("/health", (_req, res) => {
  res.json({ ok: true, service: "alibi-control-plane", agentProtocol: 1 });
});

/** UI/demo bootstrap — verify-live target + browser shop URL. */
api.get("/config", (_req, res) => {
  const demoTargetUrl = (
    process.env.DEMO_TARGET_URL ||
    "http://127.0.0.1:4200"
  ).replace(/\/$/, "");
  // Browser-facing shop (Compose uses an internal DEMO_TARGET_URL for verify-live).
  const demoShopUrl = (
    process.env.DEMO_PUBLIC_URL ||
    process.env.DEMO_SHOP_URL ||
    "http://127.0.0.1:4200"
  ).replace(/\/$/, "");
  res.json({
    projectId: "demo-coffee",
    demoTargetUrl,
    demoShopUrl,
    demoActors: [
      { name: "Junnu", apiKey: "junnu-key-demo" },
      { name: "Laddu", apiKey: "laddu-key-demo" },
      { name: "Viewer", apiKey: "viewer-key-demo" },
    ],
  });
});

api.get("/whoami", (req, res) => {
  const actor = (req as AuthedRequest).alibiActor;
  if (!actor) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  res.json(actor);
});

api.get("/actors", (_req, res) => {
  res.json([...db.actors.values()]);
});

api.post("/actors/:id/keys", (req, res) => {
  try {
    const { key, secret } = mintApiKey(req.params.id, {
      label: req.body?.label,
    });
    res.status(201).json({
      id: key.id,
      prefix: key.prefix,
      label: key.label,
      secret,
      createdAt: key.createdAt,
    });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

api.get("/audit", (req, res) => {
  res.json(
    listAudit({
      projectId: req.query.projectId as string | undefined,
      action: req.query.action as AuditAction | undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    }),
  );
});

api.get("/projects", (_req, res) => {
  res.json([...db.projects.values()]);
});

api.get("/projects/:id", (req, res) => {
  const project = db.projects.get(req.params.id);
  if (!project) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  res.json(project);
});

api.get("/projects/:id/suites", (req, res) => {
  const suites = [...db.suites.values()].filter(
    (s) => s.projectId === req.params.id,
  );
  res.json(suites);
});

api.get("/projects/:id/baselines", (req, res) => {
  const baselines = [...db.baselines.values()]
    .filter((b) => b.projectId === req.params.id)
    .sort((a, b) => b.version - a.version);
  res.json(baselines);
});

api.post("/projects/:id/baselines", (req, res) => {
  try {
    const baseline = captureBaselineToStore(req.params.id, {
      label: req.body?.label,
      schemaFingerprint: req.body?.schemaFingerprint,
      storageRefs: req.body?.storageRefs,
      snapshot: req.body?.snapshot,
    });
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: req.params.id,
        action: "capture_baseline",
        targetType: "baseline",
        targetId: baseline.id,
        detail: { version: baseline.version },
      });
    }
    res.status(201).json(baseline);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/baselines/:id/activate", (req, res) => {
  try {
    const baseline = activateBaseline(req.params.id);
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: baseline.projectId,
        action: "activate_baseline",
        targetType: "baseline",
        targetId: baseline.id,
      });
    }
    res.json(baseline);
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

api.get("/baselines/:id/checksum", (req, res) => {
  res.json(verifyBaselineChecksum(req.params.id));
});

api.post("/projects/:id/baselines/rebase", (req, res) => {
  try {
    const result = rebaseBaseline(req.params.id, {
      fromBaselineId: req.body?.fromBaselineId,
      snapshot: req.body?.snapshot,
      label: req.body?.label,
      strategy: req.body?.strategy,
      note: req.body?.note,
    });
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: req.params.id,
        action: "rebase_baseline",
        targetType: "baseline",
        targetId: result.baseline.id,
        detail: { ...result.hook },
      });
    }
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.get("/projects/:id/baselines/migrate-hooks", (req, res) => {
  res.json(listMigrateHooks(req.params.id));
});

api.get("/projects/:id/policy", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  res.json(ensurePolicy(req.params.id));
});

api.put("/projects/:id/policy", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const policy = updatePolicy(req.params.id, req.body ?? {});
  const actor = (req as AuthedRequest).alibiActor;
  if (actor) {
    appendAudit({
      actor,
      projectId: req.params.id,
      action: "policy_update",
      targetType: "policy",
      targetId: req.params.id,
      detail: policy as unknown as Record<string, unknown>,
    });
  }
  res.json(policy);
});

api.post("/projects/:id/policy/retention", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  res.json(applyRetention(req.params.id));
});

api.post("/projects/:id/baselines/promote", (req, res) => {
  try {
    const result = promoteBaselineEnv(req.params.id, {
      toEnv: req.body?.toEnv,
    });
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: req.params.id,
        action: "promote_baseline",
        targetType: "baseline",
        targetId: db.projects.get(req.params.id)?.activeBaselineId ?? "",
        detail: { from: result.from, to: result.to },
      });
    }
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.get("/projects/:id/cases", (req, res) => {
  const cases = [...db.cases.values()].filter(
    (c) => c.projectId === req.params.id,
  );
  res.json(cases);
});

api.get("/cases/:id", (req, res) => {
  const c = db.cases.get(req.params.id);
  if (!c) {
    res.status(404).json({ error: "case not found" });
    return;
  }
  res.json(c);
});

/** Isolation / sandbox pool */
api.get("/projects/:id/sandboxes", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  res.json({
    config: ensurePoolConfig(req.params.id),
    sandboxes: listSandboxes(req.params.id),
  });
});

api.get("/sandboxes/:id", (req, res) => {
  const sandbox = getSandbox(req.params.id);
  if (!sandbox) {
    res.status(404).json({ error: "sandbox not found" });
    return;
  }
  res.json(sandbox);
});

api.post("/projects/:id/sandboxes/pool", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  try {
    const config = configurePool(req.params.id, {
      poolSize: req.body?.poolSize,
      poolDataPlane: req.body?.poolDataPlane,
      defaultMode: req.body?.defaultMode,
      orphanTtlMs: req.body?.orphanTtlMs,
      poolWaitMs: req.body?.poolWaitMs,
    });
    const warmed = warmPool(req.params.id);
    res.json({ config, ready: warmed.ready, created: warmed.created });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/projects/:id/sandboxes/warm", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  res.json(warmPool(req.params.id));
});

/** Reap orphaned checked-out sandboxes for a project. */
api.post("/projects/:id/sandboxes/reap", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const orphanTtlMs =
    typeof req.body?.orphanTtlMs === "number"
      ? req.body.orphanTtlMs
      : undefined;
  const result = reapOrphans(req.params.id, { orphanTtlMs });
  res.json(result);
});

/** Global orphan reaper pass. */
api.post("/sandboxes/reap", (req, res) => {
  const orphanTtlMs =
    typeof req.body?.orphanTtlMs === "number"
      ? req.body.orphanTtlMs
      : undefined;
  res.json(reapOrphans(undefined, { orphanTtlMs }));
});

api.post("/projects/:id/sandboxes", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const mode = String(req.body?.mode ?? "schema_prefix");
  if (
    mode !== "schema_prefix" &&
    mode !== "dedicated_db" &&
    mode !== "docker_session" &&
    mode !== "k8s_job" &&
    mode !== "branch_db"
  ) {
    res.status(400).json({
      error:
        "mode must be schema_prefix | dedicated_db | docker_session | k8s_job | branch_db",
    });
    return;
  }
  try {
    const sandbox = createSandbox(
      req.params.id,
      mode as
        | "schema_prefix"
        | "dedicated_db"
        | "docker_session"
        | "k8s_job"
        | "branch_db",
      {
        label: req.body?.label,
        provision: req.body?.provision !== false,
      },
    );
    res.status(201).json(sandbox);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/sandboxes/:id/release", (req, res) => {
  try {
    const sandbox = releaseSandbox(req.params.id);
    res.json(sandbox);
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

/**
 * Record session: Start → checkout sandbox (default warm_pool) → steps → Stop.
 * Concurrent recorders (Junnu/Laddu) each receive a distinct sandboxId.
 */
api.post("/projects/:id/sessions", async (req, res) => {
  const project = db.projects.get(req.params.id);
  if (!project) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  try {
    const isolationMode = req.body?.isolationMode as IsolationMode | undefined;
    const actor = (req as AuthedRequest).alibiActor;
    const recorder =
      req.body?.recorder ||
      actor?.displayName ||
      actor?.id ||
      "anonymous";
    const { session, sandbox } = await startSessionWithSandboxAsync(project.id, {
      suiteId: req.body?.suiteId,
      isolationMode,
      recorder,
      poolWaitMs:
        typeof req.body?.poolWaitMs === "number"
          ? req.body.poolWaitMs
          : undefined,
    });
    if (actor) {
      appendAudit({
        actor,
        projectId: project.id,
        action: "start_session",
        targetType: "session",
        targetId: session.id,
        detail: { sandboxId: sandbox.id, recorder },
      });
    }
    res.status(201).json({ ...session, sandbox });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.get("/sessions/:id", (req, res) => {
  const session = db.sessions.get(req.params.id);
  if (!session) {
    res.status(404).json({ error: "session not found" });
    return;
  }
  const actor = (req as AuthedRequest).alibiActor;
  // Live Record sessions are private to the recorder.
  if (!canViewSession(session, actor ?? null)) {
    res.status(403).json({
      error: "live record session is private to the recorder",
      sessionId: session.id,
      status: session.status,
    });
    return;
  }
  const sandbox = session.sandboxId
    ? getSandbox(session.sandboxId)
    : undefined;
  res.json({ ...session, sandbox });
});

/** List sessions — live ones filtered to the calling recorder. */
api.get("/projects/:id/sessions", (req, res) => {
  const actor = (req as AuthedRequest).alibiActor;
  const sessions = [...db.sessions.values()]
    .filter((s) => s.projectId === req.params.id)
    .filter((s) => canViewSession(s, actor ?? null))
    .map((s) => ({
      ...s,
      // Hide step bodies from list for non-owners of live sessions (already filtered).
      steps: s.status === "recording" ? s.steps : s.steps,
    }));
  res.json(sessions);
});

api.post("/sessions/:id/steps", (req, res) => {
  try {
    const step = appendStep(req.params.id, {
      source: req.body.source,
      browser: req.body.browser,
      request: req.body.request,
      response: req.body.response,
      mutations: req.body.mutations ?? [],
      reads: req.body.reads ?? [],
      assertions: req.body.assertions ?? [],
      ignoreRules: req.body.ignoreRules ?? [],
    });
    res.status(201).json(step);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** Capture a browser UI action into the live record session. */
api.post("/sessions/:id/browser-steps", (req, res) => {
  try {
    const session = db.sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: "session not found" });
      return;
    }
    const actor = (req as AuthedRequest).alibiActor;
    if (!canViewSession(session, actor ?? null)) {
      res.status(403).json({ error: "only the recorder can append browser steps" });
      return;
    }
    const type = String(req.body?.type || "").trim();
    if (!type) {
      res.status(400).json({ error: "type required" });
      return;
    }
    const step = appendBrowserStep(req.params.id, {
      type: type as Parameters<typeof appendBrowserStep>[1]["type"],
      url: req.body?.url,
      selector: req.body?.selector,
      value: req.body?.value,
      label: req.body?.label,
      timestamp: req.body?.timestamp,
    });
    if (actor) {
      appendAudit({
        actor,
        projectId: session.projectId,
        action: "browser_step",
        targetType: "session",
        targetId: session.id,
        detail: { stepId: step.id, type },
      });
    }
    res.status(201).json(step);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/sessions/:id/stop", (req, res) => {
  try {
    const session = stopSession(req.params.id);
    if (session.sandboxId) {
      try {
        releaseSandbox(session.sandboxId);
      } catch {
        /* already released */
      }
    }
    const sandbox = session.sandboxId
      ? getSandbox(session.sandboxId)
      : undefined;
    res.json({ ...session, sandbox });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

api.post("/sessions/:id/save-case", (req, res) => {
  try {
    const name = String(req.body?.name ?? "").trim();
    if (!name) {
      res.status(400).json({ error: "name required" });
      return;
    }
    const session = db.sessions.get(req.params.id);
    const actor = (req as AuthedRequest).alibiActor;
    if (session && !canViewSession(session, actor ?? null)) {
      res.status(403).json({ error: "only the recorder can save this session" });
      return;
    }
    const c = saveCaseFromSession(req.params.id, {
      name,
      suiteId: req.body?.suiteId,
      tags: req.body?.tags,
      owner: actor?.displayName ?? session?.recorder,
    });
    // After save, case is shared project-wide. Optionally scrub PII.
    const policy = ensurePolicy(c.projectId);
    if (policy.piiScrub) {
      for (const step of c.steps) {
        if (step.request?.body !== undefined) {
          step.request.body = scrubPii(step.request.body, policy.piiPaths);
        }
        if (step.response?.body !== undefined) {
          step.response.body = scrubPii(step.response.body, policy.piiPaths);
        }
        step.mutations = scrubPii(step.mutations, policy.piiPaths) as typeof step.mutations;
        step.reads = scrubPii(step.reads, policy.piiPaths) as typeof step.reads;
      }
    }
    if (actor) {
      appendAudit({
        actor,
        projectId: c.projectId,
        action: "save_case",
        targetType: "case",
        targetId: c.id,
        detail: { sessionId: req.params.id, name: c.name },
      });
    }
    res.status(201).json(c);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/projects/:id/runs", (req, res) => {
  try {
    const caseId = String(req.body?.caseId ?? "");
    if (!caseId) {
      res.status(400).json({ error: "caseId required" });
      return;
    }
    const run = startRun(req.params.id, {
      caseId,
      baselineVersion: req.body?.baselineVersion,
      mode: req.body?.mode === "record" ? "record" : "verify",
    });
    res.status(201).json(run);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/runs/:id/steps", (req, res) => {
  try {
    const run = appendRunStep(req.params.id, {
      stepId: req.body?.stepId,
      order: req.body?.order,
      passed: req.body?.passed === true,
      diffs: req.body?.diffs ?? [],
      actual: req.body?.actual,
    });
    res.status(201).json(run);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/runs/:id/finish", (req, res) => {
  try {
    const run = finishRun(req.params.id, { status: req.body?.status });
    res.json(run);
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

api.post("/cases/:id/approve", (req, res) => {
  try {
    const runId = String(req.body?.runId ?? "");
    if (!runId) {
      res.status(400).json({ error: "runId required" });
      return;
    }
    const existing = db.cases.get(req.params.id);
    if (!existing) {
      res.status(404).json({ error: "case not found" });
      return;
    }
    const actor = (req as AuthedRequest).alibiActor;
    const policy = ensurePolicy(existing.projectId);
    if (!actor || !canApprove(actor, policy.approveRoles)) {
      res.status(403).json({
        error: "approve permission required",
        approveRoles: policy.approveRoles,
      });
      return;
    }
    const c = approveCaseFromRun(req.params.id, runId, {
      approvedBy: actor.displayName,
    });
    appendAudit({
      actor,
      projectId: c.projectId,
      action: "approve",
      targetType: "case",
      targetId: c.id,
      detail: { runId, caseVersion: c.caseVersion },
    });
    res.json(c);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/cases/:id/re-record", (req, res) => {
  try {
    const c = db.cases.get(req.params.id);
    if (!c) {
      res.status(404).json({ error: "case not found" });
      return;
    }
    const { session, sandbox } = startSessionWithSandbox(c.projectId, {
      suiteId: c.suiteId,
      isolationMode: (req.body?.isolationMode as IsolationMode) || "warm_pool",
      recorder: req.body?.recorder || "re-record",
    });
    res.status(201).json({ ...session, sandbox });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

/**
 * Orchestrate verify-live against a target app URL.
 * Replays case steps with sandbox + run headers; SDK reports results.
 */
const activeReplays = new Set<string>();
api.post("/projects/:id/verify-live", async (req, res) => {
  const project = db.projects.get(req.params.id);
  if (!project) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const caseId = String(req.body?.caseId ?? "");
  const targetBaseUrl = String(req.body?.targetBaseUrl ?? "").replace(/\/$/, "");
  if (!caseId || !targetBaseUrl) {
    res.status(400).json({ error: "caseId and targetBaseUrl required" });
    return;
  }
  const c = db.cases.get(caseId);
  if (!c || c.projectId !== project.id) {
    res.status(404).json({ error: "case not found" });
    return;
  }

  const strict = req.body?.agentProtocol === 1;
  const baseline = db.baselines.get(project.activeBaselineId ?? "");
  if (strict && (!baseline?.snapshot || !Object.keys(baseline.snapshot).length ||
      baseline.version !== c.baselineVersion || req.body.baselineVersion !== baseline.version ||
      req.body.caseVersion !== c.caseVersion || !c.steps.length ||
      c.steps.some(step => step.source === "browser" || !step.request.path.startsWith("/") ||
        step.request.path.startsWith("//") || !step.response?.status))) {
    res.status(409).json({ error: "expected an API case with matching versions and active snapshot" });
    return;
  }
  if (activeReplays.has(targetBaseUrl)) {
    res.status(409).json({ error: "target busy" });
    return;
  }
  activeReplays.add(targetBaseUrl);
  try {
    let run;
    try {
      run = startRun(project.id, {
        caseId,
        baselineVersion: req.body?.baselineVersion,
        mode: "verify",
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    // Checkout an isolated sandbox for verify (default warm_pool), same as Record.
    let verifySandbox;
    try {
      const isolationMode = (req.body?.isolationMode as IsolationMode) || "warm_pool";
      verifySandbox = checkoutSandbox(project.id, {
        isolationMode,
        sessionId: run.id,
        recorder: "verify-live",
      });
    } catch (err) {
      finishRun(run.id, { status: "error" });
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const sandboxHeader = String(req.body?.sandboxHeader ?? "x-alibi-sandbox");
    const replay: Array<{
      stepOrder: number;
      path: string;
      status?: number;
      error?: string;
      sandboxId?: string;
    }> = [];

    /** Map recorded resource ids → live ids from prior responses (e.g. ord_*). */
    const idMap = new Map<string, string>();

    function rewritePath(path: string): string {
      let out = path;
      for (const [from, to] of idMap) {
        out = out.split(from).join(to);
      }
      return out;
    }

    function rewriteBody(body: unknown): unknown {
      if (body == null || typeof body !== "object") return body;
      const raw = JSON.stringify(body);
      let next = raw;
      for (const [from, to] of idMap) {
        next = next.split(JSON.stringify(from)).join(JSON.stringify(to));
        next = next.split(from).join(to);
      }
      try {
        return JSON.parse(next);
      } catch {
        return body;
      }
    }

    for (const step of c.steps) {
      const path = rewritePath(step.request.path);
      const url = `${targetBaseUrl}${path}`;
      try {
        const headers: Record<string, string> = {
          ...(strict ? { "x-alibi-baseline-id": baseline!.id } : step.request.headers),
          [sandboxHeader]: "1",
          "x-alibi-mode": "verify",
          "x-alibi-run-id": run.id,
          "x-alibi-case-id": caseId,
          "x-alibi-sandbox-id": verifySandbox.id,
          accept: "application/json",
        };
        const init: RequestInit = {
          method: step.request.method,
          headers,
        };
        if (
          step.request.body !== undefined &&
          step.request.method !== "GET" &&
          step.request.method !== "HEAD"
        ) {
          headers["content-type"] = headers["content-type"] ?? "application/json";
          init.body = JSON.stringify(rewriteBody(step.request.body));
        }
        if (new URL(url).origin !== new URL(targetBaseUrl).origin) throw new Error("invalid replay origin");
        const resp = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(30000) });
        const text = await resp.text();
        let parsed: { id?: string } | null = null;
        try {
          parsed = JSON.parse(text) as { id?: string };
        } catch {
          parsed = null;
        }
        const recordedId = (step.response?.body as { id?: string } | undefined)?.id;
        if (recordedId && parsed?.id && recordedId !== parsed.id) {
          idMap.set(recordedId, parsed.id);
        }
        replay.push({
          stepOrder: step.order,
          path,
          status: resp.status,
          sandboxId: verifySandbox.id,
        });
      } catch (err) {
        replay.push({
          stepOrder: step.order,
          path,
          error: (err as Error).message,
          sandboxId: verifySandbox.id,
        });
      }
    }

    try {
      releaseSandbox(verifySandbox.id);
    } catch {
      /* ignore */
    }

    // Express SDK reports after response finish. Allow bounded time for the final upload.
    const deadline = Date.now() + 1500;
    while (run.stepResults.length < c.steps.length && Date.now() < deadline && !replay.some(r => r.error)) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const missingEvidence = strict && c.steps.some((step, i) => {
      const report = run.stepActuals?.[i];
      const actual = report?.actual as { baselineId?: string; plugins?: string[] } | undefined;
      return report?.order !== step.order || actual?.baselineId !== baseline?.id ||
        !Array.isArray(actual?.plugins) || !actual.plugins.length ||
        [...step.mutations, ...step.reads].some(obs => !actual.plugins?.includes(obs.plugin));
    });
    const invalid = missingEvidence || replay.some(r => r.error || !r.status) ||
      (strict && (project.activeBaselineId !== baseline?.id || c.caseVersion !== req.body.caseVersion));
    const statusMismatch = replay.some((r, i) =>
      c.steps[i]?.response && c.steps[i].response?.status !== r.status);
    const finished = finishRun(run.id, invalid ? { status: "error" }
      : statusMismatch ? { status: "failed" } : undefined);
    res.status(201).json({ run: finished, replay, sandbox: verifySandbox });
  } finally {
    activeReplays.delete(targetBaseUrl);
  }
});

api.get("/runs", (req, res) => {
  const projectId = req.query.projectId as string | undefined;
  const caseId = req.query.caseId as string | undefined;
  let runs = [...db.runs.values()];
  if (projectId) runs = runs.filter((r) => r.projectId === projectId);
  if (caseId) runs = runs.filter((r) => r.caseId === caseId);
  res.json(runs);
});

api.get("/runs/:id", (req, res) => {
  const run = db.runs.get(req.params.id);
  if (!run) {
    res.status(404).json({ error: "run not found" });
    return;
  }
  res.json(run);
});

/** CI: enqueue verify job (immediate default or queued for later batch). */
api.post("/projects/:id/ci/verify", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  try {
    const mode = req.body?.mode === "queued" ? "queued" : "immediate";
    const job = enqueueVerifyJob({
      projectId: req.params.id,
      mode,
      caseIds: req.body?.caseIds,
      trigger: req.body?.trigger,
    });
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: req.params.id,
        action: "ci_enqueue",
        targetType: "ci_job",
        targetId: job.id,
        detail: { mode },
      });
    }

    if (mode === "immediate") {
      // Attach any provided run ids from a prior verify-live, else create placeholders.
      runCiJob(job.id, { attachExistingRuns: req.body?.runIds });
      const finished = finalizeCiJob(job.id);
      if (actor) {
        appendAudit({
          actor,
          projectId: req.params.id,
          action: "ci_run",
          targetType: "ci_job",
          targetId: finished.id,
          detail: { status: finished.status },
        });
      }
      res.status(201).json(finished);
      return;
    }
    res.status(201).json(job);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.get("/projects/:id/ci/jobs", (req, res) => {
  res.json(
    listCiJobs({
      projectId: req.params.id,
      status: req.query.status as
        | "queued"
        | "running"
        | "passed"
        | "failed"
        | "cancelled"
        | "error"
        | undefined,
    }),
  );
});

api.get("/ci/jobs/:id", (req, res) => {
  const job = db.ciJobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: "ci job not found" });
    return;
  }
  res.json(job);
});

api.post("/ci/jobs/:id/finalize", (req, res) => {
  try {
    const job = finalizeCiJob(req.params.id, { status: req.body?.status });
    res.json(job);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/ci/batch", (req, res) => {
  const result = runQueuedBatch({
    projectId: req.body?.projectId,
    batchId: req.body?.batchId,
  });
  res.status(201).json(result);
});

api.get("/ci/jobs/:id/junit", (req, res) => {
  const job = db.ciJobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: "ci job not found" });
    return;
  }
  const runs = job.runIds
    .map((id) => db.runs.get(id))
    .filter(Boolean) as NonNullable<ReturnType<typeof db.runs.get>>[];
  res.type("application/xml").send(toJunit(job, runs));
});

api.get("/ci/jobs/:id/sarif", (req, res) => {
  const job = db.ciJobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: "ci job not found" });
    return;
  }
  const runs = job.runIds
    .map((id) => db.runs.get(id))
    .filter(Boolean) as NonNullable<ReturnType<typeof db.runs.get>>[];
  res.json(toSarif(job, runs));
});

/* ─── Hosted environments ─── */

api.get("/hosted/template", (_req, res) => {
  res.json(loadHostedTemplate() ?? { version: 1, provider: "compose", name: "default" });
});

api.get("/projects/:id/hosted-envs", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  res.json(listHostedEnvs(req.params.id));
});

api.post("/projects/:id/hosted-envs", (req, res) => {
  try {
    const env = createHostedEnv({
      projectId: req.params.id,
      name: String(req.body?.name ?? ""),
      provider: req.body?.provider,
      region: req.body?.region,
      isolationMode: req.body?.isolationMode,
      config: req.body?.config,
      endpoints: req.body?.endpoints,
    });
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: req.params.id,
        action: "hosted_create",
        targetType: "hosted_env",
        targetId: env.id,
        detail: { name: env.name, provider: env.provider },
      });
    }
    res.status(201).json(env);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.get("/hosted-envs/:id", (req, res) => {
  const env = getHostedEnv(req.params.id);
  if (!env) {
    res.status(404).json({ error: "hosted environment not found" });
    return;
  }
  res.json(env);
});

api.post("/hosted-envs/:id/provision", (req, res) => {
  try {
    const env = provisionHostedEnv(req.params.id);
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: env.projectId,
        action: "hosted_provision",
        targetType: "hosted_env",
        targetId: env.id,
        detail: { status: env.status },
      });
    }
    res.json(env);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/hosted-envs/:id/stop", (req, res) => {
  try {
    const env = stopHostedEnv(req.params.id);
    const actor = (req as AuthedRequest).alibiActor;
    if (actor) {
      appendAudit({
        actor,
        projectId: env.projectId,
        action: "hosted_stop",
        targetType: "hosted_env",
        targetId: env.id,
      });
    }
    res.json(env);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

