import { readFile } from "node:fs/promises";

const operations = {
  doctor: [
    "Check control plane compatibility, authentication and configured project.",
  ],
  list_projects: ["List available project IDs and names."],
  list_cases: ["List saved cases in the configured project."],
  get_case: [
    "Inspect recorded methods, paths, status codes and observed operations.",
    "caseId",
  ],
  list_baselines: [
    "List baseline versions and snapshot plugins without snapshot data.",
  ],
  get_coverage: [
    "Inventory recorded API routes and case counts. Does not infer untested endpoints.",
  ],
  start_recording: [
    "Allocate an isolated recording sandbox. Always stop the session afterwards.",
  ],
  stop_recording: ["Stop recording and release its sandbox.", "sessionId"],
  save_case: [
    "Save a stopped recording as a new shared case.",
    "sessionId",
    "name",
  ],
  verify: [
    "Replay a trusted API case against the configured disposable target. Restores sandbox data.",
    "caseId",
  ],
  get_run: ["Inspect verification status and per-step outcomes.", "runId"],
  get_diff: [
    "Show changed plugins and fields without raw row values.",
    "runId",
  ],
};
const writes = new Set([
  "start_recording",
  "stop_recording",
  "save_case",
  "verify",
]);
const isId = (value) =>
  typeof value === "string" &&
  /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(value);
function check(condition, message) {
  if (!condition) throw new Error(message);
}
function origin(input) {
  const u = new URL(input);
  check(
    ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) &&
      ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === "/",
    "Use a loopback HTTP(S) origin without credentials, path or query",
  );
  return u.origin;
}

export function tools(env = process.env) {
  return Object.entries(operations)
    .filter(([key]) => !writes.has(key) || env.ALIBI_ALLOW_WRITES === "1")
    .map(([key, [description, ...required]]) => ({
      name: "alibi_" + key,
      description,
      inputSchema: {
        type: "object",
        required,
        additionalProperties: false,
        properties: Object.fromEntries(
          required.map((k) => [
            k,
            { type: "string", minLength: 1, maxLength: 128 },
          ]),
        ),
      },
      annotations: {
        readOnlyHint: !writes.has(key),
        destructiveHint: key === "verify",
        openWorldHint: false,
      },
    }));
}

