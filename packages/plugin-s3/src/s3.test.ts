import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runWithSpanAsync } from "@alibi/plugin-contract";
import { InMemoryS3, createS3Plugin } from "./index.js";

describe("plugin-s3", () => {
  it("puts/gets/lists and restores", async () => {
    const store = new InMemoryS3();
    const plugin = createS3Plugin({ bucket: "demo", prefix: "alibi/", store });
    await runWithSpanAsync(
      {
        spanId: "s1",
        requestId: "r1",
        projectId: "demo",
        mode: "record",
      },
      async () => {
        await plugin.put("a.json", { n: 1 }, { contentType: "application/json" });
        const got = await plugin.get("a.json");
        assert.equal((got?.body as { n: number }).n, 1);
        assert.deepEqual(await plugin.listObjects(), ["a.json"]);
        const handle = await plugin.snapshot({
          spanId: "s1",
          requestId: "r1",
          projectId: "demo",
          mode: "record",
        });
        await plugin.put("b.json", { n: 2 });
        await plugin.restore(
          {
            spanId: "s1",
            requestId: "r1",
            projectId: "demo",
            mode: "verify",
          },
          handle,
        );
        assert.equal(await plugin.get("b.json"), null);
        assert.equal(((await plugin.get("a.json"))?.body as { n: number }).n, 1);
      },
    );
  });
});
