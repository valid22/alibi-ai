import { Router } from "express";
import {
  appendStep,
  db,
  seedDemoProject,
  startSession,
  stopSession,
} from "../store/memory.js";

seedDemoProject();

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

/** Record session: Start → live steps → Stop. */
api.post("/projects/:id/sessions", (req, res) => {
  const project = db.projects.get(req.params.id);
  if (!project) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const session = startSession(project.id, req.body?.suiteId);
  res.status(201).json(session);
});

api.get("/sessions/:id", (req, res) => {
  const session = db.sessions.get(req.params.id);
  if (!session) {
    res.status(404).json({ error: "session not found" });
    return;
  }
  res.json(session);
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
    res.json(session);
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

/**
 * TODO: POST /cases from stopped session
 * TODO: POST /runs verify-live against case + baseline
 * TODO: POST /cases/:id/approve | /re-record
 * TODO: baselines capture / activate / restore (mutations)
 */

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
