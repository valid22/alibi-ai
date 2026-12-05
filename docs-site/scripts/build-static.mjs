#!/usr/bin/env node
/**
 * Free static mirror of the Mintlify docs for GitHub Pages.
 * Renders MDX as Markdown→HTML (strips common Mintlify JSX), embeds Swagger UI for OpenAPI.
 * Base path defaults to /alibi-ai for project Pages.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const outDir = path.join(root, "_site");
const basePath = (process.env.DOCS_BASE_PATH || "/alibi-ai").replace(/\/$/, "");
const require = createRequire(import.meta.url);

function loadMarked() {
  try {
    return require("marked");
  } catch {
    return null;
  }
}

const docsJson = JSON.parse(fs.readFileSync(path.join(root, "docs.json"), "utf8"));

function walk(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (["_site", "node_modules", "scripts", "openapi", "logo", "images"].includes(ent.name))
        continue;
      walk(p, acc);
    } else if (/\.mdx?$/.test(ent.name)) {
      if (/^(README|AGENTS|LICENSE|CHANGELOG)\.mdx?$/i.test(ent.name)) continue;
      acc.push(p);
    }
  }
  return acc;
}

function parseFrontmatter(raw) {
  if (!raw.startsWith("---")) return { meta: {}, body: raw };
  const end = raw.indexOf("\n---", 3);
  if (end === -1) return { meta: {}, body: raw };
  const fm = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\s*\n/, "");
  const meta = {};
  for (const line of fm.split("\n")) {
    const m = line.match(/^(\w+):\s*"(.*)"\s*$/) || line.match(/^(\w+):\s*(.*)\s*$/);
    if (m) meta[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return { meta, body };
}

function stripMdx(body) {
  let s = body;
  // Columns / Card → markdown list-ish
  s = s.replace(/<Columns[^>]*>/g, "").replace(/<\/Columns>/g, "");
  s = s.replace(
    /<Card\s+title="([^"]+)"[^>]*href="([^"]+)"[^>]*>\s*([\s\S]*?)\s*<\/Card>/g,
    (_m, title, href, text) => `\n### [${title}](${href})\n\n${text.trim()}\n`,
  );
  s = s.replace(/<\/?Card[^>]*>/g, "");
  s = s.replace(/<\/?(Note|Info|Warning|Check|Danger|Tip)[^>]*>/g, (tag) => {
    if (tag.startsWith("</")) return "\n\n";
    const name = tag.match(/\/?(\w+)/)?.[1] || "Note";
    return `\n> **${name}:** `;
  });
  s = s.replace(/\{[^}]*\}/g, "");
  return s;
}

function mdToHtml(md) {
  const marked = loadMarked();
  if (marked?.marked) return marked.marked.parse(md);
  if (typeof marked === "function") return marked(md);
  // Minimal fallback
  return md
    .split(/\n\n+/)
    .map((block) => {
      const t = block.trim();
      if (!t) return "";
      if (t.startsWith("```")) {
        const lines = t.split("\n");
        const code = lines.slice(1, -1).join("\n");
        return `<pre><code>${escapeHtml(code)}</code></pre>`;
      }
      if (t.startsWith("|")) {
        const rows = t.split("\n").filter((r) => !/^\|[\s-|]+\|$/.test(r));
        const html = rows
          .map((r, i) => {
            const cells = r.split("|").slice(1, -1).map((c) => c.trim());
            const tag = i === 0 ? "th" : "td";
            return `<tr>${cells.map((c) => `<${tag}>${inline(c)}</${tag}>`).join("")}</tr>`;
          })
          .join("");
        return `<table>${html}</table>`;
      }
      if (/^### /.test(t)) return `<h3>${inline(t.slice(4))}</h3>`;
      if (/^## /.test(t)) return `<h2>${inline(t.slice(3))}</h2>`;
      if (/^# /.test(t)) return `<h1>${inline(t.slice(2))}</h1>`;
      if (/^- /.test(t)) {
        return `<ul>${t
          .split("\n")
          .map((l) => `<li>${inline(l.replace(/^- /, ""))}</li>`)
          .join("")}</ul>`;
      }
      if (/^\d+\. /.test(t)) {
        return `<ol>${t
          .split("\n")
          .map((l) => `<li>${inline(l.replace(/^\d+\. /, ""))}</li>`)
          .join("")}</ol>`;
      }
      return `<p>${inline(t).replace(/\n/g, "<br/>")}</p>`;
    })
    .join("\n");
}

function inline(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text, href) => {
      const h = href.startsWith("/") ? `${basePath}${href}` : href;
      return `<a href="${h}">${text}</a>`;
    });
}

function escapeHtml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function navFromDocs() {
  const items = [];
  const tabs = docsJson.navigation?.tabs || [];
  for (const tab of tabs) {
    for (const group of tab.groups || []) {
      items.push({ type: "heading", label: group.group });
      for (const page of group.pages || []) {
        if (typeof page === "string") {
          items.push({ type: "link", label: pageLabel(page), href: pageHref(page) });
        }
      }
      if (group.openapi) {
        items.push({
          type: "link",
          label: "OpenAPI (Swagger UI)",
          href: `${basePath}/api/swagger/`,
        });
      }
    }
  }
  return items;
}

function pageLabel(page) {
  const map = {
    index: "Home",
    "getting-started/concepts": "Concepts",
    "getting-started/quickstart": "Quick Start",
    "examples/coffee-demo": "Coffee demo",
    "examples/sdk-python": "Python SDK",
    "examples/sdk-node": "Node SDK",
    "examples/isolation-modes": "Isolation modes",
    "guides/architecture": "Architecture",
    "guides/sdk-overview": "SDK overview",
    "guides/deploy": "Deploy the docs",
    "api/overview": "API overview",
  };
  return map[page] || page.split("/").pop();
}

function pageHref(page) {
  if (page === "index") return `${basePath}/`;
  return `${basePath}/${page}/`;
}

function layout({ title, description, content, activeHref }) {
  const nav = navFromDocs()
    .map((item) => {
      if (item.type === "heading") return `<div class="nav-h">${escapeHtml(item.label)}</div>`;
      const active = item.href === activeHref ? " active" : "";
      return `<a class="nav-a${active}" href="${item.href}">${escapeHtml(item.label)}</a>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Alibi.AI</title>
  <meta name="description" content="${escapeHtml(description || "")}" />
  <link rel="icon" href="${basePath}/favicon.svg" />
  <style>
    :root {
      --bg: #eef3f1;
      --bg2: #e2ebe6;
      --ink: #102018;
      --muted: #5e6f66;
      --accent: #0f6e56;
      --surface: #f7faf8;
      --rail: #c5d4cc;
      --code: #0b1f18;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
      color: var(--ink);
      background:
        radial-gradient(ellipse at 20% 0%, rgba(15,110,86,.12), transparent 50%),
        linear-gradient(165deg, var(--bg), var(--bg2) 55%, #d9e4de);
      min-height: 100vh;
    }
    .wrap { display: grid; grid-template-columns: 260px 1fr; min-height: 100vh; }
    aside {
      padding: 1.5rem 1rem;
      border-right: 1px solid var(--rail);
      background: rgba(247,250,248,.85);
      backdrop-filter: blur(8px);
      position: sticky; top: 0; height: 100vh; overflow: auto;
    }
    .brand {
      font-family: "Avenir Next", "Segoe UI", sans-serif;
      font-weight: 700; font-size: 1.15rem; color: var(--accent);
      text-decoration: none; display: block; margin-bottom: 1.25rem;
    }
    .nav-h {
      font-family: "Avenir Next", "Segoe UI", sans-serif;
      font-size: .7rem; letter-spacing: .06em; text-transform: uppercase;
      color: var(--muted); margin: 1rem 0 .35rem; padding: 0 .5rem;
    }
    .nav-a {
      display: block; padding: .35rem .5rem; border-radius: 6px;
      color: var(--ink); text-decoration: none; font-family: "Avenir Next", "Segoe UI", sans-serif;
      font-size: .92rem;
    }
    .nav-a:hover { background: rgba(15,110,86,.08); }
    .nav-a.active { background: rgba(15,110,86,.14); color: var(--accent); font-weight: 600; }
    main { padding: 2rem clamp(1rem, 4vw, 3rem); max-width: 920px; }
    h1,h2,h3 { font-family: "Avenir Next", "Segoe UI", sans-serif; letter-spacing: -0.02em; }
    h1 { font-size: 2rem; margin-top: 0; }
    h2 { margin-top: 2rem; border-bottom: 1px solid var(--rail); padding-bottom: .35rem; }
    a { color: var(--accent); }
    p, li { line-height: 1.55; }
    code, pre {
      font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      font-size: .88em;
    }
    pre {
      background: var(--code); color: #e8f5ef; padding: 1rem 1.1rem;
      border-radius: 10px; overflow: auto;
    }
    code { background: rgba(15,110,86,.08); padding: .1em .35em; border-radius: 4px; }
    pre code { background: transparent; padding: 0; color: inherit; }
    table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: .95rem; }
    th, td { border: 1px solid var(--rail); padding: .45rem .6rem; text-align: left; background: var(--surface); }
    th { background: rgba(15,110,86,.08); font-family: "Avenir Next", "Segoe UI", sans-serif; }
    .banner {
      font-family: "Avenir Next", "Segoe UI", sans-serif;
      font-size: .8rem; color: var(--muted); margin-bottom: 1.25rem;
    }
    @media (max-width: 800px) {
      .wrap { grid-template-columns: 1fr; }
      aside { position: relative; height: auto; border-right: none; border-bottom: 1px solid var(--rail); }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <aside>
      <a class="brand" href="${basePath}/">Alibi.AI</a>
      ${nav}
    </aside>
    <main>
      <div class="banner">Static GitHub Pages mirror · full Mintlify preview via <code>npx mint@latest dev</code> in <code>docs-site/</code></div>
      ${content}
    </main>
  </div>
</body>
</html>`;
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function writePage(relDir, html) {
  const dir = path.join(outDir, ...relDir.split("/").filter(Boolean));
  ensureDir(dir);
  fs.writeFileSync(path.join(dir, "index.html"), html);
}

function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

function buildPages() {
  const files = walk(root);
  for (const file of files) {
    const rel = path.relative(root, file).replace(/\\/g, "/");
    const slug = rel.replace(/\.mdx?$/, "").replace(/\/index$/, "");
    const raw = fs.readFileSync(file, "utf8");
    const { meta, body } = parseFrontmatter(raw);
    const htmlBody = mdToHtml(stripMdx(body));
    const title = meta.title || slug;
    const href = slug === "index" ? `${basePath}/` : `${basePath}/${slug}/`;
    const page = layout({
      title,
      description: meta.description,
      content: `<h1>${escapeHtml(title)}</h1>\n${htmlBody}`,
      activeHref: href,
    });
    if (slug === "index") writePage("", page);
    else writePage(slug, page);
  }
}

function buildSwagger() {
  const openapiJson = path.join(root, "openapi", "control-plane.json");
  if (!fs.existsSync(openapiJson)) {
    console.warn("Missing openapi/control-plane.json — run generate-openapi.mjs first");
    return;
  }
  copyFile(openapiJson, path.join(outDir, "openapi", "control-plane.json"));
  const yaml = path.join(root, "openapi", "control-plane.yaml");
  if (fs.existsSync(yaml)) copyFile(yaml, path.join(outDir, "openapi", "control-plane.yaml"));

  const html = layout({
    title: "Control plane OpenAPI",
    description: "Swagger UI for the Alibi control-plane API",
    activeHref: `${basePath}/api/swagger/`,
    content: `
      <h1>Control plane OpenAPI</h1>
      <p>Interactive reference for all <strong>57</strong> routes under <code>/api</code>. Spec: <a href="${basePath}/openapi/control-plane.yaml">control-plane.yaml</a>.</p>
      <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
      <div id="swagger-ui"></div>
      <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
      <script>
        window.ui = SwaggerUIBundle({
          url: '${basePath}/openapi/control-plane.json',
          dom_id: '#swagger-ui',
          presets: [SwaggerUIBundle.presets.apis],
          layout: 'BaseLayout'
        });
      </script>
    `,
  });
  writePage("api/swagger", html);
}

function copyAssets() {
  for (const f of ["favicon.svg"]) {
    const src = path.join(root, f);
    if (fs.existsSync(src)) copyFile(src, path.join(outDir, f));
  }
  const logoDir = path.join(root, "logo");
  if (fs.existsSync(logoDir)) {
    for (const f of fs.readdirSync(logoDir)) {
      copyFile(path.join(logoDir, f), path.join(outDir, "logo", f));
    }
  }
}

function main() {
  fs.rmSync(outDir, { recursive: true, force: true });
  ensureDir(outDir);
  // When basePath is /alibi-ai, GitHub Pages project site serves from /alibi-ai/
  // We write into _site/alibi-ai/ so the artifact root can be _site with nested base,
  // OR write flat into _site and set Pages base — prefer nested for correct relative hosting.
  const nested = basePath.replace(/^\//, "");
  if (nested) {
    // Rebuild with outDir pointing at nested path by temporarily swapping
  }
  buildPages();
  buildSwagger();
  copyAssets();

  // Move everything under base path folder for project Pages
  if (basePath && basePath !== "") {
    const nestedRoot = path.join(outDir, basePath.replace(/^\//, ""));
    const tmp = path.join(root, "_site_tmp");
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.renameSync(outDir, tmp);
    ensureDir(nestedRoot);
    // move contents of tmp into nestedRoot
    for (const name of fs.readdirSync(tmp)) {
      fs.renameSync(path.join(tmp, name), path.join(nestedRoot, name));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    // root redirect
    fs.writeFileSync(
      path.join(outDir, "index.html"),
      `<!DOCTYPE html><meta http-equiv="refresh" content="0;url=${basePath}/"><a href="${basePath}/">Alibi.AI docs</a>\n`,
    );
  }

  console.log(`Built static site → ${outDir} (base ${basePath || "/"})`);
}

main();
