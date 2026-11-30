/**
 * Project policy — retention, PII scrub, approve perms, env promotion.
 */

import type { ActorRole, ProjectPolicy } from "@alibi/domain";
import { db, persist } from "./memory.js";

const now = () => new Date().toISOString();

const DEFAULT_PII_PATHS = [
  "*.password",
  "*.ssn",
  "*.email",
  "*.phone",
  "*.creditCard",
  "*.authorization",
  "headers.authorization",
  "headers.cookie",
];

export function defaultPolicy(projectId: string): ProjectPolicy {
  return {
    projectId,
    retentionDays: 90,
    piiScrub: true,
    piiPaths: [...DEFAULT_PII_PATHS],
    approveRoles: ["approver", "admin"],
    envPromotion: ["dev", "staging", "prod"],
    currentEnv: "dev",
    updatedAt: now(),
  };
}

export function ensurePolicy(projectId: string): ProjectPolicy {
  let policy = db.policies.get(projectId);
  if (!policy) {
    policy = defaultPolicy(projectId);
    db.policies.set(projectId, policy);
    persist();
  }
  return policy;
}

export function updatePolicy(
  projectId: string,
  patch: Partial<Omit<ProjectPolicy, "projectId">>,
): ProjectPolicy {
  const policy = ensurePolicy(projectId);
  if (patch.retentionDays != null) policy.retentionDays = patch.retentionDays;
  if (patch.piiScrub != null) policy.piiScrub = patch.piiScrub;
  if (patch.piiPaths) policy.piiPaths = patch.piiPaths;
  if (patch.approveRoles) policy.approveRoles = patch.approveRoles as ActorRole[];
  if (patch.envPromotion) policy.envPromotion = patch.envPromotion;
  if (patch.currentEnv) policy.currentEnv = patch.currentEnv;
  policy.updatedAt = now();
  db.policies.set(projectId, policy);
  persist();
  return policy;
}

const SECRET_KEY_RE =
  /password|secret|token|authorization|api[_-]?key|ssn|credit|card|cookie/i;

/** Scrub PII / secrets from an arbitrary JSON-ish value. */
export function scrubPii(
  value: unknown,
  extraPaths: string[] = [],
): unknown {
  return scrubWalk(value, "", extraPaths);
}

function pathMatches(path: string, patterns: string[]): boolean {
  const lower = path.toLowerCase();
  for (const p of patterns) {
    const norm = p.replace(/^\*\./, "").toLowerCase();
    if (lower === norm || lower.endsWith(`.${norm}`) || lower === p.toLowerCase()) {
      return true;
    }
    if (p.startsWith("*.") && lower.endsWith(`.${norm}`)) return true;
  }
  return false;
}

function scrubWalk(
  value: unknown,
  path: string,
  extra: string[],
): unknown {
  if (value == null) return value;
  if (Array.isArray(value)) {
    return value.map((v, i) => scrubWalk(v, `${path}[${i}]`, extra));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const child = path ? `${path}.${k}` : k;
      if (SECRET_KEY_RE.test(k) || pathMatches(child, extra) || pathMatches(k, extra)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = scrubWalk(v, child, extra);
      }
    }
    return out;
  }
  return value;
}

/**
 * Apply retention: drop finished runs / stopped sessions older than policy.
 * Returns counts deleted.
 */
export function applyRetention(projectId: string): {
  runsDeleted: number;
  sessionsDeleted: number;
} {
  const policy = ensurePolicy(projectId);
  if (policy.retentionDays <= 0) {
    return { runsDeleted: 0, sessionsDeleted: 0 };
  }
  const cutoff = Date.now() - policy.retentionDays * 24 * 60 * 60 * 1000;
  let runsDeleted = 0;
  let sessionsDeleted = 0;
  for (const [id, run] of db.runs) {
    if (run.projectId !== projectId) continue;
    if (!run.finishedAt) continue;
    if (Date.parse(run.finishedAt) < cutoff) {
      db.runs.delete(id);
      runsDeleted += 1;
    }
  }
  for (const [id, session] of db.sessions) {
    if (session.projectId !== projectId) continue;
    if (session.status === "recording") continue;
    const ts = session.stoppedAt ?? session.startedAt;
    if (ts && Date.parse(ts) < cutoff) {
      db.sessions.delete(id);
      sessionsDeleted += 1;
    }
  }
  if (runsDeleted || sessionsDeleted) persist();
  return { runsDeleted, sessionsDeleted };
}

/**
 * Promote active baseline along envPromotion chain (dev → staging → …).
 */
export function promoteBaselineEnv(
  projectId: string,
  opts?: { toEnv?: string },
): { policy: ProjectPolicy; from: string; to: string } {
  const policy = ensurePolicy(projectId);
  const chain = policy.envPromotion;
  const from = policy.currentEnv;
  let to = opts?.toEnv;
  if (!to) {
    const idx = chain.indexOf(from);
    if (idx < 0 || idx >= chain.length - 1) {
      throw new Error(`cannot promote from env "${from}"`);
    }
    to = chain[idx + 1];
  }
  if (!chain.includes(to)) {
    throw new Error(`unknown env "${to}"`);
  }
  const fromIdx = chain.indexOf(from);
  const toIdx = chain.indexOf(to);
  if (toIdx < fromIdx) {
    throw new Error(`cannot demote ${from} → ${to}`);
  }
  policy.currentEnv = to;
  policy.updatedAt = now();
  db.policies.set(projectId, policy);

  const project = db.projects.get(projectId);
  if (project?.activeBaselineId) {
    const baseline = db.baselines.get(project.activeBaselineId);
    if (baseline) {
      baseline.env = to;
    }
  }
  persist();
  return { policy, from, to };
}
