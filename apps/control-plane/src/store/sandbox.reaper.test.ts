import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { db } from "./memory.js";
import {
  checkoutSandbox,
  configurePool,
  ensurePoolConfig,
  poolBackoffMs,
  reapOrphans,
  releaseSandbox,
  startSandboxReaper,
  stopSandboxReaper,
  warmPool,
} from "./sandbox.js";
import { stopSession } from "./memory.js";

function clearSandboxes(projectId = "demo-coffee"): void {
  for (const [id, s] of db.sandboxes) {
    if (s.projectId === projectId) db.sandboxes.delete(id);
  }
  for (const [id, s] of db.sessions) {
    if (s.projectId === projectId) db.sessions.delete(id);
  }
}

afterEach(() => {
  stopSandboxReaper();
  clearSandboxes();
});

describe("poolBackoffMs", () => {
  it("stays within max", () => {
    for (let i = 0; i < 20; i++) {
      const v = poolBackoffMs(i, { baseMs: 10, maxMs: 100 });
      assert.ok(v >= 0 && v <= 100);
    }
  });
});

describe("reapOrphans", () => {
  it("reclaims sandbox whose session is stopped", () => {
    ensurePoolConfig("demo-coffee");
    configurePool("demo-coffee", { poolSize: 1, orphanTtlMs: 60_000 });
    clearSandboxes();
    warmPool("demo-coffee");

    const sessionId = "sess-orphan-stopped";
    db.sessions.set(sessionId, {
      id: sessionId,
      projectId: "demo-coffee",
      status: "recording",
      steps: [],
      startedAt: new Date().toISOString(),
    });
    const sb = checkoutSandbox("demo-coffee", {
      isolationMode: "warm_pool",
      sessionId,
      recorder: "junnu",
    });
    assert.equal(sb.status, "checked_out");

    stopSession(sessionId);
    // Intentionally leave sandbox checked_out (simulate crash before release).
    const stuck = db.sandboxes.get(sb.id)!;
    stuck.status = "checked_out";
    stuck.sessionId = sessionId;
    stuck.checkedOutAt = new Date().toISOString();

    const result = reapOrphans("demo-coffee");
    assert.ok(result.reaped.includes(sb.id));
    assert.equal(result.reasons[sb.id], "session_stopped");
    assert.equal(db.sandboxes.get(sb.id)?.status, "ready");
  });

  it("reclaims sandbox past orphan TTL and stops session", () => {
    ensurePoolConfig("demo-coffee");
    configurePool("demo-coffee", { poolSize: 1, orphanTtlMs: 1_000 });
    clearSandboxes();
    warmPool("demo-coffee");

    const sessionId = "sess-ttl";
    db.sessions.set(sessionId, {
      id: sessionId,
      projectId: "demo-coffee",
      status: "recording",
      steps: [],
      startedAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const sb = checkoutSandbox("demo-coffee", {
      isolationMode: "warm_pool",
      sessionId,
      recorder: "laddu",
    });
    const stuck = db.sandboxes.get(sb.id)!;
    stuck.checkedOutAt = new Date(Date.now() - 5_000).toISOString();

    const now = Date.now();
    const result = reapOrphans("demo-coffee", {
      orphanTtlMs: 1_000,
      nowMs: () => now,
    });
    assert.ok(result.reaped.includes(sb.id));
    assert.equal(result.reasons[sb.id], "ttl_exceeded");
    assert.equal(db.sessions.get(sessionId)?.status, "stopped");
    assert.equal(db.sandboxes.get(sb.id)?.status, "ready");
  });

  it("releaseSandbox is idempotent", () => {
    ensurePoolConfig("demo-coffee");
    clearSandboxes();
    warmPool("demo-coffee");
    const sessionId = "sess-idemp";
    db.sessions.set(sessionId, {
      id: sessionId,
      projectId: "demo-coffee",
      status: "recording",
      steps: [],
      startedAt: new Date().toISOString(),
    });
    const sb = checkoutSandbox("demo-coffee", {
      isolationMode: "warm_pool",
      sessionId,
    });
    const first = releaseSandbox(sb.id);
    assert.equal(first.status, "ready");
    const second = releaseSandbox(sb.id);
    assert.equal(second.status, "ready");
  });

  it("stopSession is idempotent", () => {
    const sessionId = "sess-stop-twice";
    db.sessions.set(sessionId, {
      id: sessionId,
      projectId: "demo-coffee",
      status: "recording",
      steps: [],
      startedAt: new Date().toISOString(),
    });
    const a = stopSession(sessionId);
    const b = stopSession(sessionId);
    assert.equal(a.status, "stopped");
    assert.equal(b.status, "stopped");
    assert.equal(a.stoppedAt, b.stoppedAt);
  });

  it("startSandboxReaper can be started and stopped", () => {
    startSandboxReaper({ intervalMs: 60_000 });
    startSandboxReaper({ intervalMs: 60_000 }); // no-op second call
    stopSandboxReaper();
  });
});
