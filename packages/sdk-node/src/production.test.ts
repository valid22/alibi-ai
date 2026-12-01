import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import express from "express";
import request from "supertest";
import {
  BasePlugin,
  getBuffer,
  getSandboxBinding,
  requirePinnedBinding,
  runWithSandbox,
  SandboxSafetyError,
  connectionPinKey,
  type SnapshotHandle,
  type SpanContext,
} from "@alibi/plugin-contract";
import { alibi } from "./core.js";
import { metrics, withSpan } from "./observability.js";
import { redactSql, redactValue } from "./redaction.js";

afterEach(() => {
  delete process.env.ALIBI_MODE;
  delete process.env.ALIBI_FAIL_CLOSED;
  delete process.env.ALIBI_SESSION_ID;
  delete process.env.ALIBI_RUN_ID;
  delete process.env.ALIBI_CASE_ID;
  delete process.env.ALIBI_RECORD_ALL;
  delete process.env.ALIBI_CONTROL_PLANE_URL;
  (alibi as { options: null }).options = null;
  alibi.resetVerifyState();
  metrics.reset();
});

describe("redaction", () => {
  it("redacts secret keys in nested payloads", () => {
    const out = redactValue({
      user: "alice",
      password: "hunter2",
      nested: { api_key: "sk-live", ok: 1 },
    }) as Record<string, unknown>;
    assert.equal(out.password, "[REDACTED]");
    assert.equal((out.nested as Record<string, unknown>).api_key, "[REDACTED]");
    assert.equal((out.nested as Record<string, unknown>).ok, 1);
    assert.equal(out.user, "alice");
  });

  it("redacts sql literals", () => {
    const sql = "UPDATE users SET password='hunter2' WHERE id=1";
    assert.ok(!redactSql(sql).includes("hunter2"));
    assert.ok(redactSql(sql).includes("[REDACTED]"));
  });
});

