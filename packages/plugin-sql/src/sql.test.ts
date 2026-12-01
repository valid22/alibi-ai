import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  runWithSandbox,
} from "@alibi/plugin-contract";
import { PostgresPlugin, createPostgresPlugin } from "./index.js";

describe("plugin-sql", () => {
  it("detects mutations and qualifies table names", () => {
    const p = new PostgresPlugin({
      connectionString: "postgres://local/db",
      schema: "alibi_sandbox",
    });
    assert.equal(p.isMutation("INSERT INTO orders VALUES ($1)"), true);
    assert.equal(p.isMutation("  update orders set status=$1"), true);
    assert.equal(p.isMutation("SELECT * FROM orders"), false);
    assert.equal(
      p.targetFromSql("INSERT INTO orders (id) VALUES ($1)"),
      "orders",
    );
    assert.equal(
      p.qualify("SELECT * FROM orders"),
      'SELECT * FROM "alibi_sandbox".orders',
    );
  });

  it("uses sandbox binding schema when present", () => {
    const plugin = createPostgresPlugin({
      connectionString: "postgres://local/db",
      schema: "alibi_sandbox",
    });
    assert.equal(plugin.activeSchema(), "alibi_sandbox");
    runWithSandbox(
      {
        id: "a",
        projectId: "demo",
        mode: "schema_prefix",
        dataPlane: "schema_prefix",
        sqlSchema: "alibi_s9",
        redisPrefix: "alibi:s9:",
        redisDb: 1,
      },
      () => {
        assert.equal(plugin.activeSchema(), "alibi_s9");
        assert.ok(
          plugin.qualify("SELECT * FROM orders").startsWith(
            'SELECT * FROM "alibi_s9".orders',
          ),
        );
      },
    );
  });
});
