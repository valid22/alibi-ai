/**
 * In-memory store for the control-plane skeleton.
 * TODO: persist projects/suites/cases/baselines/runs (SQLite or Postgres).
 */

import { randomUUID } from "node:crypto";
import type {
  Baseline,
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
  baselines: new Map<string, Baseline>(),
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

  const baseline: Baseline = {
    id: randomUUID(),
    projectId: project.id,
    version: 3,
    label: "menu + empty orders",
    schemaFingerprint: "pg:public+redis:1",
    storageRefs: {
      sql: "baselines/demo-coffee/v3.sql",
      redis: "baselines/demo-coffee/v3.rdb",
    },
    createdAt: now(),
  };
  db.baselines.set(baseline.id, baseline);
  project.activeBaselineId = baseline.id;
  project.updatedAt = now();

  const prior: Baseline = {
    id: randomUUID(),
    projectId: project.id,
    version: 2,
    label: "pre-tax fields",
    schemaFingerprint: "pg:public+redis:1",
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
            ],
          },
        },
        mutations: [],
        reads: [
          {
            plugin: "redis",
            op: "GET",
            target: "menu:v1",
            result: [{ id: "latte", name: "Latte", priceCents: 450 }],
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
            after: { status: "open" },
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
          body: { items: [{ id: "drip", name: "House Drip", priceCents: 250 }] },
        },
        mutations: [],
        reads: [
          {
            plugin: "redis",
            op: "GET",
            target: "menu:v1",
            result: [{ id: "drip", name: "House Drip", priceCents: 250 }],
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

  const passedRun: Run = {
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
  const failedRun: Run = {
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
