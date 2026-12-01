/**
 * Hosted environments — minimal control-plane hooks.
 *
 * Provisioning is stubbed locally (status transitions) so the API + UI work
 * without a real cloud provider. Compose/BYO templates are config-driven.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  HostedEnvProvider,
  HostedEnvStatus,
  HostedEnvTemplate,
  HostedEnvironment,
  IsolationMode,
} from "@alibi/domain";
import { db, persist } from "./memory.js";

const now = () => new Date().toISOString();

export function listHostedEnvs(projectId: string): HostedEnvironment[] {
  return [...db.hostedEnvs.values()]
    .filter((e) => e.projectId === projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getHostedEnv(id: string): HostedEnvironment | undefined {
  return db.hostedEnvs.get(id);
}

export function createHostedEnv(opts: {
  projectId: string;
  name: string;
  provider?: HostedEnvProvider;
  region?: string;
  isolationMode?: IsolationMode;
  config?: Record<string, unknown>;
  endpoints?: HostedEnvironment["endpoints"];
}): HostedEnvironment {
  if (!db.projects.get(opts.projectId)) {
    throw new Error("project not found");
  }
  const name = opts.name.trim();
  if (!name) throw new Error("name required");
  const env: HostedEnvironment = {
    id: randomUUID(),
    projectId: opts.projectId,
    name,
    status: "pending",
    provider: opts.provider ?? "compose",
    region: opts.region,
    isolationMode: opts.isolationMode ?? "warm_pool",
    endpoints: opts.endpoints,
    config: opts.config,
    createdAt: now(),
    updatedAt: now(),
  };
  db.hostedEnvs.set(env.id, env);
  persist();
  return env;
}

export function updateHostedEnvStatus(
  id: string,
  status: HostedEnvStatus,
  patch?: Partial<
    Pick<HostedEnvironment, "endpoints" | "lastError" | "config">
  >,
): HostedEnvironment {
  const env = db.hostedEnvs.get(id);
  if (!env) throw new Error("hosted environment not found");
  env.status = status;
  env.updatedAt = now();
  if (patch?.endpoints) env.endpoints = { ...env.endpoints, ...patch.endpoints };
  if (patch?.config) env.config = { ...env.config, ...patch.config };
  if (patch?.lastError !== undefined) env.lastError = patch.lastError;
  if (status === "ready") env.lastError = undefined;
  db.hostedEnvs.set(id, env);
  persist();
  return env;
}

/**
 * Local provision stub: pending → provisioning → ready with demo endpoints.
 * Real managed providers would replace this with async jobs.
 */
export function provisionHostedEnv(id: string): HostedEnvironment {
  const env = db.hostedEnvs.get(id);
  if (!env) throw new Error("hosted environment not found");
  env.status = "provisioning";
  env.updatedAt = now();
  db.hostedEnvs.set(id, env);
  persist();

  const template = loadHostedTemplate();
  const base =
    process.env.ALIBI_HOSTED_BASE_URL ||
    process.env.ALIBI_CONTROL_PLANE_URL ||
    "http://127.0.0.1:4100";
  const appPort = template?.services?.app?.port ?? 4200;
  return updateHostedEnvStatus(id, "ready", {
    endpoints: {
      controlPlane: base.replace(/\/$/, ""),
      app: process.env.ALIBI_HOSTED_APP_URL || `http://127.0.0.1:${appPort}`,
      postgres:
        process.env.DATABASE_URL ||
        "postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox",
      redis: process.env.REDIS_URL || "redis://127.0.0.1:6379/1",
      kafka: process.env.KAFKA_BOOTSTRAP || "localhost:9092",
      s3: process.env.S3_ENDPOINT || "http://127.0.0.1:9000",
      ...env.endpoints,
    },
    config: {
      ...(env.config || {}),
      template: template?.name ?? "local-compose",
      provisionedAt: now(),
    },
  });
}

export function stopHostedEnv(id: string): HostedEnvironment {
  return updateHostedEnvStatus(id, "stopped");
}

export function loadHostedTemplate(
  filePath?: string,
): HostedEnvTemplate | null {
  const candidates = [
    filePath,
    process.env.ALIBI_HOSTED_TEMPLATE,
    path.join(process.cwd(), "docker/hosted.example.json"),
    path.join(process.cwd(), "../docker/hosted.example.json"),
    path.join(process.cwd(), "../../docker/hosted.example.json"),
  ].filter(Boolean) as string[];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return JSON.parse(
          fs.readFileSync(candidate, "utf8"),
        ) as HostedEnvTemplate;
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

export function seedDemoHostedEnv(projectId = "demo-coffee"): HostedEnvironment {
  const existing = listHostedEnvs(projectId).find((e) => e.name === "local-demo");
  if (existing) return existing;
  const env = createHostedEnv({
    projectId,
    name: "local-demo",
    provider: "compose",
    region: "local",
    isolationMode: "warm_pool",
    config: { template: "docker/hosted.example.json" },
  });
  return provisionHostedEnv(env.id);
}