export async function discover() {
  const found = [];
  for (const file of [
    "package.json",
    "pyproject.toml",
    "requirements.txt",
    "docker-compose.yml",
    "compose.yaml",
  ]) {
    try {
      const content = await readFile(file, "utf8");
      found.push({
        file,
        hints: [
          ...new Set(
            content
              .toLowerCase()
              .match(
                /@alibi\/sdk-node|alibi[-_]sdk|fastapi|express|asyncpg|sqlalchemy|postgres|redis|\bpg\b/g,
              ),
          ),
        ],
      });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return { manifests: found };
}

function summary(c) {
  return {
    id: c.id,
    name: c.name,
    caseVersion: c.caseVersion,
    baselineVersion: c.baselineVersion,
    steps: c.steps.length,
  };
}
function describeStep(s) {
  const observation = ({ plugin, op, target }) => ({ plugin, op, target });
  return {
    id: s.id,
    order: s.order,
    method: s.request.method,
    path: s.request.path.split("?")[0],
    status: s.response?.status,
    mutations: s.mutations.map(observation),
    reads: s.reads.map(observation),
  };
}
function fields(a, b, path = "", depth = 0) {
  if (a === b) return [];
  if (depth >= 6 || !a || !b || typeof a !== "object" || typeof b !== "object")
    return [path || "$"];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .slice(0, 100)
    .flatMap((k) => fields(a[k], b[k], path + "/" + k, depth + 1))
    .slice(0, 50);
}
function report(run) {
  return {
    id: run.id,
    caseId: run.caseId,
    status: run.status,
    baselineVersion: run.baselineVersion,
    steps: run.stepResults.map((s) => ({
      stepId: s.stepId,
      passed: s.passed,
      diffs: s.diffs.map((d) => ({
        plugin: d.plugin,
        target: d.target,
        fields: fields(d.expected, d.actual),
      })),
    })),
  };
}
export function verdict(c, { run, replay }) {
  const result = report(run);
  const complete =
    run.caseId === c.id &&
    run.projectId === c.projectId &&
    run.baselineVersion === c.baselineVersion &&
    c.steps.length > 0 &&
    replay.length === c.steps.length &&
    result.steps.length === c.steps.length &&
    new Set(result.steps.map((s) => s.stepId)).size === c.steps.length &&
    c.steps.every(
      (s, i) =>
        result.steps[i].stepId === s.id &&
        replay[i].stepOrder === s.order &&
        !replay[i].error &&
        Number.isInteger(replay[i].status),
    );
  const passed =
    complete &&
    run.status === "passed" &&
    result.steps.every(
      (s, i) =>
        s.passed === true &&
        !s.diffs.length &&
        replay[i].status === c.steps[i].response?.status,
    );
  const drift =
    complete &&
    run.status === "failed" &&
    result.steps.some((s) => !s.passed && s.diffs.length);
  return {
    ...result,
    status: passed ? "passed" : drift ? "failed" : "incomplete",
    expectedSteps: c.steps.length,
    httpStatuses: replay.map((r) => r.status ?? null),
  };
}

export async function call(key, args = {}, env = process.env) {
  const tool = tools(env).find((t) => t.name === "alibi_" + key);
  check(
    tool,
    "Unknown or disabled operation. Writes require ALIBI_ALLOW_WRITES=1",
  );
  const required = tool.inputSchema.required;
  check(
    Object.keys(args).length === required.length &&
      required.every(
        (k) =>
          Object.hasOwn(args, k) &&
          (k === "name"
            ? typeof args.name === "string" &&
              args.name.trim() &&
              args.name.length <= 128
            : isId(args[k])),
      ),
    "Expected arguments: " + required.join(", "),
  );
  const base = origin(env.ALIBI_CONTROL_PLANE_URL || "http://127.0.0.1:4100");
  const project = env.ALIBI_PROJECT_ID;
  const request = async (path, body) => {
    const headers = { accept: "application/json" };
    if (env.ALIBI_API_KEY) headers["x-alibi-api-key"] = env.ALIBI_API_KEY;
    if (body) headers["content-type"] = "application/json";
    const r = await fetch(base + "/api/" + path, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(120000),
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    });
    check(
      r.ok,
      "Alibi HTTP " +
        r.status +
        " for " +
        path +
        (r.status === 409 ? " (check versions, snapshot and busy target)" : ""),
    );
    return r.json();
  };
  const health = await request("health");
  check(health.service === "alibi-control-plane", "Unexpected control plane");
  if (env.ALIBI_API_KEY) await request("whoami");
  if (key === "list_projects")
    return {
      projects: (await request("projects")).map(({ id, name }) => ({
        id,
        name,
      })),
    };
  check(isId(project), "Set ALIBI_PROJECT_ID to a project from list_projects");
  const root = "projects/" + project;
  const info = await request(root);
  const scoped = (value) => {
    check(value.projectId === project, "Resource outside configured project");
    return value;
  };
  if (key === "doctor")
    return {
      project,
      compatible: health.agentProtocol === 1,
      authenticated: !!env.ALIBI_API_KEY,
      writesEnabled: env.ALIBI_ALLOW_WRITES === "1",
      targetConfigured:
        !!env.ALIBI_TARGET_URL && !!origin(env.ALIBI_TARGET_URL),
      activeBaselineId: info.activeBaselineId ?? null,
    };
  if (writes.has(key)) {
    check(
      health.agentProtocol === 1 && env.ALIBI_API_KEY,
      "Writes require updated control plane and ALIBI_API_KEY",
    );
  }
  if (key === "list_baselines")
    return {
      baselines: (await request(root + "/baselines")).map((b) => ({
        id: b.id,
        version: b.version,
        active: b.id === info.activeBaselineId,
        plugins: Object.keys(b.snapshot ?? {}),
      })),
    };
  if (key === "list_cases" || key === "get_coverage") {
    const cases = (await request(root + "/cases")).map(scoped);
    if (key === "list_cases") return { cases: cases.map(summary) };
    const routes = new Map();
    for (const c of cases)
      for (const s of c.steps.filter((s) => s.source !== "browser")) {
        const route = s.request.method + " " + s.request.path.split("?")[0];
        if (!routes.has(route)) routes.set(route, new Set());
        routes.get(route).add(c.id);
      }
    return {
      routes: [...routes].map(([route, ids]) => ({ route, cases: ids.size })),
    };
  }
  if (key === "start_recording") {
    const s = await request(root + "/sessions", { isolationMode: "warm_pool" });
    return { sessionId: s.id, sandboxId: s.sandboxId };
  }
  if (args.sessionId) {
    const path = "sessions/" + args.sessionId;
    const session = scoped(await request(path));
    if (key === "stop_recording") {
      const s = await request(path + "/stop", {});
      return { sessionId: s.id, status: s.status, steps: s.steps.length };
    }
    check(
      session.status === "stopped" && session.steps.length,
      "Stop a nonempty recording before saving",
    );
    return summary(await request(path + "/save-case", { name: args.name }));
  }
  if (args.runId) {
    const r = report(scoped(await request("runs/" + args.runId)));
    if (key === "get_diff")
      r.steps = r.steps.filter((s) => !s.passed || s.diffs.length);
    return r;
  }
  const c = scoped(await request("cases/" + args.caseId));
  if (key === "get_case")
    return { ...summary(c), steps: c.steps.map(describeStep) };
  check(
    env.ALIBI_TARGET_URL,
    "Set ALIBI_TARGET_URL to an isolated local test application",
  );
  return verdict(
    c,
    await request(root + "/verify-live", {
      agentProtocol: 1,
      caseId: c.id,
      caseVersion: c.caseVersion,
      baselineVersion: c.baselineVersion,
      targetBaseUrl: origin(env.ALIBI_TARGET_URL),
    }),
  );
}