describe("sandbox pin", () => {
  it("requirePinnedBinding fail-closed", () => {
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
  });

  it("connectionPinKey distinct", () => {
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
});

describe("observability", () => {
  it("records span metrics", async () => {
    await withSpan("restore", { attributes: { plugin: "postgres" } }, () => {});
    const snap = metrics.snapshot();
    assert.equal(snap.counters["restore.count"], 1);
    assert.ok(
      snap.samples.some(
        (s) =>
          s.name === "alibi.restore.duration_ms" ||
          s.name.endsWith("duration_ms"),
      ),
    );
  });
});

describe("middleware fail-closed", () => {
  it("rejects unmarked verify traffic", async () => {
    process.env.ALIBI_MODE = "verify";
    alibi.init({ project: "demo", failClosed: true });
    const app = express();
    app.use(alibi.middleware());
    app.get("/ping", (_req, res) => res.json({ ok: true }));
    const res = await request(app).get("/ping");
    assert.equal(res.status, 403);
  });

  it("allows unmarked when failClosed off", async () => {
    process.env.ALIBI_MODE = "record";
    alibi.init({
      project: "demo",
      controlPlaneUrl: "http://cp.test",
      failClosed: false,
    });
    const app = express();
    app.use(alibi.middleware());
    app.get("/ping", (_req, res) => res.json({ ok: true }));
    const res = await request(app).get("/ping");
    assert.equal(res.status, 200);
    assert.equal(res.headers["x-alibi-span-id"], undefined);
  });

  it("sets span header for sandbox record", async () => {
    process.env.ALIBI_MODE = "record";
    alibi.init({ project: "demo", controlPlaneUrl: "http://cp.test" });
    const app = express();
    app.use(alibi.middleware());
    app.get("/ping", (_req, res) => res.json({ ok: true }));
    const res = await request(app)
      .get("/ping")
      .set("x-alibi-sandbox", "1");
    assert.equal(res.status, 200);
    assert.ok(res.headers["x-alibi-span-id"]);
  });
});

class RecordingPlugin extends BasePlugin {
  override name = "mem";
  restored = 0;
  private data: Record<string, unknown> = { value: 1 };

  override async snapshot(_span: SpanContext): Promise<SnapshotHandle> {
    return {
      plugin: this.name,
      ref: "mem://1",
      createdAt: "2020-01-01T00:00:00Z",
      data: { ...this.data },
    };
  }

  override async restore(
    _span: SpanContext,
    handle: SnapshotHandle,
  ): Promise<void> {
    this.restored += 1;
    if (handle.data) this.data = { ...handle.data };
  }
}

describe("middleware record/verify", () => {
  it("uploads recorded step with redacted password", async () => {
    process.env.ALIBI_MODE = "record";
    process.env.ALIBI_SESSION_ID = "sess-redact";

    const uploads: Array<Record<string, unknown>> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/sessions/sess-redact/steps")) {
        uploads.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ id: "s1", order: 1 }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      alibi.init({
        project: "demo",
        plugins: [],
        controlPlaneUrl: "http://cp.test",
        redact: true,
      });
      const app = express();
      app.use(express.json());
      app.use(alibi.middleware());
      app.post("/login", (req, res) => res.json({ ok: true, body: req.body }));

      const res = await request(app)
        .post("/login")
        .set("x-alibi-sandbox", "1")
        .send({ user: "alice", password: "hunter2" });
      assert.equal(res.status, 200);

      // Allow finish hook to flush
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(uploads.length, 1);
      const body = uploads[0]!.request as { body: Record<string, unknown> };
      assert.equal(body.body.password, "[REDACTED]");
      assert.equal(body.body.user, "alice");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("verify restores baseline and reports pass", async () => {
    process.env.ALIBI_MODE = "verify";
    process.env.ALIBI_RUN_ID = "run-1";
    process.env.ALIBI_CASE_ID = "case-1";

    const reports: Array<Record<string, unknown>> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/projects/demo")) {
        return json({ id: "demo", activeBaselineId: "b1" });
      }
      if (url.endsWith("/projects/demo/baselines")) {
        return json([{ id: "b1", version: 1, snapshot: { mem: { value: 9 } } }]);
      }
      if (url.endsWith("/cases/case-1")) {
        return json({
          id: "case-1",
          steps: [
            {
              id: "s1",
              order: 1,
              request: { method: "POST", path: "/echo" },
              response: { status: 200 },
              mutations: [
                {
                  plugin: "mem",
                  op: "SET",
                  target: "echo",
                  before: null,
                  after: { drinkId: "latte" },
                },
              ],
              reads: [],
              ignoreRules: [],
            },
          ],
        });
      }
      if (url.includes("/runs/run-1/steps")) {
        reports.push(JSON.parse(String(init?.body)));
        return json({ id: "run-1" }, 201);
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      const plugin = new RecordingPlugin();
      alibi.init({
        project: "demo",
        plugins: [plugin],
        controlPlaneUrl: "http://cp.test",
      });
      const app = express();
      app.use(express.json());
      app.use(alibi.middleware());
      app.post("/echo", (req, res) => {
        const buf = getBuffer();
        buf?.addMutation({
          plugin: "mem",
          op: "SET",
          target: "echo",
          before: null,
          after: req.body,
        });
        res.json(req.body);
      });

      const res = await request(app)
        .post("/echo")
        .set("x-alibi-sandbox", "1")
        .send({ drinkId: "latte" });
      assert.equal(res.status, 200);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(plugin.restored, 1);
      assert.equal(reports.length, 1);
      assert.equal(reports[0]!.passed, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("binds sandbox id from control plane", async () => {
    process.env.ALIBI_MODE = "record";
    process.env.ALIBI_SESSION_ID = "sess";

    let seenSchema: string | undefined;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/sandboxes/sb-alice")) {
        return json({
          id: "sb-alice",
          projectId: "demo",
          mode: "schema_prefix",
          dataPlane: "schema_prefix",
          sql: { schema: "alibi_alice" },
          redis: { prefix: "alibi:alice:", db: 1 },
          recorder: "alice",
        });
      }
      if (url.includes("/sessions/sess/steps")) {
        return json({ id: "st", order: 1 }, 201);
      }
      void init;
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      alibi.init({
        project: "demo",
        controlPlaneUrl: "http://cp.test",
        sessionId: "sess",
      });
      const app = express();
      app.use(alibi.middleware());
      app.get("/who", (_req, res) => {
        const b = getSandboxBinding();
        seenSchema = b?.sqlSchema;
        res.json({ ok: true, id: b?.id });
      });

      const res = await request(app)
        .get("/who")
        .set("x-alibi-sandbox", "1")
        .set("x-alibi-sandbox-id", "sb-alice");
      assert.equal(res.status, 200);
      assert.equal(res.headers["x-alibi-sandbox-id"], "sb-alice");
      assert.equal(res.body.id, "sb-alice");
      assert.equal(seenSchema, "alibi_alice");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
