/**
 * In-memory store for the control-plane skeleton.
 * TODO: persist projects/suites/cases/baselines/runs (SQLite or Postgres).
 */

import { randomUUID } from "node:crypto";
import type {
  Case,
  Project,
  RecordSession,
  Run,
  Step,
  Suite,
} from "@alibi/domain";

const now = () => new Date().toISOString();

export const db = {
  projects: new Map<string, Project>(),
  suites: new Map<string, Suite>(),
  cases: new Map<string, Case>(),
  sessions: new Map<string, RecordSession>(),
  runs: new Map<string, Run>(),
};

export function seedDemoProject(): Project {
  const project: Project = {
    id: "demo-coffee",
    workspaceId: "default",
    name: "Coffee Shop Demo",
    createdAt: now(),
    updatedAt: now(),
  };
  db.projects.set(project.id, project);

  const suite: Suite = {
    id: randomUUID(),
    projectId: project.id,
    name: "checkout",
    description: "Order flow",
    createdAt: now(),
  };
  db.suites.set(suite.id, suite);
  return project;
}

export function startSession(projectId: string, suiteId?: string): RecordSession {
  const session: RecordSession = {
    id: randomUUID(),
    projectId,
    suiteId,
    status: "recording",
    steps: [],
    startedAt: now(),
  };
  db.sessions.set(session.id, session);
  return session;
}

export function appendStep(sessionId: string, step: Omit<Step, "id" | "order">): Step {
  const session = db.sessions.get(sessionId);
  if (!session || session.status !== "recording") {
    throw new Error("session not recording");
  }
  const full: Step = {
    ...step,
    id: randomUUID(),
    order: session.steps.length + 1,
  };
  session.steps.push(full);
  return full;
}

export function stopSession(sessionId: string): RecordSession {
  const session = db.sessions.get(sessionId);
  if (!session) throw new Error("session not found");
  session.status = "stopped";
  session.stoppedAt = now();
  return session;
}
