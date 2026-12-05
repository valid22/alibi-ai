#!/usr/bin/env node
/**
 * Generate Mintlify MDX SDK reference from packages/sdk-node/src (TypeScript AST when available).
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const srcDir = path.join(repoRoot, "packages/sdk-node/src");
const outDir = path.join(__dirname, "../sdk/node");
const require = createRequire(import.meta.url);

const FILES = [
  { file: "index.ts", slug: "index", title: "Node SDK", heading: "Package exports" },
  { file: "core.ts", slug: "core", title: "@alibi/sdk-node/core", heading: "Middleware" },
  { file: "client.ts", slug: "client", title: "@alibi/sdk-node/client", heading: "Control plane client" },
  { file: "backoff.ts", slug: "backoff", title: "@alibi/sdk-node/backoff", heading: "Retry / backoff" },
  { file: "offline-queue.ts", slug: "offline-queue", title: "@alibi/sdk-node/offline-queue", heading: "Offline queue" },
  { file: "observability.ts", slug: "observability", title: "@alibi/sdk-node/observability", heading: "Metrics & spans" },
  { file: "redaction.ts", slug: "redaction", title: "@alibi/sdk-node/redaction", heading: "Secret / PII redaction" },
];

function loadTs() {
  const candidates = [
    path.join(repoRoot, "node_modules/typescript"),
    path.join(repoRoot, "packages/sdk-node/node_modules/typescript"),
    "typescript",
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* continue */
    }
  }
  return null;
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function stripPrivate(name) {
  return name && !name.startsWith("_");
}

