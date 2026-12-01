import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import {
  checkoutSandbox,
  createSandbox,
  releaseSandbox,
  startSessionWithSandbox,
} from "./sandbox.js";
import { db } from "./memory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = "test-isolation-56";

afterEach(() => {
  for (const [id, s] of [...db.sandboxes.entries()]) {
    if (s.projectId === PROJECT) db.sandboxes.delete(id);
  }
  for (const [id, s] of [...db.sessions.entries()]) {
    if (s.projectId === PROJECT) db.sessions.delete(id);
  }
  db.poolConfigs.delete(PROJECT);
});

describe("isolation modes 5–6", () => {
  it("k8s_job allocates logical binding when kubectl absent", () => {
    const sandbox = createSandbox(PROJECT, "k8s_job", { provision: true });
    assert.equal(sandbox.mode, "k8s_job");
    assert.equal(sandbox.dataPlane, "k8s_job");
    assert.ok(sandbox.k8s);
    assert.equal(sandbox.k8s!.namespace, process.env.ALIBI_K8S_NAMESPACE || "alibi-sandboxes");
    assert.match(sandbox.k8s!.jobName, /^alibi-sbx-k/);
    assert.equal(sandbox.status, "ready");
    assert.ok(sandbox.sql.connectionString);
    assert.ok(sandbox.k8s!.status);

    const manifest = path.resolve(__dirname, "../../../../k8s/sandbox/sandbox-job.yaml");
    assert.ok(fs.existsSync(manifest), "k8s manifest should ship in repo");
  });

  it("branch_db allocates local branch binding", () => {
    const prev = process.env.ALIBI_BRANCH_PROVIDER;
    process.env.ALIBI_BRANCH_PROVIDER = "local";
    try {
      const sandbox = createSandbox(PROJECT, "branch_db", { provision: true });
      assert.equal(sandbox.mode, "branch_db");
      assert.equal(sandbox.dataPlane, "branch_db");
      assert.ok(sandbox.branch);
      assert.equal(sandbox.branch!.provider, "local");
      assert.match(sandbox.redis.prefix ?? "", /^alibi:br_/);
      assert.match(sandbox.sql.database ?? "", /^alibi_br_/);
      assert.equal(sandbox.status, "ready");
    } finally {
      if (prev === undefined) delete process.env.ALIBI_BRANCH_PROVIDER;
      else process.env.ALIBI_BRANCH_PROVIDER = prev;
    }
  });

  it("checkout + release tears down ephemeral modes", () => {
    const { session, sandbox } = startSessionWithSandbox(PROJECT, {
      isolationMode: "k8s_job",
      recorder: "laddu-k8s",
    });
    assert.equal(session.isolationMode, "k8s_job");
    assert.equal(session.sandboxId, sandbox.id);
    assert.equal(sandbox.status, "checked_out");

    const released = releaseSandbox(sandbox.id);
    assert.equal(released.mode, "k8s_job");
    assert.equal(db.sandboxes.has(sandbox.id), false);

    const br = checkoutSandbox(PROJECT, {
      isolationMode: "branch_db",
      sessionId: "sess-br",
      recorder: "junnu-branch",
    });
    assert.equal(br.mode, "branch_db");
    releaseSandbox(br.id);
    assert.equal(db.sandboxes.has(br.id), false);
  });

  it("create without provision stays logical", () => {
    const k8s = createSandbox(PROJECT, "k8s_job", { provision: false });
    assert.equal(k8s.k8s?.status, "logical");
    const br = createSandbox(PROJECT, "branch_db", { provision: false });
    assert.equal(br.branch?.status, "logical");
  });
});
