/**
 * Baseline object storage — checksums, schema fingerprints, migrate/rebase.
 *
 * Backends: local filesystem under ALIBI_OBJECT_STORE_DIR (default),
 * designed so an S3-compatible adapter can replace put/get later.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Baseline, BaselineMigrateHook } from "@alibi/domain";
import {
  captureBaseline,
  db,
  persist,
  type BaselineWithSnapshot,
} from "./memory.js";
import { ensurePolicy } from "./policy.js";

function objectRoot(): string {
  return (
    process.env.ALIBI_OBJECT_STORE_DIR ||
    path.join(process.env.ALIBI_DATA_DIR || "./.alibi-data", "objects")
  );
}

export function sha256(payload: unknown): string {
  const raw =
    typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  return createHash("sha256").update(raw).digest("hex");
}

export function putObject(
  key: string,
  body: string | Buffer,
): { key: string; sha256: string; bytes: number } {
  const root = objectRoot();
  const full = path.join(root, key);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  fs.writeFileSync(full, buf);
  return { key, sha256: sha256(buf), bytes: buf.length };
}

export function getObject(key: string): Buffer | null {
  const full = path.join(objectRoot(), key);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full);
}

export function objectExists(key: string): boolean {
  return fs.existsSync(path.join(objectRoot(), key));
}

/** Compute a stable schema fingerprint from plugin snapshot shapes. */
export function schemaFingerprintFromSnapshot(
  snapshot: Record<string, unknown> | undefined,
): string {
  if (!snapshot) return "empty";
  const parts: string[] = [];
  for (const [plugin, data] of Object.entries(snapshot).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (plugin === "postgres" || plugin === "sql") {
      const tables = (data as { tables?: Record<string, unknown> })?.tables;
      const names = tables ? Object.keys(tables).sort() : [];
      parts.push(`pg:${names.join(",")}`);
    } else if (plugin === "redis") {
      const keys = (data as { keys?: Record<string, { type?: string }> })?.keys;
      const types = keys
        ? Object.keys(keys)
            .sort()
            .map((k) => `${k}:${keys[k]?.type ?? "?"}`)
        : [];
      parts.push(`redis:${types.length}`);
    } else {
      parts.push(`${plugin}:${sha256(data).slice(0, 8)}`);
    }
  }
  return parts.join("+") || "empty";
}

/**
 * Persist snapshot bytes to object store and attach checksums + storageRefs.
 */
export function persistBaselineObjects(
  baseline: BaselineWithSnapshot,
): BaselineWithSnapshot {
  const snapshot = baseline.snapshot ?? {};
  const objectKey = `baselines/${baseline.projectId}/v${baseline.version}.json`;
  const serialized = JSON.stringify(snapshot);
  const stored = putObject(objectKey, serialized);

  const sqlKey = `baselines/${baseline.projectId}/v${baseline.version}.sql.json`;
  const redisKey = `baselines/${baseline.projectId}/v${baseline.version}.redis.json`;
  const sqlPayload = snapshot.postgres ?? snapshot.sql;
  const redisPayload = snapshot.redis;
  const sqlStored = sqlPayload
    ? putObject(sqlKey, JSON.stringify(sqlPayload))
    : null;
  const redisStored = redisPayload
    ? putObject(redisKey, JSON.stringify(redisPayload))
    : null;

  baseline.storageRefs = {
    ...baseline.storageRefs,
    object: objectKey,
    sql: sqlStored?.key ?? baseline.storageRefs.sql,
    redis: redisStored?.key ?? baseline.storageRefs.redis,
  };
  baseline.checksums = {
    snapshotSha256: stored.sha256,
    sql: sqlStored?.sha256,
    redis: redisStored?.sha256,
  };
  if (!baseline.schemaFingerprint) {
    baseline.schemaFingerprint = schemaFingerprintFromSnapshot(snapshot);
  }
  const policy = ensurePolicy(baseline.projectId);
  if (!baseline.env) baseline.env = policy.currentEnv;

  db.baselines.set(baseline.id, baseline);
  persist();
  return baseline;
}

export function verifyBaselineChecksum(
  baselineId: string,
): { ok: boolean; expected?: string; actual?: string; error?: string } {
  const baseline = db.baselines.get(baselineId);
  if (!baseline) return { ok: false, error: "baseline not found" };
  const key = baseline.storageRefs.object;
  if (!key) {
    // Inline-only baseline — hash snapshot in memory
    if (!baseline.checksums?.snapshotSha256) {
      return { ok: true };
    }
    const actual = sha256(baseline.snapshot ?? {});
    return {
      ok: actual === baseline.checksums.snapshotSha256,
      expected: baseline.checksums.snapshotSha256,
      actual,
    };
  }
  const buf = getObject(key);
  if (!buf) return { ok: false, error: "object missing" };
  const actual = sha256(buf);
  const expected = baseline.checksums?.snapshotSha256;
  if (!expected) return { ok: false, error: "no checksum recorded" };
  return { ok: actual === expected, expected, actual };
}

export function captureBaselineToStore(
  projectId: string,
  opts: {
    label?: string;
    schemaFingerprint?: string;
    storageRefs?: Baseline["storageRefs"];
    snapshot?: Record<string, unknown>;
  },
): BaselineWithSnapshot {
  const fingerprint =
    opts.schemaFingerprint ||
    schemaFingerprintFromSnapshot(opts.snapshot);
  const baseline = captureBaseline(projectId, {
    ...opts,
    schemaFingerprint: fingerprint,
  });
  return persistBaselineObjects(baseline);
}

/**
 * When schema drifts, rebase: create a new baseline version from current
 * snapshot while recording the parent + migrate hook.
 */
export function rebaseBaseline(
  projectId: string,
  opts: {
    fromBaselineId?: string;
    snapshot?: Record<string, unknown>;
    label?: string;
    strategy?: BaselineMigrateHook["strategy"];
    note?: string;
  },
): {
  baseline: BaselineWithSnapshot;
  hook: BaselineMigrateHook;
} {
  const project = db.projects.get(projectId);
  if (!project) throw new Error("project not found");
  const fromId = opts.fromBaselineId ?? project.activeBaselineId;
  const parent = fromId ? db.baselines.get(fromId) : undefined;
  const fromFp = parent?.schemaFingerprint ?? "unknown";
  const snapshot = opts.snapshot ?? parent?.snapshot ?? {};
  const toFp = schemaFingerprintFromSnapshot(snapshot);

  const baseline = captureBaselineToStore(projectId, {
    label: opts.label ?? `rebase from ${parent?.version ?? "?"}`,
    schemaFingerprint: toFp,
    snapshot,
  });
  baseline.rebasedFromId = parent?.id;
  db.baselines.set(baseline.id, baseline);

  const hook: BaselineMigrateHook = {
    fromFingerprint: fromFp,
    toFingerprint: toFp,
    strategy: opts.strategy ?? "rebase",
    note: opts.note,
  };
  const hooks = db.migrateHooks.get(projectId) ?? [];
  hooks.push(hook);
  db.migrateHooks.set(projectId, hooks);
  persist();
  return { baseline, hook };
}

export function listMigrateHooks(projectId: string): BaselineMigrateHook[] {
  return db.migrateHooks.get(projectId) ?? [];
}

/** Ensure seeded demo baselines get object-store refs + checksums. */
export function ensureDemoBaselineObjects(projectId: string): void {
  for (const b of db.baselines.values()) {
    if (b.projectId !== projectId) continue;
    if (b.checksums?.snapshotSha256) continue;
    if (b.snapshot) persistBaselineObjects(b);
  }
}
