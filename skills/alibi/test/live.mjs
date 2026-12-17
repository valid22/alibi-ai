// Only for the isolated Corner Cup demo after seeding and baseline capture.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { call } from "../scripts/client.mjs";
const env = process.env;
assert.equal(env.ALIBI_PROJECT_ID, "demo-coffee");
assert.match(env.ALIBI_TARGET_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
const client = new Client({ name: "coffee", version: "1" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [env.AL_PUBLIC_MCP || "scripts/mcp.mjs"],
    env: Object.fromEntries(
      Object.entries(env).filter(([k]) => k.startsWith("ALIBI_")),
    ),
  }),
);
async function invoke(name, args = {}, error = false) {
  const r = await client.callTool({ name: "alibi_" + name, arguments: args });
  assert.equal(!!r.isError, error, r.content[0].text);
  return r.structuredContent;
}
try {
  assert.equal((await invoke("doctor")).compatible, true);
  assert.equal((await client.listTools()).tools.length, 12);
  const { sessionId, sandboxId } = await invoke("start_recording");
  assert(sessionId && sandboxId);
  try {
    const response = await fetch(env.ALIBI_TARGET_URL + "/menu", {
      headers: {
        "x-alibi-sandbox": "1",
        "x-alibi-session-id": sessionId,
        "x-alibi-sandbox-id": sandboxId,
      },
    });
    assert.equal(response.status, 200);
    await response.json();
  } finally {
    await invoke("stop_recording", { sessionId });
  }
  const { id: caseId } = await invoke("save_case", {
    sessionId,
    name: "MCP menu",
  });
  assert.equal((await invoke("get_case", { caseId })).steps.length, 1);
  const result = await invoke("verify", { caseId });
  assert.equal(result.status, "passed");
  assert.equal(
    (await invoke("get_run", { runId: result.id })).status,
    "passed",
  );
  assert.deepEqual((await invoke("get_diff", { runId: result.id })).steps, []);
  for (const op of [
    "list_cases",
    "get_coverage",
    "list_baselines",
    "list_projects",
  ])
    await invoke(op);
  console.log("All twelve MCP tools exercised");
  // Create synthetic cases through the demo API without modifying the original recording.
  for (const missing of [false, true]) {
    const session = await call("start_recording");
    const post = async (step) => {
      const r = await fetch(
        (env.ALIBI_CONTROL_PLANE_URL || "http://127.0.0.1:4100") +
          "/api/sessions/" +
          session.sessionId +
          "/steps",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-alibi-api-key": env.ALIBI_API_KEY,
          },
          body: JSON.stringify(step),
        },
      );
      assert.equal(r.status, 201);
    };
    try {
      const recorded = await fetch(
        (env.ALIBI_CONTROL_PLANE_URL || "http://127.0.0.1:4100") +
          "/api/cases/" +
          caseId,
        { headers: { "x-alibi-api-key": env.ALIBI_API_KEY } },
      ).then((r) => r.json());
      await post(
        missing
          ? recorded.steps[0]
          : {
              request: { method: "GET", path: "/menu" },
              response: { status: 200 },
            },
      );
      if (missing)
        await post({
          request: { method: "GET", path: "/static/no-such-file" },
          response: { status: 200 },
        });
    } finally {
      await call("stop_recording", { sessionId: session.sessionId });
    }
    const diagnostic = await call("save_case", {
      sessionId: session.sessionId,
      name: missing ? "Missing report" : "Unexpected reads",
    });
    const outcome = await invoke("verify", { caseId: diagnostic.id }, true);
    assert.equal(outcome.status, missing ? "incomplete" : "failed");
    if (missing) assert.equal(outcome.steps[0].passed, true);
    console.log(diagnostic.name, outcome.status, diagnostic.id);
  }
} finally {
  await client.close();
}
