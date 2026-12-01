import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runWithSandbox } from "@alibi/plugin-contract";
import { RedisPlugin, createRedisPlugin } from "./index.js";

describe("plugin-redis", () => {
  it("prefixes keys", () => {
    const r = new RedisPlugin({ url: "redis://localhost", prefix: "alibi:", db: 1 });
    assert.equal(r.key("menu:v1"), "alibi:menu:v1");
    assert.equal(r.key("alibi:already"), "alibi:already");
  });

  it("uses sandbox binding prefix/db", () => {
    const plugin = createRedisPlugin({
      url: "redis://localhost",
      prefix: "alibi:",
      db: 1,
    });
    runWithSandbox(
      {
        id: "b",
        projectId: "demo",
        mode: "schema_prefix",
        dataPlane: "schema_prefix",
        sqlSchema: "alibi_b",
        redisPrefix: "alibi:laddu:",
        redisDb: 3,
      },
      () => {
        assert.equal(plugin.activePrefix(), "alibi:laddu:");
        assert.equal(plugin.activeDb(), 3);
        assert.equal(plugin.key("menu"), "alibi:laddu:menu");
      },
    );
  });
});
