/**
 * Auth / tenancy — API keys, actors, session privacy, approve audit.
 *
 * Locked: live Record sessions private to recorder; saved cases/runs shared
 * project-wide; audit who approved what.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  Actor,
  ActorRole,
  ApiKey,
  AuditAction,
  AuditEvent,
  RecordSession,
} from "@alibi/domain";
import { db, persist } from "./memory.js";

const now = () => new Date().toISOString();

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function seedAuth(): void {
  if (db.actors.size > 0) return;

  const junnu: Actor = {
    id: "actor-junnu",
    workspaceId: "default",
    displayName: "Junnu",
    roles: ["admin", "recorder", "approver", "viewer"],
  };
  const laddu: Actor = {
    id: "actor-laddu",
    workspaceId: "default",
    displayName: "Laddu",
    roles: ["recorder", "approver", "viewer"],
  };
  const viewer: Actor = {
    id: "actor-viewer",
    workspaceId: "default",
    displayName: "Viewer",
    roles: ["viewer"],
  };
  db.actors.set(junnu.id, junnu);
  db.actors.set(laddu.id, laddu);
  db.actors.set(viewer.id, viewer);

  // Demo keys — secrets shown once in seed; hashes stored.
  // junnu-key-demo / laddu-key-demo / viewer-key-demo
  for (const [actorId, secret, label] of [
    ["actor-junnu", "junnu-key-demo", "Junnu demo key"],
    ["actor-laddu", "laddu-key-demo", "Laddu demo key"],
    ["actor-viewer", "viewer-key-demo", "Viewer demo key"],
  ] as const) {
    const key: ApiKey = {
      id: randomUUID(),
      workspaceId: "default",
      actorId,
      prefix: secret.slice(0, 8),
      secretHash: hashSecret(secret),
      label,
      createdAt: now(),
    };
    db.apiKeys.set(key.id, key);
  }
  persist();
}

export function mintApiKey(
  actorId: string,
  opts?: { label?: string },
): { key: ApiKey; secret: string } {
  const actor = db.actors.get(actorId);
  if (!actor) throw new Error("actor not found");
  const secret = `alibi_${randomBytes(24).toString("base64url")}`;
  const key: ApiKey = {
    id: randomUUID(),
    workspaceId: actor.workspaceId,
    actorId: actor.id,
    prefix: secret.slice(0, 12),
    secretHash: hashSecret(secret),
    label: opts?.label,
    createdAt: now(),
  };
  db.apiKeys.set(key.id, key);
  persist();
  return { key, secret };
}

export function resolveApiKey(raw: string | undefined | null): Actor | null {
  if (!raw) return null;
  const secret = raw.replace(/^Bearer\s+/i, "").trim();
  if (!secret) return null;
  const h = hashSecret(secret);
  for (const key of db.apiKeys.values()) {
    if (key.revokedAt) continue;
    if (key.secretHash === h) {
      return db.actors.get(key.actorId) ?? null;
    }
  }
  return null;
}

export function actorFromRequest(headers: {
  authorization?: string;
  "x-alibi-api-key"?: string;
  "x-alibi-actor"?: string;
}): Actor | null {
  const fromKey =
    resolveApiKey(headers["x-alibi-api-key"]) ||
    resolveApiKey(headers.authorization);
  if (fromKey) return fromKey;

  // Dev convenience: X-Alibi-Actor: junnu|laddu|viewer (or actor id)
  const hint = headers["x-alibi-actor"]?.trim();
  if (!hint) return null;
  const byId = db.actors.get(hint);
  if (byId) return byId;
  const byName = [...db.actors.values()].find(
    (a) => a.displayName.toLowerCase() === hint.toLowerCase(),
  );
  return byName ?? null;
}

export function hasRole(actor: Actor, role: ActorRole): boolean {
  return actor.roles.includes(role) || actor.roles.includes("admin");
}

export function canApprove(actor: Actor, approveRoles: ActorRole[]): boolean {
  if (actor.roles.includes("admin")) return true;
  return approveRoles.some((r) => actor.roles.includes(r));
}

/**
 * Live Record sessions are private to the recorder.
 * Stopped sessions and anything after save-case are project-visible via cases.
 */
export function canViewSession(
  session: RecordSession,
  actor: Actor | null,
): boolean {
  if (session.status !== "recording") return true;
  if (!actor) return false;
  if (hasRole(actor, "admin")) return true;
  if (!session.recorder) return hasRole(actor, "viewer");
  return (
    session.recorder === actor.id ||
    session.recorder === actor.displayName ||
    session.recorder.toLowerCase() === actor.displayName.toLowerCase()
  );
}

export function appendAudit(opts: {
  workspaceId?: string;
  projectId?: string;
  actor: Actor;
  action: AuditAction;
  targetType: string;
  targetId: string;
  detail?: Record<string, unknown>;
}): AuditEvent {
  const event: AuditEvent = {
    id: randomUUID(),
    workspaceId: opts.workspaceId ?? opts.actor.workspaceId,
    projectId: opts.projectId,
    actorId: opts.actor.id,
    actorName: opts.actor.displayName,
    action: opts.action,
    targetType: opts.targetType,
    targetId: opts.targetId,
    detail: opts.detail,
    createdAt: now(),
  };
  db.auditEvents.set(event.id, event);
  persist();
  return event;
}

export function listAudit(opts?: {
  projectId?: string;
  action?: AuditAction;
  limit?: number;
}): AuditEvent[] {
  let events = [...db.auditEvents.values()].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  if (opts?.projectId) {
    events = events.filter((e) => e.projectId === opts.projectId);
  }
  if (opts?.action) {
    events = events.filter((e) => e.action === opts.action);
  }
  const limit = opts?.limit ?? 100;
  return events.slice(0, limit);
}
