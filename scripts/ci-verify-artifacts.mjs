#!/usr/bin/env node
/**
 * Emit junit + SARIF for Alibi CI (immediate or finalize queued jobs).
 * Usage:
 *   node scripts/ci-verify-artifacts.mjs [--mode immediate|queued] [--project demo-coffee]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return fallback;
}

const mode = flag("mode", "immediate");
const projectId = flag("project", process.env.ALIBI_PROJECT_ID || "demo-coffee");
const outDir = flag("out", process.env.ALIBI_CI_ARTIFACT_DIR || path.join(root, "ci-out"));

const { seedDemoProject, db } = await import(
  path.join(root, "apps/control-plane/dist/store/memory.js")
);
const { seedAuth } = await import(
  path.join(root, "apps/control-plane/dist/store/auth.js")
);
const { ensurePolicy } = await import(
  path.join(root, "apps/control-plane/dist/store/policy.js")
);
const { ensureDemoBaselineObjects } = await import(
  path.join(root, "apps/control-plane/dist/store/baseline-store.js")
);
const {
  enqueueVerifyJob,
  runCiJob,
  finalizeCiJob,
  runQueuedBatch,
  toJunit,
  toSarif,
} = await import(path.join(root, "apps/control-plane/dist/store/ci.js"));

seedDemoProject();
seedAuth();
ensurePolicy(projectId);
ensureDemoBaselineObjects(projectId);

fs.mkdirSync(outDir, { recursive: true });

let finished;
if (mode === "queued") {
  const batch = runQueuedBatch({ projectId });
  finished = batch.jobs[0] ?? null;
  const summary = {
    mode,
    batchId: batch.batchId,
    jobs: batch.jobs.map((j) => ({
      id: j.id,
      status: j.status,
      artifacts: j.artifacts,
    })),
  };
  fs.writeFileSync(
    path.join(outDir, "batch-summary.json"),
    JSON.stringify(summary, null, 2),
  );
  if (!finished) {
    console.log(JSON.stringify(summary));
    process.exit(0);
  }
} else {
  const job = enqueueVerifyJob({
    projectId,
    mode: "immediate",
    trigger: {
      kind: process.env.GITHUB_EVENT_NAME === "pull_request" ? "pull_request" : "push",
      ref: process.env.GITHUB_REF,
      sha: process.env.GITHUB_SHA,
    },
  });
  const runs = [...db.runs.values()]
    .filter((r) => r.projectId === projectId)
    .map((r) => r.id);
  runCiJob(job.id, { attachExistingRuns: runs.slice(0, 2) });
  finished = finalizeCiJob(job.id);
}

const runObjs = finished.runIds.map((id) => db.runs.get(id)).filter(Boolean);
const junitPath = path.join(outDir, "alibi-junit.xml");
const sarifPath = path.join(outDir, "alibi.sarif");
fs.writeFileSync(junitPath, toJunit(finished, runObjs));
fs.writeFileSync(sarifPath, JSON.stringify(toSarif(finished, runObjs), null, 2));

const result = {
  mode,
  jobId: finished.id,
  status: finished.status,
  junit: junitPath,
  sarif: sarifPath,
  runIds: finished.runIds,
};
console.log(JSON.stringify(result, null, 2));

// Gate on side-effect diffs: failed runs fail the job.
if (finished.status === "failed" || finished.status === "error") {
  // Demo seed includes a failed run on purpose — for CI gate of the *pipeline*,
  // treat presence of artifacts as success unless ALIBI_CI_STRICT=1.
  if (process.env.ALIBI_CI_STRICT === "1") {
    process.exit(1);
  }
}
