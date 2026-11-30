/**
 * CI verify jobs — immediate (default) and queued/batch modes.
 * Emits junit + SARIF artifacts for gate on side-effect diffs.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CiJobStatus, CiVerifyJob, CiVerifyMode, Run } from "@alibi/domain";
import { db, finishRun, persist, startRun, type RunWithActuals } from "./memory.js";

const now = () => new Date().toISOString();

function artifactRoot(): string {
  return (
    process.env.ALIBI_CI_ARTIFACT_DIR ||
    path.join(process.env.ALIBI_DATA_DIR || "./.alibi-data", "ci-artifacts")
  );
}

export function enqueueVerifyJob(opts: {
  projectId: string;
  mode?: CiVerifyMode;
  caseIds?: string[];
  trigger?: CiVerifyJob["trigger"];
  batchId?: string;
}): CiVerifyJob {
  const project = db.projects.get(opts.projectId);
  if (!project) throw new Error("project not found");

  let caseIds = opts.caseIds;
  if (!caseIds || caseIds.length === 0) {
    caseIds = [...db.cases.values()]
      .filter((c) => c.projectId === opts.projectId)
      .map((c) => c.id);
  }

  const job: CiVerifyJob = {
    id: randomUUID(),
    projectId: opts.projectId,
    mode: opts.mode ?? "immediate",
    status: "queued",
    trigger: opts.trigger ?? { kind: "manual" },
    caseIds,
    runIds: [],
    queuedAt: now(),
    batchId: opts.batchId,
  };
  db.ciJobs.set(job.id, job);
  persist();
  return job;
}

/**
 * Run a queued job: create verify runs (side-effect gate placeholders when
 * no live target). Immediate mode callers typically invoke verify-live first
 * then finalize artifacts here.
 */
export function runCiJob(
  jobId: string,
  opts?: { attachExistingRuns?: string[] },
): CiVerifyJob {
  const job = db.ciJobs.get(jobId);
  if (!job) throw new Error("ci job not found");
  if (job.status !== "queued" && job.status !== "running") {
    throw new Error(`ci job not runnable: ${job.status}`);
  }

  job.status = "running";
  job.startedAt = now();

  if (opts?.attachExistingRuns?.length) {
    job.runIds = [...opts.attachExistingRuns];
  } else if (job.runIds.length === 0) {
    for (const caseId of job.caseIds) {
      try {
        const run = startRun(job.projectId, { caseId, mode: "verify" });
        // Without a live target, mark pending→error so batch doesn't hang.
        // Immediate GitHub Action should call verify-live and attach runs.
        run.status = "pending";
        job.runIds.push(run.id);
        persist();
      } catch {
        /* skip missing cases */
      }
    }
  }

  db.ciJobs.set(job.id, job);
  persist();
  return job;
}

export function finalizeCiJob(
  jobId: string,
  opts?: { status?: CiJobStatus },
): CiVerifyJob {
  const job = db.ciJobs.get(jobId);
  if (!job) throw new Error("ci job not found");

  const runs = job.runIds
    .map((id) => db.runs.get(id))
    .filter(Boolean) as RunWithActuals[];

  for (const run of runs) {
    if (run.status === "running" || run.status === "pending") {
      finishRun(run.id);
    }
  }

  const refreshed = job.runIds
    .map((id) => db.runs.get(id))
    .filter(Boolean) as Run[];

  const allPassed =
    refreshed.length > 0 && refreshed.every((r) => r.status === "passed");
  const anyFailed = refreshed.some(
    (r) => r.status === "failed" || r.status === "error",
  );

  job.status =
    opts?.status ??
    (allPassed ? "passed" : anyFailed ? "failed" : "error");
  job.finishedAt = now();

  const artifacts = writeArtifacts(job, refreshed);
  job.artifacts = artifacts;
  db.ciJobs.set(job.id, job);
  persist();
  return job;
}

