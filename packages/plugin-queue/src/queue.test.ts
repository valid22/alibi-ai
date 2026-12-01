import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runWithSpanAsync } from "@alibi/plugin-contract";
import { InMemoryQueueStore, createQueuePlugin } from "./index.js";

describe("plugin-queue", () => {
  it("enqueues/dequeues and restores", async () => {
    const store = new InMemoryQueueStore();
    const plugin = createQueuePlugin({
      queueName: "orders",
      prefix: "alibi:",
      store,
    });
    await runWithSpanAsync(
      {
        spanId: "s1",
        requestId: "r1",
        projectId: "demo",
        mode: "record",
      },
      async () => {
        await plugin.enqueue({ sku: "latte" });
        await plugin.enqueue({ sku: "mocha" });
        assert.equal(await plugin.depth(), 2);
        const first = await plugin.dequeue();
        assert.equal((first as { sku: string }).sku, "latte");
        const handle = await plugin.snapshot({
          spanId: "s1",
          requestId: "r1",
          projectId: "demo",
          mode: "record",
        });
        await plugin.enqueue({ sku: "x" });
        await plugin.restore(
          {
            spanId: "s1",
            requestId: "r1",
            projectId: "demo",
            mode: "verify",
          },
          handle,
        );
        assert.equal(await plugin.depth(), 1);
        assert.equal(
          ((await plugin.peek())[0] as { sku: string }).sku,
          "mocha",
        );
      },
    );
  });
});
