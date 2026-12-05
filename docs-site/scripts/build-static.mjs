#!/usr/bin/env node
/**
 * Static docs mirror with Mintlify-like chrome (tabs, Ctrl+K search, cards).
 *
 * Preferred production host is Mintlify Free. This builder keeps GitHub Pages /
 * alibi.itsdote.tech usable until DNS points at Mintlify (cname.mintlify.builders).
 *
 * Dual mounts without redirect loops:
 * - Project Pages: https://valid22.github.io/alibi-ai/
 * - Custom domain: https://alibi.itsdote.tech/
 * Links/assets are path-relative. Flat _site/ + optional CNAME. No nest/meta-refresh.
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

const TAB_GUIDES = "Guides";
const TAB_API = "API Reference";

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

function slugDepth(slug) {
  if (!slug || slug === "index") return 0;
  return slug.split("/").filter(Boolean).length;
}

function hrefBetween(fromSlug, toSlug) {
  const depth = slugDepth(fromSlug === "index" ? "" : fromSlug);
  const prefix = depth === 0 ? "" : "../".repeat(depth);
  if (!toSlug || toSlug === "index") return prefix || "./";
  return `${prefix}${toSlug}/`;
}

function assetHref(fromSlug, assetPath) {
  const depth = slugDepth(fromSlug === "index" ? "" : fromSlug);
  const prefix = depth === 0 ? "" : "../".repeat(depth);
  return `${prefix}${assetPath.replace(/^\//, "")}`;
}

function siteLink(fromSlug, href) {
  if (!href || href.startsWith("http") || href.startsWith("#") || href.startsWith("mailto:")) {
    return href;
  }
  if (!href.startsWith("/")) return href;
  let clean = href.replace(/\/$/, "");
  if (clean === "/alibi-ai" || clean.startsWith("/alibi-ai/")) {
    clean = clean.slice("/alibi-ai".length) || "/";
  }
  if (clean === "/" || clean === "") return hrefBetween(fromSlug, "index");
  return hrefBetween(fromSlug, clean.replace(/^\//, ""));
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
    "api/overview": "API overview",
    "api/swagger": "OpenAPI playground",
    "sdk/python/index": "Python SDK",
    "sdk/python/core": "Python · core",
    "sdk/python/client": "Python · client",
    "sdk/python/context": "Python · context",
    "sdk/python/plugin": "Python · plugin",
    "sdk/python/sandbox": "Python · sandbox",
    "sdk/python/backoff": "Python · backoff",
    "sdk/python/offline_queue": "Python · offline queue",
    "sdk/python/observability": "Python · observability",
    "sdk/python/redaction": "Python · redaction",
    "sdk/python/plugins": "Python · plugins",
    "sdk/python/plugins/sql": "Python · Postgres",
    "sdk/python/plugins/redis_plugin": "Python · Redis",
    "sdk/python/plugins/sqlalchemy_plugin": "Python · SQLAlchemy",
    "sdk/python/plugins/kafka_plugin": "Python · Kafka",
    "sdk/python/plugins/s3_plugin": "Python · S3",
    "sdk/python/plugins/queue_plugin": "Python · queue",
    "sdk/node/index": "Node SDK",
    "sdk/node/core": "Node · core",
    "sdk/node/client": "Node · client",
    "sdk/node/backoff": "Node · backoff",
    "sdk/node/offline-queue": "Node · offline queue",
    "sdk/node/observability": "Node · observability",
    "sdk/node/redaction": "Node · redaction",
  };
  return map[page] || page.split("/").pop();
}

function tabForSlug(slug) {
  if (!slug || slug === "index") return TAB_GUIDES;
  if (
    slug.startsWith("api/") ||
    slug === "api/overview" ||
    slug === "api/swagger" ||
    slug.startsWith("sdk/")
  ) {
    return TAB_API;
  }
  return TAB_GUIDES;
}

function navStructure() {
  const tabs = [];
  for (const tab of docsJson.navigation?.tabs || []) {
    const groups = [];
    for (const group of tab.groups || []) {
      const pages = [];
      for (const page of group.pages || []) {
        if (typeof page === "string") {
          pages.push({ slug: page === "index" ? "index" : page, label: pageLabel(page) });
        }
      }
      if (group.openapi) {
        pages.push({ slug: "api/swagger", label: "OpenAPI playground" });
      }
      groups.push({ label: group.group, pages });
    }
    tabs.push({ name: tab.tab, groups });
  }
  return tabs;
}

function stripMdx(body, fromSlug) {
  let s = body;
  s = s.replace(/<Columns[^>]*>/g, '<div class="card-grid">').replace(/<\/Columns>/g, "</div>");
  s = s.replace(
    /<Card\s+title="([^"]+)"[^>]*href="([^"]+)"[^>]*>\s*([\s\S]*?)\s*<\/Card>/g,
    (_m, title, href, text) => {
      const h = siteLink(fromSlug, href);
      return `\n<div class="card"><a class="card-link" href="${h}"><span class="card-title">${escapeHtml(title)}</span><span class="card-body">${escapeHtml(text.trim())}</span></a></div>\n`;
    },
  );
  s = s.replace(/<\/?Card[^>]*>/g, "");
  s = s.replace(/<\/?(Note|Info|Warning|Check|Danger|Tip)[^>]*>/g, (tag) => {
    if (tag.startsWith("</")) return "</div>\n";
    const name = tag.match(/\/?(\w+)/)?.[1] || "Note";
    return `\n<div class="callout callout-${name.toLowerCase()}"><strong>${name}</strong> `;
  });
  s = s.replace(/\{[^}]*\}/g, "");
  return s;
}

function rewriteMarkdownLinks(html, fromSlug) {
  return html.replace(/href="(\/[^"]*)"/g, (_m, abs) => `href="${siteLink(fromSlug, abs)}"`);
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
        if (t.startsWith("<div")) return t;
        if (t.startsWith("|")) {
          const rows = t.split("\n").filter((r) => !/^\|[\s-|]+\|$/.test(r));
          const table = rows
            .map((r, i) => {
              const cells = r.split("|").slice(1, -1).map((c) => c.trim());
              const tag = i === 0 ? "th" : "td";
              return `<tr>${cells.map((c) => `<${tag}>${inline(c, fromSlug)}</${tag}>`).join("")}</tr>`;
            })
            .join("");
          return `<div class="table-wrap"><table>${table}</table></div>`;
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
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sharedCss() {
  return `
    :root {
      --bg: #f7faf8;
      --bg-raised: #ffffff;
      --ink: #102018;
      --muted: #5e6f66;
      --accent: #0f6e56;
      --accent-soft: rgba(15,110,86,.1);
      --rail: #d5e0da;
      --code: #0b1f18;
      --shadow: 0 1px 2px rgba(16,32,24,.06), 0 8px 24px rgba(16,32,24,.06);
      --radius: 12px;
      --font-sans: "Avenir Next", "Segoe UI", ui-sans-serif, system-ui, sans-serif;
      --font-serif: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
      --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: var(--font-serif);
      color: var(--ink);
      background:
        radial-gradient(ellipse at 12% -10%, rgba(15,110,86,.14), transparent 45%),
        linear-gradient(180deg, #eef3f1 0%, var(--bg) 40%, #e8f0eb 100%);
      min-height: 100vh;
    }
    a { color: var(--accent); }
    .topbar {
      position: sticky; top: 0; z-index: 40;
      display: flex; align-items: center; gap: 1rem;
      padding: .75rem 1.25rem;
      background: rgba(255,255,255,.86);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid var(--rail);
    }
    .brand {
      font-family: var(--font-sans);
      font-weight: 700; font-size: 1.05rem; color: var(--accent);
      text-decoration: none; display: flex; align-items: center; gap: .55rem;
      white-space: nowrap;
    }
    .brand-mark {
      width: 28px; height: 28px; border-radius: 8px; background: var(--accent);
      color: #f4fff9; display: grid; place-items: center;
      font-family: var(--font-sans); font-weight: 800; font-size: .85rem;
    }
    .tabs { display: flex; gap: .25rem; margin-left: .5rem; }
    .tab {
      font-family: var(--font-sans); font-size: .9rem;
      padding: .4rem .75rem; border-radius: 999px;
      text-decoration: none; color: var(--muted);
    }
    .tab:hover { background: var(--accent-soft); color: var(--accent); }
    .tab.active { background: var(--accent); color: #f4fff9; }
    .top-actions { margin-left: auto; display: flex; align-items: center; gap: .6rem; }
    .search-btn, .gh-btn {
      font-family: var(--font-sans); font-size: .85rem;
      border: 1px solid var(--rail); background: var(--bg-raised);
      border-radius: 10px; padding: .4rem .7rem; cursor: pointer;
      color: var(--muted); display: inline-flex; align-items: center; gap: .45rem;
      text-decoration: none;
    }
    .search-btn kbd {
      font-family: var(--font-mono); font-size: .72rem;
      border: 1px solid var(--rail); border-radius: 5px; padding: .05rem .3rem;
      background: #f1f5f2;
    }
    .gh-btn { background: var(--accent); color: #f4fff9; border-color: var(--accent); }
    .shell { display: grid; grid-template-columns: 260px minmax(0, 1fr); min-height: calc(100vh - 57px); }
    aside {
      border-right: 1px solid var(--rail);
      background: rgba(255,255,255,.7);
      padding: 1.1rem .85rem 2rem;
      position: sticky; top: 57px; height: calc(100vh - 57px); overflow: auto;
    }
    .nav-h {
      font-family: var(--font-sans); font-size: .68rem; letter-spacing: .07em;
      text-transform: uppercase; color: var(--muted);
      margin: .95rem .4rem .35rem;
    }
    .nav-a {
      display: block; padding: .38rem .55rem; border-radius: 8px;
      color: var(--ink); text-decoration: none; font-family: var(--font-sans); font-size: .92rem;
    }
    .nav-a:hover { background: var(--accent-soft); }
    .nav-a.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
    main { padding: 1.75rem clamp(1rem, 4vw, 3rem) 3rem; max-width: 920px; }
    h1,h2,h3 { font-family: var(--font-sans); letter-spacing: -0.02em; }
    h1 { font-size: clamp(1.8rem, 3vw, 2.35rem); margin: 0 0 1rem; }
    h2 { margin-top: 2rem; border-bottom: 1px solid var(--rail); padding-bottom: .4rem; }
    p, li { line-height: 1.6; }
    code, pre { font-family: var(--font-mono); font-size: .88em; }
    pre {
      background: var(--code); color: #e8f5ef; padding: 1rem 1.1rem;
      border-radius: var(--radius); overflow: auto; box-shadow: var(--shadow);
    }
    :not(pre) > code {
      background: var(--accent-soft); padding: .12em .35em; border-radius: 5px;
    }
    .table-wrap { overflow: auto; margin: 1rem 0; border-radius: var(--radius); border: 1px solid var(--rail); }
    table { border-collapse: collapse; width: 100%; font-size: .95rem; background: var(--bg-raised); }
    th, td { border-bottom: 1px solid var(--rail); padding: .55rem .7rem; text-align: left; }
    th { background: var(--accent-soft); font-family: var(--font-sans); }
    .card-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: .9rem; margin: 1.25rem 0 1.75rem;
    }
    .card {
      background: var(--bg-raised); border: 1px solid var(--rail);
      border-radius: var(--radius); box-shadow: var(--shadow);
      transition: transform .15s ease, border-color .15s ease;
    }
    .card:hover { transform: translateY(-2px); border-color: rgba(15,110,86,.35); }
    .card-link { display: block; padding: 1rem 1.05rem; text-decoration: none; color: inherit; }
    .card-title { display: block; font-family: var(--font-sans); font-weight: 700; color: var(--accent); margin-bottom: .35rem; }
    .card-body { display: block; color: var(--muted); font-size: .95rem; line-height: 1.45; }
    .callout {
      border-left: 3px solid var(--accent); background: var(--accent-soft);
      padding: .75rem 1rem; border-radius: 0 var(--radius) var(--radius) 0; margin: 1rem 0;
    }
    .host-note {
      font-family: var(--font-sans); font-size: .78rem; color: var(--muted);
      margin: 0 0 1.1rem;
    }
    .search-modal {
      position: fixed; inset: 0; display: none; place-items: start center;
      padding-top: 12vh; background: rgba(10,24,18,.45); z-index: 60;
    }
    .search-modal.open { display: grid; }
    .search-panel {
      width: min(640px, calc(100vw - 2rem));
      background: var(--bg-raised); border-radius: 14px; box-shadow: var(--shadow);
      border: 1px solid var(--rail); overflow: hidden;
    }
    .search-panel input {
      width: 100%; border: 0; outline: 0; padding: 1rem 1.1rem;
      font-family: var(--font-sans); font-size: 1rem; border-bottom: 1px solid var(--rail);
    }
    .search-results { max-height: 360px; overflow: auto; }
    .search-results a {
      display: block; padding: .7rem 1.1rem; text-decoration: none; color: var(--ink);
      font-family: var(--font-sans); border-bottom: 1px solid #eef2f0;
    }
    .search-results a:hover, .search-results a.active { background: var(--accent-soft); }
    .search-results .meta { display: block; color: var(--muted); font-size: .8rem; margin-top: .15rem; }
    .empty { padding: 1rem 1.1rem; color: var(--muted); font-family: var(--font-sans); }
    @media (max-width: 860px) {
      .shell { grid-template-columns: 1fr; }
      aside { position: relative; top: 0; height: auto; border-right: 0; border-bottom: 1px solid var(--rail); }
      .tabs { display: none; }
    }
  `;
}

function searchScript(fromSlug, indexHref) {
  return `
  <div id="search-modal" class="search-modal" aria-hidden="true">
    <div class="search-panel" role="dialog" aria-label="Search docs">
      <input id="search-input" type="search" placeholder="Search Alibi.AI docs…" autocomplete="off" />
      <div id="search-results" class="search-results"></div>
    </div>
  </div>
  <script>
  (function () {
    var modal = document.getElementById('search-modal');
    var input = document.getElementById('search-input');
    var results = document.getElementById('search-results');
    var openBtn = document.getElementById('open-search');
    var index = null;
    var fromSlug = ${JSON.stringify(fromSlug)};
    function depth() {
      if (!fromSlug || fromSlug === 'index') return 0;
      return fromSlug.split('/').filter(Boolean).length;
    }
    function hrefTo(slug) {
      var d = depth();
      var prefix = d === 0 ? '' : '../'.repeat(d);
      if (!slug || slug === 'index') return prefix || './';
      return prefix + slug + '/';
    }
    function open() {
      modal.classList.add('open');
      modal.setAttribute('aria-hidden', 'false');
      input.value = '';
      results.innerHTML = '<div class="empty">Type to search…</div>';
      input.focus();
      if (!index) {
        fetch(${JSON.stringify(indexHref)}).then(function (r) { return r.json(); }).then(function (j) { index = j; });
      }
    }
    function close() {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
    }
    function render(q) {
      if (!index) { results.innerHTML = '<div class="empty">Loading index…</div>'; return; }
      q = (q || '').trim().toLowerCase();
      if (!q) { results.innerHTML = '<div class="empty">Type to search…</div>'; return; }
      var hits = index.filter(function (item) {
        return (item.title + ' ' + item.description + ' ' + item.slug).toLowerCase().indexOf(q) !== -1;
      }).slice(0, 12);
      if (!hits.length) { results.innerHTML = '<div class="empty">No results</div>'; return; }
      results.innerHTML = hits.map(function (item) {
        return '<a href="' + hrefTo(item.slug) + '"><span>' + item.title + '</span><span class="meta">' + (item.tab || '') + ' · ' + item.slug + '</span></a>';
      }).join('');
    }
    openBtn && openBtn.addEventListener('click', open);
    modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    input.addEventListener('input', function () { render(input.value); });
    document.addEventListener('keydown', function (e) {
      var meta = e.metaKey || e.ctrlKey;
      if (meta && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); open(); }
      if (e.key === 'Escape') close();
    });
  })();
  </script>`;
}

function layout({ title, description, content, fromSlug, activeSlug }) {
  const activeTab = tabForSlug(activeSlug);
  const tabs = navStructure();
  const sidebarGroups = (tabs.find((t) => t.name === activeTab) || tabs[0] || { groups: [] }).groups;
  const nav = sidebarGroups
    .map((group) => {
      const links = group.pages
        .map((p) => {
          const active = p.slug === activeSlug ? " active" : "";
          return `<a class="nav-a${active}" href="${hrefBetween(fromSlug, p.slug)}">${escapeHtml(p.label)}</a>`;
        })
        .join("\n");
      return `<div class="nav-h">${escapeHtml(group.label)}</div>\n${links}`;
    })
    .join("\n");

  const favicon = assetHref(fromSlug, "favicon.svg");
  const home = hrefBetween(fromSlug, "index");
  const apiHome = hrefBetween(fromSlug, "api/overview");
  const indexHref = assetHref(fromSlug, "search-index.json");
  const guidesActive = activeTab === TAB_GUIDES ? " active" : "";
  const apiActive = activeTab === TAB_API ? " active" : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Alibi.AI</title>
  <meta name="description" content="${escapeHtml(description || "")}" />
  <link rel="canonical" href="https://${escapeHtml(customDomain)}/${activeSlug === "index" ? "" : activeSlug + "/"}" />
  <link rel="icon" href="${favicon}" />
  <style>${sharedCss()}</style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="${home}"><span class="brand-mark">A</span>Alibi.AI</a>
    <nav class="tabs" aria-label="Primary">
      <a class="tab${guidesActive}" href="${home}">Guides</a>
      <a class="tab${apiActive}" href="${apiHome}">API Reference</a>
    </nav>
    <div class="top-actions">
      <button type="button" class="search-btn" id="open-search" aria-label="Search">
        Search <kbd>Ctrl K</kbd>
      </button>
      <a class="gh-btn" href="https://github.com/valid22/alibi-ai">GitHub</a>
    </div>
  </header>
  <div class="shell">
    <aside>${nav}</aside>
    <main>
      ${content}
    </main>
  </div>
  ${searchScript(fromSlug, indexHref)}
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

const searchIndex = [];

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
    searchIndex.push({
      slug: fromSlug,
      title,
      description: meta.description || "",
      tab: tabForSlug(fromSlug),
    });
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
  searchIndex.push({
    slug: fromSlug,
    title: "OpenAPI playground",
    description: "Swagger UI for the Alibi control-plane API",
    tab: TAB_API,
  });
  const html = layout({
    title: "Control plane OpenAPI",
    description: "Swagger UI for the Alibi control-plane API",
    fromSlug,
    activeSlug: "api/swagger",
    content: `
      <h1>Control plane OpenAPI</h1>
      <p>Interactive reference for all <strong>57</strong> routes under <code>/api</code>. Spec: <a href="${yamlHref}">control-plane.yaml</a>.</p>
      <p class="host-note">Prefer the <a href="${hrefBetween(fromSlug, "sdk/python")}">Python</a> or <a href="${hrefBetween(fromSlug, "sdk/node")}">Node</a> SDK for integration; this OpenAPI page is the HTTP contract underneath.</p>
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
  fs.writeFileSync(
    path.join(outDir, "search-index.json"),
    JSON.stringify(searchIndex, null, 2) + "\n",
  );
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
    `Built Mintlify-like static site → ${outDir} (CNAME=${customDomain || "(none)"}; ${searchIndex.length} search entries)`,
  );
}

main();
