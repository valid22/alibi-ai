/**
 * Case-first control-plane shell — connected journey chrome.
 * Hierarchy: Workspace → Project → Suite → Case → Steps; Baseline + Runs support.
 */

export function renderShell(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Alibi.AI — Cases</title>
  <meta name="description" content="Alibi.AI — living contracts of API side effects. Cases, record, verify-live." />
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <div class="app">
    <header class="topbar">
      <div class="topbar-left">
        <a class="brand" href="/" data-link aria-label="Alibi.AI cases">
          <span class="brand-mark">Alibi<span>.AI</span></span>
          <span class="brand-sub">cases</span>
        </a>
        <div class="project-ctx" id="project-ctx"></div>
      </div>
      <nav class="nav" id="nav" aria-label="Primary"></nav>
    </header>
    <div class="crumb-bar" id="crumbs" aria-label="Breadcrumb"></div>
    <main class="main" id="app"></main>
    <footer class="footer">Cases · verify-live · BYO staging</footer>
  </div>
  <script src="/app.js" defer></script>
</body>
</html>`;
}
