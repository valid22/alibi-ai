#!/usr/bin/env node
/**
 * Generate docs-site/openapi/control-plane.yaml from the control-plane route inventory.
 * Source of truth for paths: apps/control-plane/src/api/routes.ts (do not invent endpoints).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.join(__dirname, "..", "openapi", "control-plane.yaml");

const error = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "string" } },
};

const iso = { type: "string", format: "date-time" };
const id = { type: "string" };

const IsolationMode = {
  type: "string",
  enum: [
    "schema_prefix",
    "dedicated_db",
    "warm_pool",
    "docker_session",
    "k8s_job",
    "branch_db",
  ],
  description:
    "1 schema_prefix · 2 dedicated_db · 3 warm_pool (default) · 4 docker_session · 5 k8s_job · 6 branch_db",
};

const Actor = {
  type: "object",
  properties: {
    id,
    workspaceId: id,
    displayName: { type: "string" },
    roles: {
      type: "array",
      items: {
        type: "string",
        enum: ["admin", "recorder", "approver", "viewer"],
      },
    },
    projectIds: { type: "array", items: id },
  },
};

const Project = {
  type: "object",
  properties: {
    id,
    workspaceId: id,
    name: { type: "string" },
    activeBaselineId: id,
    createdAt: iso,
    updatedAt: iso,
  },
};

const Baseline = {
  type: "object",
  properties: {
    id,
    projectId: id,
    version: { type: "integer" },
    label: { type: "string" },
    schemaFingerprint: { type: "string" },
    storageRefs: {
      type: "object",
      properties: {
        sql: { type: "string" },
        redis: { type: "string" },
        object: { type: "string" },
      },
    },
    checksums: { type: "object", additionalProperties: true },
    env: { type: "string" },
    rebasedFromId: id,
    createdAt: iso,
  },
};

const Suite = {
  type: "object",
  properties: {
    id,
    projectId: id,
    name: { type: "string" },
    description: { type: "string" },
    createdAt: iso,
  },
};

const Step = {
  type: "object",
  properties: {
    id,
    order: { type: "integer" },
    source: { type: "string", enum: ["api", "browser"] },
    request: {
      type: "object",
      properties: {
        method: { type: "string" },
        path: { type: "string" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        body: {},
      },
    },
    response: {
      type: "object",
      properties: {
        status: { type: "integer" },
        body: {},
      },
    },
    mutations: { type: "array", items: { type: "object", additionalProperties: true } },
    reads: { type: "array", items: { type: "object", additionalProperties: true } },
    assertions: { type: "array", items: { type: "object", additionalProperties: true } },
    ignoreRules: { type: "array", items: { type: "object", additionalProperties: true } },
    browser: { type: "object", additionalProperties: true },
  },
};

const Case = {
  type: "object",
  properties: {
    id,
    suiteId: id,
    projectId: id,
    name: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    owner: { type: "string" },
    caseVersion: { type: "integer" },
    baselineVersion: { type: "integer" },
    schemaFingerprint: { type: "string" },
    steps: { type: "array", items: Step },
    createdAt: iso,
    updatedAt: iso,
  },
};

const Run = {
  type: "object",
  properties: {
    id,
    projectId: id,
    caseId: id,
    suiteId: id,
    mode: { type: "string", enum: ["record", "verify"] },
    status: {
      type: "string",
      enum: ["pending", "running", "passed", "failed", "error"],
    },
    baselineVersion: { type: "integer" },
    stepResults: { type: "array", items: { type: "object", additionalProperties: true } },
    startedAt: iso,
    finishedAt: iso,
  },
};

const Sandbox = {
  type: "object",
  properties: {
    id,
    projectId: id,
    mode: {
      type: "string",
      enum: [
        "schema_prefix",
        "dedicated_db",
        "docker_session",
        "k8s_job",
        "branch_db",
      ],
    },
    dataPlane: { type: "string" },
    status: {
      type: "string",
      enum: ["warming", "ready", "checked_out", "releasing", "error"],
    },
    label: { type: "string" },
    sessionId: id,
    recorder: { type: "string" },
    sql: { type: "object", additionalProperties: true },
    redis: { type: "object", additionalProperties: true },
    docker: { type: "object", additionalProperties: true },
    k8s: { type: "object", additionalProperties: true },
    branch: { type: "object", additionalProperties: true },
    createdAt: iso,
    checkedOutAt: iso,
  },
};

const Session = {
  type: "object",
  properties: {
    id,
    projectId: id,
    suiteId: id,
    status: { type: "string", enum: ["idle", "recording", "stopped"] },
    steps: { type: "array", items: Step },
    isolationMode: IsolationMode,
    sandboxId: id,
    recorder: { type: "string" },
    startedAt: iso,
    stoppedAt: iso,
    sandbox: Sandbox,
  },
};

const Policy = {
  type: "object",
  properties: {
    projectId: id,
    retentionDays: { type: "integer" },
    piiScrub: { type: "boolean" },
    piiPaths: { type: "array", items: { type: "string" } },
    approveRoles: {
      type: "array",
      items: {
        type: "string",
        enum: ["admin", "recorder", "approver", "viewer"],
      },
    },
    envPromotion: { type: "array", items: { type: "string" } },
    currentEnv: { type: "string" },
    updatedAt: iso,
  },
};

const CiJob = {
  type: "object",
  properties: {
    id,
    projectId: id,
    mode: { type: "string", enum: ["immediate", "queued"] },
    status: {
      type: "string",
      enum: ["queued", "running", "passed", "failed", "cancelled", "error"],
    },
    trigger: { type: "object", additionalProperties: true },
    caseIds: { type: "array", items: id },
    runIds: { type: "array", items: id },
    artifacts: { type: "object", additionalProperties: true },
    queuedAt: iso,
    startedAt: iso,
    finishedAt: iso,
    batchId: id,
  },
};

const HostedEnv = {
  type: "object",
  properties: {
    id,
    projectId: id,
    name: { type: "string" },
    status: {
      type: "string",
      enum: ["pending", "provisioning", "ready", "error", "stopped"],
    },
    provider: { type: "string", enum: ["compose", "managed", "byo"] },
    region: { type: "string" },
    isolationMode: IsolationMode,
    endpoints: { type: "object", additionalProperties: { type: "string" } },
    config: { type: "object", additionalProperties: true },
    lastError: { type: "string" },
    createdAt: iso,
    updatedAt: iso,
  },
};

const AuditEvent = {
  type: "object",
  properties: {
    id,
    workspaceId: id,
    projectId: id,
    actorId: id,
    actorName: { type: "string" },
    action: { type: "string" },
    targetType: { type: "string" },
    targetId: { type: "string" },
    detail: { type: "object", additionalProperties: true },
    createdAt: iso,
  },
};

function op(tag, summary, opts = {}) {
  const o = {
    tags: [tag],
    summary,
    operationId: opts.operationId,
    description: opts.description,
    parameters: opts.parameters || [],
    responses: opts.responses || {
      "200": {
        description: "OK",
        content: { "application/json": { schema: opts.schema || { type: "object" } } },
      },
    },
  };
  if (opts.requestBody) o.requestBody = opts.requestBody;
  if (opts.security) o.security = opts.security;
  if (opts.xCodeSamples) o["x-codeSamples"] = opts.xCodeSamples;
  // Drop undefined
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function jsonBody(schema, required = true) {
  return {
    required,
    content: { "application/json": { schema } },
  };
}

function projectIdParam() {
  return {
    name: "id",
    in: "path",
    required: true,
    schema: { type: "string", example: "demo-coffee" },
    description: "Project id",
  };
}

function idParam(name = "id", desc = "Resource id") {
  return {
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
    description: desc,
  };
}

const paths = {
  "/health": {
    get: op("System", "Health check", {
      operationId: "getHealth",
      description: "Liveness probe for the control plane process.",
      responses: {
        "200": {
          description: "Service is up",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  ok: { type: "boolean" },
                  service: { type: "string" },
                },
              },
              example: { ok: true, service: "alibi-control-plane" },
            },
          },
        },
      },
      xCodeSamples: [
        {
          lang: "curl",
          source: "curl -s http://127.0.0.1:4100/api/health",
        },
      ],
    }),
  },
  "/config": {
    get: op("System", "UI/demo bootstrap config", {
      operationId: "getConfig",
      description:
        "Returns the demo project id, verify-live target URL, and seeded demo actors (Junnu, Laddu, Viewer).",
      schema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          demoTargetUrl: { type: "string" },
          demoActors: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                apiKey: { type: "string" },
              },
            },
          },
        },
      },
    }),
  },
  "/whoami": {
    get: op("Auth", "Current actor", {
      operationId: "getWhoami",
      description:
        "Resolves the caller from `x-alibi-api-key`, `Authorization: Bearer`, or `x-alibi-actor`.",
      security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
      responses: {
        "200": {
          description: "Authenticated actor",
          content: { "application/json": { schema: Actor } },
        },
        "401": {
          description: "Unauthorized",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/actors": {
    get: op("Auth", "List actors", {
      operationId: "listActors",
      description: "Returns all workspace actors (demo seeds Junnu, Laddu, Viewer).",
      schema: { type: "array", items: Actor },
    }),
  },
  "/actors/{id}/keys": {
    post: op("Auth", "Mint API key", {
      operationId: "mintApiKey",
      description: "Creates a new API key for an actor. Response includes the one-time `secret`.",
      parameters: [idParam("id", "Actor id")],
      requestBody: jsonBody({
        type: "object",
        properties: { label: { type: "string" } },
      }, false),
      responses: {
        "201": {
          description: "Created key",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  id,
                  prefix: { type: "string" },
                  label: { type: "string" },
                  secret: { type: "string" },
                  createdAt: iso,
                },
              },
            },
          },
        },
        "404": {
          description: "Actor not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/audit": {
    get: op("Auth", "List audit events", {
      operationId: "listAudit",
      parameters: [
        {
          name: "projectId",
          in: "query",
          schema: { type: "string" },
        },
        {
          name: "action",
          in: "query",
          schema: { type: "string" },
        },
        {
          name: "limit",
          in: "query",
          schema: { type: "integer" },
        },
      ],
      schema: { type: "array", items: AuditEvent },
    }),
  },
  "/projects": {
    get: op("Projects", "List projects", {
      operationId: "listProjects",
      schema: { type: "array", items: Project },
    }),
  },
  "/projects/{id}": {
    get: op("Projects", "Get project", {
      operationId: "getProject",
      parameters: [projectIdParam()],
      responses: {
        "200": {
          description: "Project",
          content: { "application/json": { schema: Project } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/suites": {
    get: op("Projects", "List suites", {
      operationId: "listSuites",
      parameters: [projectIdParam()],
      schema: { type: "array", items: Suite },
    }),
  },
  "/projects/{id}/baselines": {
    get: op("Baselines", "List baselines", {
      operationId: "listBaselines",
      description: "Baselines newest-first by version.",
      parameters: [projectIdParam()],
      schema: { type: "array", items: Baseline },
    }),
    post: op("Baselines", "Capture baseline", {
      operationId: "captureBaseline",
      description:
        "Captures a new versioned baseline (optional inline `snapshot` and `storageRefs`).",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            label: { type: "string" },
            schemaFingerprint: { type: "string" },
            storageRefs: { type: "object", additionalProperties: true },
            snapshot: { type: "object", additionalProperties: true },
          },
        },
        false,
      ),
      responses: {
        "201": {
          description: "Created",
          content: { "application/json": { schema: Baseline } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
      xCodeSamples: [
        {
          lang: "curl",
          source:
            'curl -s -X POST http://127.0.0.1:4100/api/projects/demo-coffee/baselines \\\n  -H \'content-type: application/json\' -H \'x-alibi-api-key: junnu-key-demo\' \\\n  -d \'{"label":"seed"}\'',
        },
      ],
    }),
  },
  "/baselines/{id}/activate": {
    post: op("Baselines", "Activate baseline", {
      operationId: "activateBaseline",
      parameters: [idParam("id", "Baseline id")],
      responses: {
        "200": {
          description: "Activated baseline",
          content: { "application/json": { schema: Baseline } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/baselines/{id}/checksum": {
    get: op("Baselines", "Verify baseline checksum", {
      operationId: "verifyBaselineChecksum",
      parameters: [idParam("id", "Baseline id")],
      schema: { type: "object", additionalProperties: true },
    }),
  },
  "/projects/{id}/baselines/rebase": {
    post: op("Baselines", "Rebase baseline", {
      operationId: "rebaseBaseline",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            fromBaselineId: { type: "string" },
            snapshot: { type: "object", additionalProperties: true },
            label: { type: "string" },
            strategy: { type: "string", enum: ["copy", "rebase", "custom"] },
            note: { type: "string" },
          },
        },
        false,
      ),
      responses: {
        "201": {
          description: "Rebased",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/baselines/migrate-hooks": {
    get: op("Baselines", "List migrate hooks", {
      operationId: "listMigrateHooks",
      parameters: [projectIdParam()],
      schema: { type: "array", items: { type: "object", additionalProperties: true } },
    }),
  },
  "/projects/{id}/baselines/promote": {
    post: op("Baselines", "Promote baseline env", {
      operationId: "promoteBaselineEnv",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: { toEnv: { type: "string" } },
        },
        false,
      ),
      responses: {
        "200": {
          description: "Promotion result",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/policy": {
    get: op("Policy", "Get project policy", {
      operationId: "getPolicy",
      parameters: [projectIdParam()],
      responses: {
        "200": {
          description: "Policy",
          content: { "application/json": { schema: Policy } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
    put: op("Policy", "Update project policy", {
      operationId: "updatePolicy",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            retentionDays: { type: "integer" },
            piiScrub: { type: "boolean" },
            piiPaths: { type: "array", items: { type: "string" } },
            approveRoles: { type: "array", items: { type: "string" } },
            envPromotion: { type: "array", items: { type: "string" } },
            currentEnv: { type: "string" },
          },
        },
        false,
      ),
      responses: {
        "200": {
          description: "Updated policy",
          content: { "application/json": { schema: Policy } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/policy/retention": {
    post: op("Policy", "Apply retention", {
      operationId: "applyRetention",
      parameters: [projectIdParam()],
      responses: {
        "200": {
          description: "Retention result",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/cases": {
    get: op("Cases", "List cases", {
      operationId: "listCases",
      parameters: [projectIdParam()],
      schema: { type: "array", items: Case },
    }),
  },
  "/cases/{id}": {
    get: op("Cases", "Get case", {
      operationId: "getCase",
      parameters: [idParam("id", "Case id")],
      responses: {
        "200": {
          description: "Case",
          content: { "application/json": { schema: Case } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/cases/{id}/approve": {
    post: op("Cases", "Approve case from run", {
      operationId: "approveCase",
      description:
        "Updates the golden case from a verify run. Requires an actor with an approve role per project policy.",
      parameters: [idParam("id", "Case id")],
      requestBody: jsonBody({
        type: "object",
        required: ["runId"],
        properties: { runId: { type: "string" } },
      }),
      responses: {
        "200": {
          description: "Updated case",
          content: { "application/json": { schema: Case } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "403": {
          description: "Approve permission required",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Case not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/cases/{id}/re-record": {
    post: op("Cases", "Start re-record session", {
      operationId: "reRecordCase",
      description: "Starts a new Record session for an existing case (default isolation `warm_pool`).",
      parameters: [idParam("id", "Case id")],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            isolationMode: IsolationMode,
            recorder: { type: "string" },
          },
        },
        false,
      ),
      responses: {
        "201": {
          description: "New session",
          content: { "application/json": { schema: Session } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/sandboxes": {
    get: op("Sandboxes", "List sandboxes + pool config", {
      operationId: "listSandboxes",
      parameters: [projectIdParam()],
      responses: {
        "200": {
          description: "Pool config and sandboxes",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  config: { type: "object", additionalProperties: true },
                  sandboxes: { type: "array", items: Sandbox },
                },
              },
            },
          },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
    post: op("Sandboxes", "Create sandbox", {
      operationId: "createSandbox",
      description:
        "`mode` must be `schema_prefix` | `dedicated_db` | `docker_session` | `k8s_job` | `branch_db` (not `warm_pool` — that is a checkout strategy).",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            mode: {
              type: "string",
              enum: [
                "schema_prefix",
                "dedicated_db",
                "docker_session",
                "k8s_job",
                "branch_db",
              ],
            },
            label: { type: "string" },
            provision: { type: "boolean", default: true },
          },
        },
        false,
      ),
      responses: {
        "201": {
          description: "Created",
          content: { "application/json": { schema: Sandbox } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/sandboxes/{id}": {
    get: op("Sandboxes", "Get sandbox", {
      operationId: "getSandbox",
      parameters: [idParam("id", "Sandbox id")],
      responses: {
        "200": {
          description: "Sandbox",
          content: { "application/json": { schema: Sandbox } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/sandboxes/pool": {
    post: op("Sandboxes", "Configure pool + warm", {
      operationId: "configurePool",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            poolSize: { type: "integer" },
            poolDataPlane: {
              type: "string",
              enum: ["schema_prefix", "dedicated_db"],
            },
            defaultMode: IsolationMode,
            orphanTtlMs: { type: "integer" },
            poolWaitMs: { type: "integer" },
          },
        },
        false,
      ),
      responses: {
        "200": {
          description: "Config + warm result",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/sandboxes/warm": {
    post: op("Sandboxes", "Warm pool", {
      operationId: "warmPool",
      parameters: [projectIdParam()],
      responses: {
        "200": {
          description: "Warm result",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/sandboxes/reap": {
    post: op("Sandboxes", "Reap project orphans", {
      operationId: "reapProjectOrphans",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: { orphanTtlMs: { type: "integer" } },
        },
        false,
      ),
      responses: {
        "200": {
          description: "Reaper result",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/sandboxes/reap": {
    post: op("Sandboxes", "Global orphan reaper", {
      operationId: "reapAllOrphans",
      requestBody: jsonBody(
        {
          type: "object",
          properties: { orphanTtlMs: { type: "integer" } },
        },
        false,
      ),
      schema: { type: "object", additionalProperties: true },
    }),
  },
  "/sandboxes/{id}/release": {
    post: op("Sandboxes", "Release sandbox", {
      operationId: "releaseSandbox",
      parameters: [idParam("id", "Sandbox id")],
      responses: {
        "200": {
          description: "Released sandbox",
          content: { "application/json": { schema: Sandbox } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/sessions": {
    get: op("Sessions", "List sessions", {
      operationId: "listSessions",
      description:
        "Live Record sessions are filtered to the calling recorder. Saved/stopped sessions are visible per auth rules.",
      parameters: [projectIdParam()],
      schema: { type: "array", items: Session },
    }),
    post: op("Sessions", "Start Record session", {
      operationId: "startSession",
      description:
        "Start → checkout sandbox (default `warm_pool`) → steps → Stop. Concurrent recorders (Junnu/Laddu) each receive a distinct `sandboxId`.",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            suiteId: { type: "string" },
            isolationMode: IsolationMode,
            recorder: { type: "string", example: "junnu" },
            poolWaitMs: { type: "integer" },
          },
        },
        false,
      ),
      responses: {
        "201": {
          description: "Session + sandbox",
          content: { "application/json": { schema: Session } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
      xCodeSamples: [
        {
          lang: "curl",
          source:
            'curl -s -X POST http://127.0.0.1:4100/api/projects/demo-coffee/sessions \\\n  -H \'content-type: application/json\' -H \'x-alibi-api-key: junnu-key-demo\' \\\n  -d \'{"recorder":"junnu","isolationMode":"warm_pool"}\'',
        },
        {
          lang: "python",
          source:
            'import httpx\nr = httpx.post(\n  "http://127.0.0.1:4100/api/projects/demo-coffee/sessions",\n  headers={"x-alibi-api-key": "junnu-key-demo"},\n  json={"recorder": "junnu", "isolationMode": "warm_pool"},\n)\nprint(r.json())',
        },
      ],
    }),
  },
  "/sessions/{id}": {
    get: op("Sessions", "Get session", {
      operationId: "getSession",
      description:
        "Live Record sessions are private to the recorder (403 for others while `status=recording`).",
      parameters: [idParam("id", "Session id")],
      responses: {
        "200": {
          description: "Session + optional sandbox",
          content: { "application/json": { schema: Session } },
        },
        "403": {
          description: "Private to recorder",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/sessions/{id}/steps": {
    post: op("Sessions", "Append API step", {
      operationId: "appendStep",
      description: "SDK uploads an observed inbound API step with mutations/reads.",
      parameters: [idParam("id", "Session id")],
      requestBody: jsonBody({
        type: "object",
        properties: {
          source: { type: "string" },
          browser: { type: "object", additionalProperties: true },
          request: { type: "object", additionalProperties: true },
          response: { type: "object", additionalProperties: true },
          mutations: { type: "array", items: { type: "object", additionalProperties: true } },
          reads: { type: "array", items: { type: "object", additionalProperties: true } },
          assertions: { type: "array", items: { type: "object", additionalProperties: true } },
          ignoreRules: { type: "array", items: { type: "object", additionalProperties: true } },
        },
      }),
      responses: {
        "201": {
          description: "Created step",
          content: { "application/json": { schema: Step } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/sessions/{id}/browser-steps": {
    post: op("Sessions", "Append browser step", {
      operationId: "appendBrowserStep",
      description: "Capture a browser UI action into the live Record session (recorder only).",
      parameters: [idParam("id", "Session id")],
      requestBody: jsonBody({
        type: "object",
        required: ["type"],
        properties: {
          type: {
            type: "string",
            enum: [
              "navigate",
              "click",
              "fill",
              "select",
              "submit",
              "wait",
              "assert_text",
              "keydown",
            ],
          },
          url: { type: "string" },
          selector: { type: "string" },
          value: { type: "string" },
          label: { type: "string" },
          timestamp: { type: "string", format: "date-time" },
        },
      }),
      responses: {
        "201": {
          description: "Created step",
          content: { "application/json": { schema: Step } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "403": {
          description: "Only the recorder can append",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Session not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/sessions/{id}/stop": {
    post: op("Sessions", "Stop session", {
      operationId: "stopSession",
      description: "Stops recording and releases the checked-out sandbox when present.",
      parameters: [idParam("id", "Session id")],
      responses: {
        "200": {
          description: "Stopped session",
          content: { "application/json": { schema: Session } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/sessions/{id}/save-case": {
    post: op("Sessions", "Save session as case", {
      operationId: "saveCase",
      description:
        "Persists the session as a project-shared case. Optionally scrubs PII per policy. Only the recorder may save a live session.",
      parameters: [idParam("id", "Session id")],
      requestBody: jsonBody({
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", example: "junnu-latte-checkout" },
          suiteId: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
        },
      }),
      responses: {
        "201": {
          description: "Created case",
          content: { "application/json": { schema: Case } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "403": {
          description: "Only the recorder can save",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/runs": {
    post: op("Runs", "Start run", {
      operationId: "startRun",
      parameters: [projectIdParam()],
      requestBody: jsonBody({
        type: "object",
        required: ["caseId"],
        properties: {
          caseId: { type: "string" },
          baselineVersion: { type: "integer" },
          mode: { type: "string", enum: ["record", "verify"], default: "verify" },
        },
      }),
      responses: {
        "201": {
          description: "Created run",
          content: { "application/json": { schema: Run } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/runs": {
    get: op("Runs", "List runs", {
      operationId: "listRuns",
      parameters: [
        { name: "projectId", in: "query", schema: { type: "string" } },
        { name: "caseId", in: "query", schema: { type: "string" } },
      ],
      schema: { type: "array", items: Run },
    }),
  },
  "/runs/{id}": {
    get: op("Runs", "Get run", {
      operationId: "getRun",
      parameters: [idParam("id", "Run id")],
      responses: {
        "200": {
          description: "Run",
          content: { "application/json": { schema: Run } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/runs/{id}/steps": {
    post: op("Runs", "Append run step result", {
      operationId: "appendRunStep",
      parameters: [idParam("id", "Run id")],
      requestBody: jsonBody({
        type: "object",
        properties: {
          stepId: { type: "string" },
          order: { type: "integer" },
          passed: { type: "boolean" },
          diffs: { type: "array", items: { type: "object", additionalProperties: true } },
          actual: {},
        },
      }),
      responses: {
        "201": {
          description: "Updated run",
          content: { "application/json": { schema: Run } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/runs/{id}/finish": {
    post: op("Runs", "Finish run", {
      operationId: "finishRun",
      parameters: [idParam("id", "Run id")],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["pending", "running", "passed", "failed", "error"],
            },
          },
        },
        false,
      ),
      responses: {
        "200": {
          description: "Finished run",
          content: { "application/json": { schema: Run } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/verify-live": {
    post: op("Verify", "Verify-live orchestration", {
      operationId: "verifyLive",
      description:
        "Orchestrates verify-live against a target app URL. Checks out a sandbox (default `warm_pool`), replays case steps with `x-alibi-mode: verify` and sandbox headers, then finishes the run. The SDK restores baseline and diffs mutations on the target.",
      parameters: [projectIdParam()],
      requestBody: jsonBody({
        type: "object",
        required: ["caseId", "targetBaseUrl"],
        properties: {
          caseId: { type: "string" },
          targetBaseUrl: {
            type: "string",
            example: "http://127.0.0.1:4200",
          },
          baselineVersion: { type: "integer" },
          isolationMode: IsolationMode,
          sandboxHeader: {
            type: "string",
            default: "x-alibi-sandbox",
          },
        },
      }),
      responses: {
        "201": {
          description: "Run + replay + sandbox",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  run: Run,
                  replay: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        stepOrder: { type: "integer" },
                        path: { type: "string" },
                        status: { type: "integer" },
                        error: { type: "string" },
                        sandboxId: { type: "string" },
                      },
                    },
                  },
                  sandbox: Sandbox,
                },
              },
            },
          },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Project or case not found",
          content: { "application/json": { schema: error } },
        },
      },
      xCodeSamples: [
        {
          lang: "curl",
          source:
            'curl -s -X POST http://127.0.0.1:4100/api/projects/demo-coffee/verify-live \\\n  -H \'content-type: application/json\' -H \'x-alibi-api-key: laddu-key-demo\' \\\n  -d \'{"caseId":"CASE_ID","targetBaseUrl":"http://127.0.0.1:4200"}\'',
        },
      ],
    }),
  },
  "/projects/{id}/ci/verify": {
    post: op("CI", "Enqueue CI verify job", {
      operationId: "enqueueCiVerify",
      description:
        "`mode` defaults to `immediate` (run now). Use `queued` to batch later via `/ci/batch`.",
      parameters: [projectIdParam()],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["immediate", "queued"] },
            caseIds: { type: "array", items: { type: "string" } },
            trigger: { type: "object", additionalProperties: true },
            runIds: {
              type: "array",
              items: { type: "string" },
              description: "Optional existing run ids for immediate finalize",
            },
          },
        },
        false,
      ),
      responses: {
        "201": {
          description: "Job (finished when immediate)",
          content: { "application/json": { schema: CiJob } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/projects/{id}/ci/jobs": {
    get: op("CI", "List CI jobs", {
      operationId: "listCiJobs",
      parameters: [
        projectIdParam(),
        {
          name: "status",
          in: "query",
          schema: {
            type: "string",
            enum: ["queued", "running", "passed", "failed", "cancelled", "error"],
          },
        },
      ],
      schema: { type: "array", items: CiJob },
    }),
  },
  "/ci/jobs/{id}": {
    get: op("CI", "Get CI job", {
      operationId: "getCiJob",
      parameters: [idParam("id", "CI job id")],
      responses: {
        "200": {
          description: "Job",
          content: { "application/json": { schema: CiJob } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/ci/jobs/{id}/finalize": {
    post: op("CI", "Finalize CI job", {
      operationId: "finalizeCiJob",
      parameters: [idParam("id", "CI job id")],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["queued", "running", "passed", "failed", "cancelled", "error"],
            },
          },
        },
        false,
      ),
      responses: {
        "200": {
          description: "Finalized job",
          content: { "application/json": { schema: CiJob } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/ci/batch": {
    post: op("CI", "Run queued batch", {
      operationId: "runQueuedBatch",
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            projectId: { type: "string" },
            batchId: { type: "string" },
          },
        },
        false,
      ),
      responses: {
        "201": {
          description: "Batch result",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
      },
    }),
  },
  "/ci/jobs/{id}/junit": {
    get: op("CI", "CI job JUnit XML", {
      operationId: "getCiJunit",
      parameters: [idParam("id", "CI job id")],
      responses: {
        "200": {
          description: "JUnit XML",
          content: { "application/xml": { schema: { type: "string" } } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/ci/jobs/{id}/sarif": {
    get: op("CI", "CI job SARIF", {
      operationId: "getCiSarif",
      parameters: [idParam("id", "CI job id")],
      responses: {
        "200": {
          description: "SARIF JSON",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/hosted/template": {
    get: op("Hosted", "Get hosted env template", {
      operationId: "getHostedTemplate",
      schema: { type: "object", additionalProperties: true },
    }),
  },
  "/projects/{id}/hosted-envs": {
    get: op("Hosted", "List hosted environments", {
      operationId: "listHostedEnvs",
      parameters: [projectIdParam()],
      responses: {
        "200": {
          description: "Environments",
          content: { "application/json": { schema: { type: "array", items: HostedEnv } } },
        },
        "404": {
          description: "Project not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
    post: op("Hosted", "Create hosted environment", {
      operationId: "createHostedEnv",
      parameters: [projectIdParam()],
      requestBody: jsonBody({
        type: "object",
        properties: {
          name: { type: "string" },
          provider: { type: "string", enum: ["compose", "managed", "byo"] },
          region: { type: "string" },
          isolationMode: IsolationMode,
          config: { type: "object", additionalProperties: true },
          endpoints: { type: "object", additionalProperties: { type: "string" } },
        },
      }),
      responses: {
        "201": {
          description: "Created",
          content: { "application/json": { schema: HostedEnv } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/hosted-envs/{id}": {
    get: op("Hosted", "Get hosted environment", {
      operationId: "getHostedEnv",
      parameters: [idParam("id", "Hosted env id")],
      responses: {
        "200": {
          description: "Environment",
          content: { "application/json": { schema: HostedEnv } },
        },
        "404": {
          description: "Not found",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/hosted-envs/{id}/provision": {
    post: op("Hosted", "Provision hosted environment", {
      operationId: "provisionHostedEnv",
      parameters: [idParam("id", "Hosted env id")],
      responses: {
        "200": {
          description: "Provisioned",
          content: { "application/json": { schema: HostedEnv } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
  "/hosted-envs/{id}/stop": {
    post: op("Hosted", "Stop hosted environment", {
      operationId: "stopHostedEnv",
      parameters: [idParam("id", "Hosted env id")],
      responses: {
        "200": {
          description: "Stopped",
          content: { "application/json": { schema: HostedEnv } },
        },
        "400": {
          description: "Bad request",
          content: { "application/json": { schema: error } },
        },
      },
    }),
  },
};

const spec = {
  openapi: "3.1.0",
  info: {
    title: "Alibi Control Plane API",
    version: "0.1.0",
    description:
      "HTTP API mounted at `/api` on the Alibi control plane (default `http://127.0.0.1:4100`). Derived from `apps/control-plane/src/api/routes.ts`. Auth via `x-alibi-api-key` or Bearer token. Demo keys: `junnu-key-demo`, `laddu-key-demo`, `viewer-key-demo`.",
    license: { name: "MIT" },
  },
  servers: [
    {
      url: "http://127.0.0.1:4100/api",
      description: "Local control plane",
    },
  ],
  tags: [
    { name: "System", "x-group": "System" },
    { name: "Auth", "x-group": "Auth" },
    { name: "Projects", "x-group": "Projects" },
    { name: "Baselines", "x-group": "Baselines" },
    { name: "Policy", "x-group": "Policy" },
    { name: "Cases", "x-group": "Cases" },
    { name: "Sandboxes", "x-group": "Sandboxes" },
    { name: "Sessions", "x-group": "Sessions" },
    { name: "Runs", "x-group": "Runs" },
    { name: "Verify", "x-group": "Verify" },
    { name: "CI", "x-group": "CI" },
    { name: "Hosted", "x-group": "Hosted environments" },
  ],
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: "apiKey",
        in: "header",
        name: "x-alibi-api-key",
        description: "Demo: junnu-key-demo | laddu-key-demo | viewer-key-demo",
      },
      BearerAuth: {
        type: "http",
        scheme: "bearer",
      },
    },
    schemas: {
      Error: error,
      Actor,
      Project,
      Baseline,
      Suite,
      Step,
      Case,
      Run,
      Sandbox,
      Session,
      Policy,
      CiJob,
      HostedEnvironment: HostedEnv,
      AuditEvent,
      IsolationMode,
    },
  },
  security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
  paths,
};

function toYaml(value, indent = 0) {
  const pad = "  ".repeat(indent);
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (
      value.includes("\n") ||
      value.includes(":") ||
      value.includes("#") ||
      value.includes("'") ||
      value.includes('"') ||
      value.includes("{") ||
      value.includes("}") ||
      value.startsWith(" ") ||
      value.endsWith(" ") ||
      value === "" ||
      /[[\],&*?|<>=!%@`]/.test(value)
    ) {
      const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      if (value.includes("\n")) {
        const lines = value.split("\n");
        return `|\n${lines.map((l) => pad + "  " + l).join("\n")}`;
      }
      return `"${escaped}"`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return (
      "\n" +
      value
        .map((item) => {
          if (item !== null && typeof item === "object") {
            const nested = toYaml(item, indent + 1).replace(/^\n/, "");
            const lines = nested.split("\n");
            const first = lines[0];
            const rest = lines.slice(1).map((l) => (l ? pad + "  " + l.replace(/^\s\s/, "") : l));
            // Better: dump object under list item
            const objLines = dumpObjectLines(item, indent + 1);
            return `${pad}- ${objLines[0].trimStart()}\n${objLines
              .slice(1)
              .map((l) => pad + "  " + l.slice((indent + 1) * 2))
              .join("\n")}`.replace(/\n$/, "");
          }
          return `${pad}- ${toYaml(item, indent + 1)}`;
        })
        .join("\n")
    );
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 0) return "{}";
    return (
      "\n" +
      keys
        .map((k) => {
          const v = value[k];
          const key = needsQuoteKey(k) ? JSON.stringify(k) : k;
          if (v !== null && typeof v === "object") {
            const nested = toYaml(v, indent + 1);
            if (nested.startsWith("\n")) {
              return `${pad}${key}:${nested}`;
            }
            return `${pad}${key}: ${nested}`;
          }
          return `${pad}${key}: ${toYaml(v, indent + 1)}`;
        })
        .join("\n")
    );
  }
  return String(value);
}

function needsQuoteKey(k) {
  return /[^A-Za-z0-9_\-./]/.test(k) || k.includes("/") || k.startsWith("/");
}

function dumpObjectLines(obj, indent) {
  const yaml = toYaml(obj, indent).replace(/^\n/, "");
  return yaml.split("\n");
}

// Use JSON first then a simple YAML dump via JSON for reliability — Mintlify accepts JSON too.
// Prefer YAML as requested; use a robust serializer for OpenAPI paths with `/`.

function yamlStringify(obj) {
  // Prefer js-yaml if available; otherwise emit JSON (also valid for Mintlify).
  return null;
}

async function loadYaml() {
  try {
    return await import("yaml");
  } catch {
    /* try createRequire from known CI prefix */
  }
  try {
    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);
    return require("yaml");
  } catch {
    return null;
  }
}

async function main() {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const jsonPath = path.join(__dirname, "..", "openapi", "control-plane.json");
  fs.writeFileSync(jsonPath, JSON.stringify(spec, null, 2) + "\n");

  const yamlMod = await loadYaml();
  if (yamlMod?.stringify) {
    const yamlText = yamlMod.stringify(spec, {
      lineWidth: 100,
      defaultStringType: "QUOTE_DOUBLE",
    });
    fs.writeFileSync(outPath, yamlText);
    console.log(`Wrote ${outPath}`);
  } else {
    // Fallback YAML: dump as JSON block (valid for some tools) — prefer real YAML
    // Emit a minimal YAML wrapper pointing readers at the JSON sibling when yaml pkg missing.
    console.warn("yaml package not found; writing JSON-compatible OpenAPI only");
  }
  console.log(`Wrote ${jsonPath}`);
  console.log(`Paths: ${Object.keys(paths).length}`);
}

main();
