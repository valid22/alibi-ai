import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, mock } from "node:test";
import { computeBackoffMs, isTransientCpError, retryWithBackoff } from "./backoff.js";
import { ControlPlaneClient } from "./client.js";
import { OfflineQueue, resetOfflineQueueForTests } from "./offline-queue.js";
import { metrics } from "./observability.js";

afterEach(() => {
  resetOfflineQueueForTests();
  metrics.reset();
  mock.restoreAll();
});

describe("backoff", () => {
  it("bounds computeBackoffMs", () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const v = computeBackoffMs(attempt, { baseMs: 50, maxMs: 200 });
      assert.ok(v >= 0 && v <= 200);
    }
  });

  it("retries until success", async () => {
    let n = 0;
    const sleeps: number[] = [];
    const out = await retryWithBackoff(
      async () => {
        n += 1;
        if (n < 3) throw new Error("control-plane GET /x -> 503 down");
        return "ok";
      },
      {
        maxRetries: 3,
        baseMs: 1,
        maxMs: 5,
        retryOn: isTransientCpError,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    assert.equal(out, "ok");
    assert.equal(n, 3);
    assert.equal(sleeps.length, 2);
  });

  it("detects transient status codes", () => {
    assert.equal(
      isTransientCpError(new Error("control-plane POST /a -> 503 nope")),
      true,
    );
    assert.equal(
      isTransientCpError(new Error("control-plane POST /a -> 400 bad")),
      false,
    );
  });
});

describe("offline queue", () => {
  it("persists and flushes FIFO", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alibi-oq-"));
    const file = path.join(dir, "q.json");
    const q = new OfflineQueue({ path: file, maxSize: 10 });
    q.enqueue("POST", "/sessions/s/steps", { a: 1 });
    q.enqueue("POST", "/sessions/s/steps", { a: 2 });
    assert.equal(q.length, 2);

    const sent: unknown[] = [];
    const result = await q.flush(async (_m, _p, body) => {
      sent.push(body);
    });
    assert.equal(result.flushed, 2);
    assert.deepEqual(sent, [{ a: 1 }, { a: 2 }]);

    const q2 = new OfflineQueue({ path: file });
    assert.equal(q2.length, 0);
  });
});

describe("ControlPlaneClient resilience", () => {
  it("queues upload_step after exhausted retries", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alibi-oq-"));
    const queue = new OfflineQueue({ path: path.join(dir, "q.json") });
    const client = new ControlPlaneClient("http://cp.test", {
      maxRetries: 1,
      offlineQueue: queue,
      enableOfflineQueue: true,
      timeoutMs: 50,
    });

    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error("fetch failed");
    }) as typeof fetch;

    try {
      const out = (await client.uploadStep("sess", {
        request: { method: "GET", path: "/" },
      })) as { queued?: boolean };
      assert.equal(out.queued, true);
      assert.equal(client.offlinePending, 1);
      assert.equal(calls, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("flushes queued ops on recovery", async () => {
    const queue = new OfflineQueue({ maxSize: 10 });
    queue.enqueue("POST", "/sessions/sess/steps", {
      request: { method: "GET", path: "/menu" },
    });
    const client = new ControlPlaneClient("http://cp.test", {
      maxRetries: 0,
      offlineQueue: queue,
      enableOfflineQueue: true,
    });

    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const url = String(input);
      calls.push(`${method} ${url}`);
      if (method === "GET") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ id: "st", order: 1 }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      assert.equal(client.offlinePending, 1);
      const flushed = await client.flushQueue();
      assert.equal(flushed.flushed, 1, `flush errors: ${flushed.errors.join("; ")}`);
      assert.equal(client.offlinePending, 0);
      assert.ok(calls.some((c) => c.startsWith("POST ")));

      // Opportunistic flush after a later successful call:
      queue.enqueue("POST", "/runs/r/steps", { passed: true });
      await client.health();
      assert.equal(client.offlinePending, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
