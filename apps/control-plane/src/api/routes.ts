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
 * TODO: baselines capture / activate / restore
 */

api.get("/runs", (_req, res) => {
  res.json([...db.runs.values()]);
});
