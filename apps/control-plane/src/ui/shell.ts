/**
 * Case-first control-plane shell.
 * Hierarchy: Workspace → Project → Suite → Case → Steps; Baseline + Runs support.
 * Styles/scripts in /public; client routes via hash.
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
      <a class="brand" href="/" data-link aria-label="Alibi.AI cases">
        <span class="brand-mark">Alibi<span>.AI</span></span>
        <span class="brand-sub">cases</span>
      </a>
      <nav class="nav" id="nav" aria-label="Primary"></nav>
    </header>
    <main class="main" id="app"></main>
    <footer class="footer">Cases · verify-live · BYO staging</footer>
  </div>
  <script src="/app.js" defer></script>
</body>
</html>`;
}
