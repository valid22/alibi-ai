import { test } from "node:test";
import assert from "node:assert/strict";
import { db, seedDemoProject, appendRunStep, startRun, finishRun } from "./memory.js";

test("only a complete ordered set of passing reports can pass", () => {
  const p = seedDemoProject();
  const c = [...db.cases.values()].find(c => c.projectId === p.id && c.steps.length >= 2)!;
  const ids = c.steps.map(s => s.id);
  for (const reports of [[], ids.slice(1), ids.map(() => ids[0]), [...ids].reverse(), [...ids, "extra"], ids]) {
    const run = startRun(p.id, { caseId: c.id });
    for (const stepId of reports) appendRunStep(run.id, { stepId, passed: true });
    assert.equal(finishRun(run.id, { status: "passed" }).status, reports === ids ? "passed" : "failed");
  }
});
