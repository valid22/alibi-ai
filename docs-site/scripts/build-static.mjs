#!/usr/bin/env node
/**
 * Free static mirror of the Mintlify docs for GitHub Pages.
 * Renders MDX as Markdown→HTML (strips common Mintlify JSX), embeds Swagger UI for OpenAPI.
 *
 * Dual hosting (no redirect loops):
 * - Project Pages: https://valid22.github.io/alibi-ai/  (artifact mounted at /alibi-ai/)
 * - Custom domain: https://alibi.itsdote.tech/          (artifact mounted at /)
 *
 * Links/assets are path-relative to each page so both mounts work without rewriting.
 * Do NOT nest _site/alibi-ai/ or emit meta-refresh to /alibi-ai/.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const outDir = path.join(root, "_site");
const customDomain = (
  process.env.DOCS_CUSTOM_DOMAIN || "alibi.itsdote.tech"
).trim();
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

/** Page slug → depth (# of directories under site root). index → 0. */
function slugDepth(slug) {
  if (!slug || slug === "index") return 0;
  return slug.split("/").filter(Boolean).length;
}

/** Relative href from one page slug to another (both directory index pages). */
function hrefBetween(fromSlug, toSlug) {
  const depth = slugDepth(fromSlug === "index" ? "" : fromSlug);
  const prefix = depth === 0 ? "" : "../".repeat(depth);
  if (!toSlug || toSlug === "index") return prefix || "./";
  return `${prefix}${toSlug}/`;
}

/** Relative href from page slug to a root asset (favicon, openapi file, …). */
function assetHref(fromSlug, assetPath) {
  const depth = slugDepth(fromSlug === "index" ? "" : fromSlug);
  const prefix = depth === 0 ? "" : "../".repeat(depth);
  return `${prefix}${assetPath.replace(/^\//, "")}`;
}

function stripMdx(body, fromSlug) {
  let s = body;
  s = s.replace(/<Columns[^>]*>/g, "").replace(/<\/Columns>/g, "");
  s = s.replace(
    /<Card\s+title="([^"]+)"[^>]*href="([^"]+)"[^>]*>\s*([\s\S]*?)\s*<\/Card>/g,
    (_m, title, href, text) => {
      const h = siteLink(fromSlug, href);
      return `\n### [${title}](${h})\n\n${text.trim()}\n`;
    },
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

/** Map a docs-site root path (/guides/foo) or relative href to a page-relative URL. */
function siteLink(fromSlug, href) {
  if (!href || href.startsWith("http") || href.startsWith("#") || href.startsWith("mailto:")) {
    return href;
  }
  if (!href.startsWith("/")) return href;
  let clean = href.replace(/\/$/, "");
  // Drop accidental project base if present in source MDX
  if (clean === "/alibi-ai" || clean.startsWith("/alibi-ai/")) {
    clean = clean.slice("/alibi-ai".length) || "/";
  }
  if (clean === "/" || clean === "") return hrefBetween(fromSlug, "index");
  return hrefBetween(fromSlug, clean.replace(/^\//, ""));
}

function rewriteMarkdownLinks(html, fromSlug) {
  return html.replace(/href="(\/[^"]*)"/g, (_m, abs) => {
    return `href="${siteLink(fromSlug, abs)}"`;
  });
}

function mdToHtml(md, fromSlug) {
  const marked = loadMarked();
  let html;
  if (marked?.marked) html = marked.marked.parse(md);
  else if (typeof marked === "function") html = marked(md);
  else {
    html = md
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
          const table = rows
            .map((r, i) => {
              const cells = r.split("|").slice(1, -1).map((c) => c.trim());
              const tag = i === 0 ? "th" : "td";
              return `<tr>${cells.map((c) => `<${tag}>${inline(c, fromSlug)}</${tag}>`).join("")}</tr>`;
            })
            .join("");
          return `<table>${table}</table>`;
        }
        if (/^### /.test(t)) return `<h3>${inline(t.slice(4), fromSlug)}</h3>`;
        if (/^## /.test(t)) return `<h2>${inline(t.slice(3), fromSlug)}</h2>`;
        if (/^# /.test(t)) return `<h1>${inline(t.slice(2), fromSlug)}</h1>`;
        if (/^- /.test(t)) {
          return `<ul>${t
            .split("\n")
            .map((l) => `<li>${inline(l.replace(/^- /, ""), fromSlug)}</li>`)
            .join("")}</ul>`;
        }
        if (/^\d+\. /.test(t)) {
          return `<ol>${t
            .split("\n")
            .map((l) => `<li>${inline(l.replace(/^\d+\. /, ""), fromSlug)}</li>`)
            .join("")}</ol>`;
        }
        return `<p>${inline(t, fromSlug).replace(/\n/g, "<br/>")}</p>`;
      })
      .join("\n");
  }
  return rewriteMarkdownLinks(html, fromSlug);
}

function inline(s, fromSlug) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text, href) => {
      return `<a href="${siteLink(fromSlug, href)}">${text}</a>`;
    });
}

