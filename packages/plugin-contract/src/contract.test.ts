import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BasePlugin,
  ObservationBuffer,
  connectionPinKey,
  emptyObserve,
  getBuffer,
  getSandboxBinding,
  requirePinnedBinding,
  runWithSandbox,
  runWithSpanAsync,
  sandboxBindingFromApi,
  SandboxSafetyError,
} from "./index.js";

describe("plugin-contract", () => {
  it("sandboxBindingFromApi maps sql/redis fields", () => {
    const b = sandboxBindingFromApi({
      id: "sb-1",
      projectId: "demo",
      mode: "schema_prefix",
      dataPlane: "schema_prefix",
      sql: { schema: "alibi_s1", connectionString: "postgres://x" },
      redis: { prefix: "alibi:s1:", db: 1, url: "redis://x/1" },
      recorder: "junnu",
    });
    assert.equal(b.id, "sb-1");
    assert.equal(b.sqlSchema, "alibi_s1");
    assert.equal(b.redisPrefix, "alibi:s1:");
    assert.equal(b.recorder, "junnu");
  });

  it("sandboxBindingFromApi maps k8s_job and branch_db", () => {
    const k8s = sandboxBindingFromApi({
      id: "sb-k",
      projectId: "demo",
      mode: "k8s_job",
      dataPlane: "k8s_job",
      sql: {
        schema: "alibi_sandbox",
        connectionString: "postgres://alibi@127.0.0.1:30011/alibi_sandbox",
      },
      redis: { prefix: "alibi:", db: 1, url: "redis://127.0.0.1:30111/1" },
      k8s: {
        namespace: "alibi-sandboxes",
        jobName: "alibi-sbx-k1",
        status: "logical",
      },
    });
    assert.equal(k8s.mode, "k8s_job");
    assert.equal(k8s.k8s?.jobName, "alibi-sbx-k1");
    assert.match(k8s.sqlConnectionString ?? "", /30011/);

    const br = sandboxBindingFromApi({
      id: "sb-b",
      projectId: "demo",
      mode: "branch_db",
      dataPlane: "branch_db",
      sql: {
        schema: "public",
        database: "alibi_br_b1",
        connectionString: "postgres://x/alibi_br_b1",
      },
      redis: { prefix: "alibi:br_b1:", db: 1 },
      branch: {
        provider: "local",
        branchId: "br-b1-deadbeef",
        status: "local:created",
      },
    });
    assert.equal(br.mode, "branch_db");
    assert.equal(br.branch?.provider, "local");
    assert.equal(br.redisPrefix, "alibi:br_b1:");
    assert.equal(br.sqlDatabase, "alibi_br_b1");
  });

  it("requirePinnedBinding is fail-closed", () => {
    assert.throws(() => requirePinnedBinding(), SandboxSafetyError);
    runWithSandbox(
      {
        id: "sb-1",
        projectId: "demo",
        mode: "schema_prefix",
        dataPlane: "schema_prefix",
        sqlSchema: "alibi_s1",
        redisPrefix: "alibi:",
        redisDb: 1,
      },
      () => {
        const b = requirePinnedBinding("sb-1");
        assert.equal(b.sqlSchema, "alibi_s1");
        assert.throws(() => requirePinnedBinding("other"), SandboxSafetyError);
      },
    );
    assert.equal(getSandboxBinding(), undefined);
  });

  it("connectionPinKey differs across sandboxes", () => {
    const a = {
      id: "a",
      projectId: "demo",
      mode: "schema_prefix",
      dataPlane: "schema_prefix",
      sqlSchema: "alibi_a",
      redisPrefix: "alibi:a:",
      redisDb: 1,
    };
    const b = {
      id: "b",
      projectId: "demo",
      mode: "schema_prefix",
      dataPlane: "schema_prefix",
      sqlSchema: "alibi_b",
      redisPrefix: "alibi:b:",
      redisDb: 2,
    };
    assert.notEqual(connectionPinKey(a, "sql"), connectionPinKey(b, "sql"));
    assert.notEqual(
      connectionPinKey(a, "redis"),
      connectionPinKey(b, "redis"),
    );
  });

  it("observe drains buffer for plugin name", async () => {
    const plugin = new BasePlugin();
    plugin.name = "x";
    await runWithSpanAsync(
      {
        spanId: "s1",
        requestId: "r1",
        projectId: "demo",
        mode: "record",
      },
      async () => {
        const buf = getBuffer();
        assert.ok(buf);
        buf!.addMutation({
          plugin: "x",
          op: "SET",
          target: "k",
          after: 1,
        });
        buf!.addMutation({
          plugin: "other",
          op: "SET",
          target: "z",
          after: 2,
        });
        const obs = await plugin.observe({
          spanId: "s1",
          requestId: "r1",
          projectId: "demo",
          mode: "record",
        });
        assert.equal(obs.mutations.length, 1);
        assert.equal(obs.mutations[0]!.target, "k");
      },
    );
  });

  it("diff detects mutation mismatch", async () => {
    const plugin = new BasePlugin();
    plugin.name = "x";
    const result = await plugin.diff(
      {
        spanId: "s",
        requestId: "r",
        projectId: "demo",
        mode: "verify",
      },
      {
        mutations: [{ plugin: "x", op: "SET", target: "a", after: 1 }],
        reads: [],
      },
      {
        mutations: [{ plugin: "x", op: "SET", target: "a", after: 2 }],
        reads: [],
      },
    );
    assert.equal(result.passed, false);
    assert.ok(result.entries.length);
  });

  it("emptyObserve and ObservationBuffer helpers", () => {
    assert.deepEqual(emptyObserve(), { mutations: [], reads: [] });
    const buf = new ObservationBuffer();
    buf.addRead({ plugin: "r", op: "GET", target: "k", result: 1 });
    assert.equal(buf.reads.length, 1);
    buf.clear();
    assert.equal(buf.reads.length, 0);
  });
});
