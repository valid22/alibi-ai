#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { call, tools } from "./client.mjs";

const server = new Server(
  { name: "alibi", version: "0.1.0" },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools(),
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const tool = tools().find((t) => t.name === params.name);
    if (!tool) throw new Error("Unknown or disabled Alibi tool");
    const result = await call(tool.name.slice(6), params.arguments);
    return {
      structuredContent: result,
      content: [{ type: "text", text: JSON.stringify(result) }],
      isError: tool.name === "alibi_verify" && result.status !== "passed",
    };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
});
await server.connect(new StdioServerTransport());
