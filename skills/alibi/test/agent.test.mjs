import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { call, tools, verdict } from "../scripts/client.mjs";

const c = {
  id: "case",
  projectId: "p",
  baselineVersion: 1,
  steps: [1, 2].map((order) => ({
    order,
    id: String(order),
    response: { status: 200 },
  })),
};
const run = {
  id: "run",
  caseId: c.id,
  projectId: "p",
  baselineVersion: 1,
  status: "passed",
  stepResults: c.steps.map((s) => ({ stepId: s.id, passed: true, diffs: [] })),
};
const replay = c.steps.map((s) => ({ stepOrder: s.order, status: 200 }));

test("reject partial, duplicate, stale, mismatched or errored evidence", () => {
  assert.equal(verdict(c, { run, replay }).status, "passed");
  for (const changes of [
    { stepResults: run.stepResults.slice(1) },
    { stepResults: Array(2).fill(run.stepResults[0]) },
    { baselineVersion: 2 },
    { caseId: "other" },
    { status: "error" },
  ])
    assert.equal(
      verdict(c, { run: { ...run, ...changes }, replay }).status,
      "incomplete",
    );
  assert.equal(
    verdict(c, { run, replay: [replay[0], { stepOrder: 2, error: "timeout" }] })
      .status,
    "incomplete",
  );
});
test("drift exposes field paths without raw payloads", () => {
  const failed = structuredClone(run);
  failed.status = "failed";
  failed.stepResults[1] = {
    stepId: "2",
    passed: false,
    diffs: [
      {
        plugin: "postgres",
        target: "orders",
        expected: { amount: 450 },
        actual: { amount: 451 },
      },
    ],
  };
  const result = verdict(c, { run: failed, replay });
  assert.equal(result.status, "failed");
  assert.deepEqual(result.steps[1].diffs[0].fields, ["/amount"]);
  assert(!JSON.stringify(result).includes("451"));
});
test("deny arbitrary endpoints, path traversal, write overrides and approvals", async () => {
  await assert.rejects(call("get_run", { runId: "../x" }, {}));
  await assert.rejects(
    call(
      "list_projects",
      {},
      { ALIBI_CONTROL_PLANE_URL: "https://example.com" },
    ),
  );
  await assert.rejects(call("start_recording", {}, {}));
  await assert.rejects(
    call(
      "verify",
      { caseId: "x", targetBaseUrl: "other" },
      { ALIBI_ALLOW_WRITES: "1" },
    ),
  );
  assert(
    !tools({ ALIBI_ALLOW_WRITES: "1" }).some((t) =>
      /approve|activate|rebase/.test(t.name),
    ),
  );
});
test("MCP stdio negotiation, discovery and disabled tool errors", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["scripts/mcp.mjs"],
      env: { ALIBI_ALLOW_WRITES: "0" },
    }),
  );
  try {
    const response = await client.listTools();
    assert.deepEqual(
      response.tools.map((t) => t.name),
      tools({}).map((t) => t.name),
    );
    assert.equal(
      (
        await client.callTool({
          name: "alibi_verify",
          arguments: { caseId: "foo" },
        })
      ).isError,
      true,
    );
  } finally {
    await client.close();
  }
});

test("skill identity, references and CLI installation surface", async () => {
  const { readFile, access } = await import("node:fs/promises");
  const { execFileSync } = await import("node:child_process");
  const skill = await readFile("SKILL.md", "utf8");
  assert.match(skill, /^---\nname: alibi\ndescription: .+\n/);
  for (const [, path] of skill.matchAll(/\]\(([^)]+)\)/g)) await access(path);
  const help = execFileSync(process.execPath, ["scripts/cli.mjs", "--help"], {
    encoding: "utf8",
  });
  for (const t of tools({ ALIBI_ALLOW_WRITES: "1" }))
    assert(help.includes(t.name.slice(6).replaceAll("_", "-")));
});
