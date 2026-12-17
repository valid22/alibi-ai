#!/usr/bin/env node
import { call, discover, tools } from "./client.mjs";

const [command, ...values] = process.argv.slice(2);
const key = command?.replaceAll("-", "_");
if (!key || ["help", "__help", "_h"].includes(key)) {
  console.log("alibi discover   Inspect manifests in the current directory");
  for (const t of tools({ ALIBI_ALLOW_WRITES: "1" })) {
    console.log(
      "alibi",
      t.name.slice(6).replaceAll("_", "-"),
      ...t.inputSchema.required.map((k) => "<" + k + ">"),
      t.annotations.readOnlyHint ? "" : "[write]",
      " ",
      t.description,
    );
  }
  console.log(
    "Set ALIBI_PROJECT_ID. Writes need ALIBI_ALLOW_WRITES=1 and ALIBI_API_KEY. Verify requires ALIBI_TARGET_URL.",
  );
} else {
  try {
    const names =
      tools().find((t) => t.name === "alibi_" + key)?.inputSchema.required ??
      [];
    if (names.length !== values.length)
      throw new Error(
        "Invalid arguments or disabled operation. See alibi --help",
      );
    const result =
      key === "discover"
        ? await discover()
        : await call(
            key,
            Object.fromEntries(names.map((k, i) => [k, values[i]])),
          );
    console.log(JSON.stringify(result));
    if (key === "verify" && result.status !== "passed")
      process.exitCode = result.status === "failed" ? 1 : 2;
    if (key === "doctor" && !result.compatible) process.exitCode = 2;
  } catch (e) {
    console.error(JSON.stringify({ error: e.message }));
    process.exitCode = 2;
  }
}
