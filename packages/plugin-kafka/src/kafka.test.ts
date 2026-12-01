import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  runWithSandbox,
  runWithSpanAsync,
} from "@alibi/plugin-contract";
import { InMemoryKafka, createKafkaPlugin } from "./index.js";

describe("plugin-kafka", () => {
  it("prefixes topics and observes produce/consume", async () => {
    const store = new InMemoryKafka();
    const plugin = createKafkaPlugin({ topicPrefix: "alibi.", store });
    await runWithSpanAsync(
      {
        spanId: "s1",
        requestId: "r1",
        projectId: "demo",
        mode: "record",
      },
      async () => {
        await plugin.produce("orders", { id: 1 }, { key: "o1" });
        const msgs = await plugin.consume("orders");
        assert.equal(msgs.length, 1);
        assert.equal((msgs[0].value as { id: number }).id, 1);
        const obs = await plugin.observe({
          spanId: "s1",
          requestId: "r1",
          projectId: "demo",
          mode: "record",
        });
        assert.equal(obs.mutations.length, 1);
        assert.equal(obs.reads.length, 1);
      },
    );
  });

  it("uses sandbox kafka prefix and restores snapshot", async () => {
    const store = new InMemoryKafka();
    const plugin = createKafkaPlugin({ topicPrefix: "alibi.", store });
    await runWithSandbox(
      {
        id: "b",
        projectId: "demo",
        mode: "schema_prefix",
        dataPlane: "schema_prefix",
        sqlSchema: "alibi_b",
        redisPrefix: "alibi:laddu:",
        redisDb: 3,
        extras: { kafkaPrefix: "alibi.laddu." },
      },
      async () => {
        assert.equal(plugin.activePrefix(), "alibi.laddu.");
        await plugin.produce("events", { ok: true });
        const handle = await plugin.snapshot({
          spanId: "s",
          requestId: "r",
          projectId: "demo",
          mode: "record",
        });
        assert.ok(handle.data?.topics);
        await plugin.produce("events", { ok: false });
        await plugin.restore(
          {
            spanId: "s",
            requestId: "r",
            projectId: "demo",
            mode: "verify",
          },
          handle,
        );
        const msgs = await plugin.consume("events");
        assert.equal(msgs.length, 1);
        assert.equal((msgs[0].value as { ok: boolean }).ok, true);
      },
    );
  });
});