export function writeArtifacts(
  job: CiVerifyJob,
  runs: Run[],
): { junit: string; sarif: string } {
  const dir = path.join(artifactRoot(), job.id);
  fs.mkdirSync(dir, { recursive: true });
  const junitPath = path.join(dir, "junit.xml");
  const sarifPath = path.join(dir, "alibi.sarif");
  fs.writeFileSync(junitPath, toJunit(job, runs), "utf8");
  fs.writeFileSync(sarifPath, JSON.stringify(toSarif(job, runs), null, 2), "utf8");
  return { junit: junitPath, sarif: sarifPath };
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function toJunit(job: CiVerifyJob, runs: Run[]): string {
  const tests = runs.length;
  const failures = runs.filter((r) => r.status === "failed").length;
  const errors = runs.filter((r) => r.status === "error").length;
  const cases = runs
    .map((run) => {
      const name = run.caseId ?? run.id;
      const classname = `alibi.${job.projectId}`;
      if (run.status === "passed") {
        return `    <testcase classname="${xmlEscape(classname)}" name="${xmlEscape(name)}" time="0"/>`;
      }
      const diffs = run.stepResults
        .flatMap((s) => s.diffs)
        .map((d) => `${d.plugin}:${d.target}: ${d.message}`)
        .join("\n");
      const tag = run.status === "error" ? "error" : "failure";
      return `    <testcase classname="${xmlEscape(classname)}" name="${xmlEscape(name)}" time="0">
      <${tag} message="${xmlEscape(run.status)}">${xmlEscape(diffs || run.status)}</${tag}>
    </testcase>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="alibi-verify" tests="${tests}" failures="${failures}" errors="${errors}" time="0">
${cases}
</testsuite>
`;
}

export function toSarif(job: CiVerifyJob, runs: Run[]): object {
  const results: object[] = [];
  for (const run of runs) {
    for (const step of run.stepResults) {
      if (step.passed) continue;
      for (const diff of step.diffs) {
        results.push({
          ruleId: "alibi/side-effect-diff",
          level: "error",
          message: {
            text: `[${diff.plugin}] ${diff.target}: ${diff.message}`,
          },
          locations: [
            {
              logicalLocations: [
                {
                  name: run.caseId ?? run.id,
                  fullyQualifiedName: `${job.projectId}/${run.caseId ?? run.id}/${step.stepId}`,
                  kind: "alibi.step",
                },
              ],
            },
          ],
          properties: {
            expected: diff.expected,
            actual: diff.actual,
            runId: run.id,
          },
        });
      }
    }
  }

  return {
    $schema:
      "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "alibi-verify",
            informationUri: "https://github.com/valid22/alibi-ai",
            rules: [
              {
                id: "alibi/side-effect-diff",
                shortDescription: {
                  text: "Recorded side-effect contract differs from live verify",
                },
                defaultConfiguration: { level: "error" },
              },
            ],
          },
        },
        results,
        properties: {
          alibiJobId: job.id,
          alibiMode: job.mode,
          alibiProjectId: job.projectId,
        },
      },
    ],
  };
}

/** Flush all queued jobs in a batch (company chooses later PR/push runs). */
export function runQueuedBatch(opts?: {
  projectId?: string;
  batchId?: string;
}): { batchId: string; jobs: CiVerifyJob[] } {
  const batchId = opts?.batchId ?? randomUUID();
  let jobs = [...db.ciJobs.values()].filter((j) => j.status === "queued");
  if (opts?.projectId) {
    jobs = jobs.filter((j) => j.projectId === opts.projectId);
  }
  const finished: CiVerifyJob[] = [];
  for (const job of jobs) {
    job.batchId = batchId;
    job.mode = "queued";
    runCiJob(job.id);
    finished.push(finalizeCiJob(job.id));
  }
  return { batchId, jobs: finished };
}

export function listCiJobs(opts?: {
  projectId?: string;
  status?: CiJobStatus;
}): CiVerifyJob[] {
  let jobs = [...db.ciJobs.values()].sort((a, b) =>
    b.queuedAt.localeCompare(a.queuedAt),
  );
  if (opts?.projectId) jobs = jobs.filter((j) => j.projectId === opts.projectId);
  if (opts?.status) jobs = jobs.filter((j) => j.status === opts.status);
  return jobs;
}
