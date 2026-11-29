import { Router } from "express";
import type { IsolationMode } from "@alibi/domain";
import {
  activateBaseline,
  appendRunStep,
  appendStep,
  approveCaseFromRun,
  captureBaseline,
  db,
  finishRun,
  seedDemoProject,
  startRun,
  stopSession,
  saveCaseFromSession,
} from "../store/memory.js";
import {
  checkoutSandbox,
  configurePool,
  createSandbox,
  ensurePoolConfig,
  getSandbox,
  listSandboxes,
  releaseSandbox,
  seedSandboxPool,
  startSessionWithSandbox,
  warmPool,
} from "../store/sandbox.js";

seedDemoProject();
seedSandboxPool("demo-coffee");

export const api = Router();

api.get("/health", (_req, res) => {
  res.json({ ok: true, service: "alibi-control-plane" });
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
    const baseline = captureBaseline(req.params.id, {
      label: req.body?.label,
      schemaFingerprint: req.body?.schemaFingerprint,
      storageRefs: req.body?.storageRefs,
      snapshot: req.body?.snapshot,
    });
    res.status(201).json(baseline);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

api.post("/baselines/:id/activate", (req, res) => {
  try {
    const baseline = activateBaseline(req.params.id);
    res.json(baseline);
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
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

api.post("/projects/:id/sandboxes", (req, res) => {
  if (!db.projects.get(req.params.id)) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const mode = String(req.body?.mode ?? "schema_prefix");
  if (
    mode !== "schema_prefix" &&
    mode !== "dedicated_db" &&
    mode !== "docker_session"
  ) {
    res.status(400).json({
      error: "mode must be schema_prefix | dedicated_db | docker_session",
    });
    return;
  }
  try {
    const sandbox = createSandbox(req.params.id, mode, {
      label: req.body?.label,
      provision: req.body?.provision !== false,
    });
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
 * Concurrent recorders (Alice/Bob) each receive a distinct sandboxId.
 */
api.post("/projects/:id/sessions", (req, res) => {
  const project = db.projects.get(req.params.id);
  if (!project) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  try {
    const isolationMode = req.body?.isolationMode as IsolationMode | undefined;
    const { session, sandbox } = startSessionWithSandbox(project.id, {
      suiteId: req.body?.suiteId,
      isolationMode,
      recorder: req.body?.recorder,
    });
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
  const sandbox = session.sandboxId
    ? getSandbox(session.sandboxId)
    : undefined;
  res.json({ ...session, sandbox });
});

api.post("/sessions/:id/steps", (req, res) => {
  try {
    const step = appendStep(req.params.id, {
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
    const c = saveCaseFromSession(req.params.id, {
      name,
      suiteId: req.body?.suiteId,
      tags: req.body?.tags,
    });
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
      passed: Boolean(req.body?.passed),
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
    const c = approveCaseFromRun(req.params.id, runId);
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
        ...(step.request.headers as Record<string, string> | undefined),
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
      const resp = await fetch(url, init);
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

  const finished = finishRun(run.id);
  res.status(201).json({ run: finished, replay, sandbox: verifySandbox });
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