/** Fallback: regex/JSDoc scrape when typescript package is unavailable. */
function scrapeFile(source) {
  const items = [];
  const fileDoc = source.match(/^\/\*\*([\s\S]*?)\*\//)?.[1]
    ?.replace(/^\s*\*\s?/gm, "")
    .trim();

  const exportBlocks = [
    ...source.matchAll(
      /\/\*\*([\s\S]*?)\*\/\s*export\s+(async\s+)?function\s+(\w+)\s*(\([^)]*\))\s*(?::\s*([^{\n]+))?/g,
    ),
  ];
  for (const m of exportBlocks) {
    items.push({
      kind: "function",
      name: m[3],
      signature: `function ${m[3]}${m[4]}${m[5] ? `: ${m[5].trim()}` : ""}`,
      doc: m[1].replace(/^\s*\*\s?/gm, "").trim(),
    });
  }

  for (const m of source.matchAll(
    /\/\*\*([\s\S]*?)\*\/\s*export\s+(?:abstract\s+)?class\s+(\w+)/g,
  )) {
    items.push({
      kind: "class",
      name: m[2],
      doc: m[1].replace(/^\s*\*\s?/gm, "").trim(),
      members: scrapeClassMembers(source, m[2]),
    });
  }

  for (const m of source.matchAll(
    /export\s+(?:abstract\s+)?class\s+(\w+)/g,
  )) {
    if (!items.some((i) => i.kind === "class" && i.name === m[1])) {
      items.push({ kind: "class", name: m[1], doc: "", members: scrapeClassMembers(source, m[1]) });
    }
  }

  for (const m of source.matchAll(
    /\/\*\*([\s\S]*?)\*\/\s*export\s+interface\s+(\w+)/g,
  )) {
    items.push({
      kind: "interface",
      name: m[2],
      doc: m[1].replace(/^\s*\*\s?/gm, "").trim(),
      members: scrapeInterfaceBody(source, m[2]),
    });
  }

  for (const m of source.matchAll(/export\s+interface\s+(\w+)/g)) {
    if (!items.some((i) => i.kind === "interface" && i.name === m[1])) {
      items.push({
        kind: "interface",
        name: m[1],
        doc: "",
        members: scrapeInterfaceBody(source, m[1]),
      });
    }
  }

  for (const m of source.matchAll(
    /export\s+(?:async\s+)?function\s+(\w+)\s*(\([^)]*\))\s*(?::\s*([^{\n]+))?/g,
  )) {
    if (!items.some((i) => i.kind === "function" && i.name === m[1])) {
      items.push({
        kind: "function",
        name: m[1],
        signature: `function ${m[1]}${m[2]}${m[3] ? `: ${m[3].trim()}` : ""}`,
        doc: "",
      });
    }
  }

  for (const m of source.matchAll(
    /export\s+(?:const|let|var|class|type|interface|function|async function|default|{)/g,
  )) {
    /* used only for export list on index via dedicated parse */
  }

  return { fileDoc, items };
}

function scrapeClassMembers(source, className) {
  const classMatch = source.match(
    new RegExp(`(?:export\\s+)?(?:abstract\\s+)?class\\s+${className}[^{]*\\{`),
  );
  if (!classMatch) return [];
  const start = classMatch.index + classMatch[0].length;
  let depth = 1;
  let i = start;
  for (; i < source.length && depth > 0; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") depth--;
  }
  const body = source.slice(start, i - 1);
  const members = [];
  for (const m of body.matchAll(
    /(?:\/\*\*([\s\S]*?)\*\/\s*)?(?:public\s+|private\s+|protected\s+|readonly\s+|async\s+|get\s+|set\s+)*(\w+)\s*(\([^)]*\))\s*(?::\s*([^{\n;]+))?/g,
  )) {
    const name = m[2];
    if (!stripPrivate(name) || name === "constructor") {
      if (name === "constructor") {
        members.push({
          kind: "constructor",
          name: "constructor",
          signature: `constructor${m[3]}${m[4] ? `: ${m[4].trim()}` : ""}`,
          doc: (m[1] || "").replace(/^\s*\*\s?/gm, "").trim(),
        });
      }
      continue;
    }
    members.push({
      kind: "method",
      name,
      signature: `${name}${m[3]}${m[4] ? `: ${m[4].trim()}` : ""}`,
      doc: (m[1] || "").replace(/^\s*\*\s?/gm, "").trim(),
    });
  }
  return members;
}

function scrapeInterfaceBody(source, name) {
  const m = source.match(new RegExp(`export\\s+interface\\s+${name}[^{]*\\{`));
  if (!m) return [];
  const start = m.index + m[0].length;
  let depth = 1;
  let i = start;
  for (; i < source.length && depth > 0; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") depth--;
  }
  const body = source.slice(start, i - 1);
  const fields = [];
  for (const line of body.split("\n")) {
    const fm = line.match(/^\s*(?:readonly\s+)?(\w+)(\?)?:\s*([^;]+);?\s*$/);
    if (fm && stripPrivate(fm[1])) {
      fields.push({ name: fm[1], optional: Boolean(fm[2]), type: fm[3].trim() });
    }
  }
  return fields;
}

function extractWithTypescript(ts, filePath, source) {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fileDoc =
    (sf.getFullText().match(/^\/\*\*([\s\S]*?)\*\//)?.[1] || "")
      .replace(/^\s*\*\s?/gm, "")
      .trim() || undefined;

  const items = [];

  function jsDoc(node) {
    const docs = node.jsDoc || [];
    return docs.map((d) => d.comment || "").filter(Boolean).join("\n").trim();
  }

  function typeText(node) {
    if (!node) return "";
    return source.slice(node.getStart(sf), node.getEnd());
  }

  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      const name = node.name.text;
      if (stripPrivate(name)) {
        items.push({
          kind: "function",
          name,
          signature: source.slice(node.getStart(sf), node.body ? node.body.getStart(sf) : node.getEnd()).trim(),
          doc: jsDoc(node),
        });
      }
    }
    if (
      ts.isClassDeclaration(node) &&
      node.name &&
      (node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
        // class may be non-exported but assigned to export later — still document Alibi
        node.name.text === "Alibi")
    ) {
      const members = [];
      for (const mem of node.members) {
        if (ts.isConstructorDeclaration(mem)) {
          members.push({
            kind: "constructor",
            name: "constructor",
            signature: source.slice(mem.getStart(sf), mem.body ? mem.body.getStart(sf) : mem.getEnd()).trim(),
            doc: jsDoc(mem),
          });
        } else if (ts.isMethodDeclaration(mem) && mem.name && ts.isIdentifier(mem.name)) {
          const n = mem.name.text;
          if (!stripPrivate(n)) continue;
          if (mem.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword)) continue;
          members.push({
            kind: "method",
            name: n,
            signature: source
              .slice(mem.getStart(sf), mem.body ? mem.body.getStart(sf) : mem.getEnd())
              .trim()
              .replace(/^private\s+|^protected\s+/g, ""),
            doc: jsDoc(mem),
          });
        } else if (ts.isPropertyDeclaration(mem) && mem.name && ts.isIdentifier(mem.name)) {
          const n = mem.name.text;
          if (!stripPrivate(n)) continue;
          if (mem.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword)) continue;
          members.push({
            kind: "property",
            name: n,
            signature: `${n}${mem.questionToken ? "?" : ""}: ${typeText(mem.type) || "unknown"}`,
            doc: jsDoc(mem),
          });
        }
      }
      items.push({ kind: "class", name: node.name.text, doc: jsDoc(node), members });
    }
    if (
      ts.isInterfaceDeclaration(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      const fields = [];
      for (const mem of node.members) {
        if (ts.isPropertySignature(mem) && mem.name && ts.isIdentifier(mem.name)) {
          fields.push({
            name: mem.name.text,
            optional: Boolean(mem.questionToken),
            type: typeText(mem.type) || "unknown",
          });
        } else if (ts.isMethodSignature(mem) && mem.name && ts.isIdentifier(mem.name)) {
          fields.push({
            name: mem.name.text,
            optional: Boolean(mem.questionToken),
            type: source.slice(mem.getStart(sf), mem.getEnd()),
          });
        }
      }
      items.push({ kind: "interface", name: node.name.text, doc: jsDoc(node), members: fields });
    }
    if (
      ts.isTypeAliasDeclaration(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      stripPrivate(node.name.text)
    ) {
      items.push({
        kind: "type",
        name: node.name.text,
        signature: source.slice(node.getStart(sf), node.getEnd()).trim(),
        doc: jsDoc(node),
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return { fileDoc, items };
}

/** Mintlify MDX treats `{` as JSX — escape outside fenced code. */
function mdxEscape(text) {
  return String(text).replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

function renderParamsFromSignature(sig) {
  const m = sig.match(/\((.*)\)/s);
  if (!m) return "";
  const inner = m[1].trim();
  if (!inner) return "";
  // Split top-level params roughly
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of inner) {
    if (ch === "(" || ch === "{" || ch === "<" || ch === "[") depth++;
    if (ch === ")" || ch === "}" || ch === ">" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const rows = [];
  for (const p of parts) {
    if (p === "..." || p.startsWith("...")) {
      const name = p.replace(/\?.*$/, "").split(":")[0].trim();
      rows.push(`| \`${name}\` | rest |`);
      continue;
    }
    const cleaned = p.replace(/^\{[\s\S]*\}$/, "options").replace(/\?$/, "");
    const [left, ...rest] = cleaned.split(":");
    const name = left.replace(/\?$/, "").trim();
    if (!name || name === "this") continue;
    const typ = rest.join(":").trim() || "—";
    const typSafe = mdxEscape(typ.replace(/\|/g, "\\|").replace(/\n\s*/g, " "));
    rows.push(`| \`${name}\` | \`${typSafe}\` |`);
  }
  if (!rows.length) return "";
  return ["**Parameters**", "", "| Name | Type |", "|------|------|", ...rows, ""].join("\n");
}

function renderItem(item) {
  const chunks = [];
  if (item.kind === "function" || item.kind === "type") {
    chunks.push(`## \`${item.name}\``, "");
    if (item.doc) chunks.push(mdxEscape(item.doc), "");
    chunks.push("```ts", item.signature.replace(/;$/, ""), "```", "");
    if (item.kind === "function") chunks.push(renderParamsFromSignature(item.signature));
  } else if (item.kind === "interface") {
    chunks.push(`## \`${item.name}\``, "");
    if (item.doc) chunks.push(mdxEscape(item.doc), "");
    if (item.members?.length) {
      chunks.push("| Property | Type |", "|----------|------|");
      for (const f of item.members) {
        const n = f.optional ? `${f.name}?` : f.name;
        const typ = mdxEscape((f.type || "").replace(/\|/g, "\\|").replace(/\n\s*/g, " "));
        chunks.push(`| \`${n}\` | \`${typ}\` |`);
      }
      chunks.push("");
    }
  } else if (item.kind === "class") {
    chunks.push(`## \`${item.name}\``, "");
    if (item.doc) chunks.push(mdxEscape(item.doc), "");
    for (const mem of item.members || []) {
      chunks.push(`### \`${mem.name}\``, "");
      if (mem.doc) chunks.push(mdxEscape(mem.doc), "");
      chunks.push("```ts", mem.signature.replace(/;$/, ""), "```", "");
      if (mem.kind === "method" || mem.kind === "constructor") {
        chunks.push(renderParamsFromSignature(mem.signature));
      }
    }
  }
  return chunks.join("\n");
}

function renderIndex(pages) {
  return `---
title: "Node SDK"
description: "Reference for @alibi/sdk-node — generated from packages/sdk-node/src."
---

Alibi is **SDK-first**. After the [Python SDK](/sdk/python), this is the Express
parity surface for the same workflow (extend, customize, integrate). Generated from
\`packages/sdk-node/src\` (signatures + JSDoc).

Control-plane [OpenAPI](/api/overview) is the HTTP contract **underneath** — not the
preferred starting point. This SDK mirrors Python middleware and **consumes** the
control-plane TypeScript routes (\`apps/control-plane/src/api/routes.ts\`).

## Install

\`\`\`bash
pnpm --filter @alibi/sdk-node build
# from an Express app in the workspace:
pnpm add @alibi/sdk-node @alibi/plugin-sql @alibi/plugin-redis --filter your-app
\`\`\`

## Junnu — record a case

\`\`\`ts
import { alibi } from "@alibi/sdk-node";
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";

alibi.init({
  project: "demo-coffee",
  plugins: [createPostgresPlugin(...), createRedisPlugin(...)],
});
app.use(alibi.middleware());
// Control plane (as Junnu) starts a session; sandbox traffic carries
// x-alibi-sandbox + x-alibi-session-id with ALIBI_MODE=record.
\`\`\`

## Laddu — verify-live

\`\`\`ts
// Same Express app; verify-live sets mode/run/case/sandbox headers for Laddu.
// middleware restores the baseline once per run and diffs observed steps.
\`\`\`

## Modules

| Module | Contents |
|--------|----------|
${pages
  .filter((p) => p.slug !== "index")
  .map((p) => `| [\`${p.title}\`](/sdk/node/${p.slug}) | ${p.heading} |`)
  .join("\n")}
`;
}

function main() {
  ensureDir(outDir);
  for (const old of fs.readdirSync(outDir)) {
    if (old.endsWith(".mdx") || old === "_pages.txt") {
      fs.unlinkSync(path.join(outDir, old));
    }
  }

  const ts = loadTs();
  const mode = ts ? "typescript-ast" : "scrape-fallback";
  console.log(`Node SDK generator mode: ${mode}`);

  const pageSlugs = [];
  for (const entry of FILES) {
    const filePath = path.join(srcDir, entry.file);
    const source = fs.readFileSync(filePath, "utf8");
    let parsed;
    if (entry.slug === "index") {
      const text = renderIndex(FILES);
      fs.writeFileSync(path.join(outDir, "index.mdx"), text);
      pageSlugs.push("sdk/node/index");
      console.log("Wrote sdk/node/index.mdx");
      continue;
    }
    parsed = ts
      ? extractWithTypescript(ts, filePath, source)
      : scrapeFile(source);

    const lines = [
      "---",
      `title: "${entry.title}"`,
      `description: "${entry.heading} — generated from packages/sdk-node/src/${entry.file}."`,
      "---",
      "",
    ];
    if (parsed.fileDoc) lines.push(parsed.fileDoc, "");
    lines.push(
      `_Source:_ [\`packages/sdk-node/src/${entry.file}\`](https://github.com/valid22/alibi-ai/blob/main/packages/sdk-node/src/${entry.file})`,
      "",
    );
    for (const item of parsed.items) {
      if (!stripPrivate(item.name)) continue;
      lines.push(renderItem(item));
    }
    const out = path.join(outDir, `${entry.slug}.mdx`);
    fs.writeFileSync(out, lines.join("\n").trimEnd() + "\n");
    pageSlugs.push(`sdk/node/${entry.slug}`);
    console.log(`Wrote sdk/node/${entry.slug}.mdx (${parsed.items.length} symbols)`);
  }

  fs.writeFileSync(path.join(outDir, "_pages.txt"), pageSlugs.join("\n") + "\n");
  console.log(`Node SDK pages: ${pageSlugs.length}`);
}

main();