function escapeHtml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function navItems(fromSlug) {
  const items = [];
  const tabs = docsJson.navigation?.tabs || [];
  for (const tab of tabs) {
    for (const group of tab.groups || []) {
      items.push({ type: "heading", label: group.group });
      for (const page of group.pages || []) {
        if (typeof page === "string") {
          items.push({
            type: "link",
            label: pageLabel(page),
            slug: page === "index" ? "index" : page,
            href: hrefBetween(fromSlug, page === "index" ? "index" : page),
          });
        }
      }
      if (group.openapi) {
        items.push({
          type: "link",
          label: "OpenAPI (Swagger UI)",
          slug: "api/swagger",
          href: hrefBetween(fromSlug, "api/swagger"),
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

function layout({ title, description, content, fromSlug, activeSlug }) {
  const nav = navItems(fromSlug)
    .map((item) => {
      if (item.type === "heading") return `<div class="nav-h">${escapeHtml(item.label)}</div>`;
      const active = item.slug === activeSlug ? " active" : "";
      return `<a class="nav-a${active}" href="${item.href}">${escapeHtml(item.label)}</a>`;
    })
    .join("\n");

  const favicon = assetHref(fromSlug, "favicon.svg");
  const home = hrefBetween(fromSlug, "index");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Alibi.AI</title>
  <meta name="description" content="${escapeHtml(description || "")}" />
  <link rel="icon" href="${favicon}" />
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
      <a class="brand" href="${home}">Alibi.AI</a>
      ${nav}
    </aside>
    <main>
      <div class="banner">Static GitHub Pages mirror · also <code>${escapeHtml(customDomain)}</code> · Mintlify preview: <code>npx mint@latest dev</code></div>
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
    const fromSlug = slug === "index" ? "index" : slug;
    const raw = fs.readFileSync(file, "utf8");
    const { meta, body } = parseFrontmatter(raw);
    const htmlBody = mdToHtml(stripMdx(body, fromSlug), fromSlug);
    const title = meta.title || slug;
    const page = layout({
      title,
      description: meta.description,
      content: `<h1>${escapeHtml(title)}</h1>\n${htmlBody}`,
      fromSlug,
      activeSlug: fromSlug,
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

  const fromSlug = "api/swagger";
  const specHref = assetHref(fromSlug, "openapi/control-plane.json");
  const yamlHref = assetHref(fromSlug, "openapi/control-plane.yaml");
  const html = layout({
    title: "Control plane OpenAPI",
    description: "Swagger UI for the Alibi control-plane API",
    fromSlug,
    activeSlug: "api/swagger",
    content: `
      <h1>Control plane OpenAPI</h1>
      <p>Interactive reference for all <strong>57</strong> routes under <code>/api</code>. Spec: <a href="${yamlHref}">control-plane.yaml</a>.</p>
      <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
      <div id="swagger-ui"></div>
      <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
      <script>
        window.ui = SwaggerUIBundle({
          url: '${specHref}',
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
  // GitHub Pages custom domain (served at site root for that hostname)
  if (customDomain) {
    fs.writeFileSync(path.join(outDir, "CNAME"), `${customDomain}\n`);
  }
}

function main() {
  fs.rmSync(outDir, { recursive: true, force: true });
  ensureDir(outDir);
  buildPages();
  buildSwagger();
  copyAssets();
  console.log(
    `Built static site → ${outDir} (relative links; CNAME=${customDomain || "(none)"})`,
  );
}

main();
