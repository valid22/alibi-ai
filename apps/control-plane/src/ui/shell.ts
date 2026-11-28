/**
 * Minimal timeline-first UI shell (no build step).
 * Primary visual: step timeline — not a metrics dashboard.
 */

export function renderShell(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Alibi.AI — Record</title>
  <style>
    :root {
      --bg: #0f1419;
      --panel: #1a222c;
      --ink: #e8eef4;
      --muted: #8b9aab;
      --accent: #3d9a6a;
      --line: #2a3542;
      --fail: #c45c5c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "IBM Plex Sans", "Segoe UI", sans-serif;
      background: radial-gradient(1200px 600px at 10% -10%, #1a2a22 0%, var(--bg) 55%);
      color: var(--ink);
      min-height: 100vh;
    }
    header {
      padding: 1.25rem 1.75rem;
      border-bottom: 1px solid var(--line);
      display: flex;
      align-items: baseline;
      gap: 1rem;
    }
    header h1 {
      font-family: "IBM Plex Serif", Georgia, serif;
      font-size: 1.35rem;
      font-weight: 600;
      margin: 0;
      letter-spacing: -0.02em;
    }
    header p { margin: 0; color: var(--muted); font-size: 0.9rem; }
    main { max-width: 720px; margin: 0 auto; padding: 1.75rem; }
    .controls { display: flex; gap: 0.75rem; margin-bottom: 1.5rem; }
    button {
      background: var(--accent);
      color: #04140c;
      border: 0;
      padding: 0.55rem 1rem;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    button.secondary { background: var(--panel); color: var(--ink); border: 1px solid var(--line); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .timeline {
      border-left: 2px solid var(--line);
      margin-left: 0.5rem;
      padding-left: 1.25rem;
      min-height: 12rem;
    }
    .step {
      position: relative;
      background: var(--panel);
      padding: 0.85rem 1rem;
      margin-bottom: 0.85rem;
      border: 1px solid var(--line);
    }
    .step::before {
      content: "";
      position: absolute;
      left: -1.55rem;
      top: 1.1rem;
      width: 0.55rem;
      height: 0.55rem;
      border-radius: 50%;
      background: var(--accent);
    }
    .step .meta { color: var(--muted); font-size: 0.8rem; }
    .empty { color: var(--muted); padding: 1rem 0; }
    #status { font-size: 0.85rem; color: var(--muted); margin-bottom: 1rem; }
  </style>
</head>
<body>
  <header>
    <h1>Alibi.AI</h1>
    <p>Record session · step timeline</p>
  </header>
  <main>
    <p id="status">Project: demo-coffee · mode shell only</p>
    <div class="controls">
      <button id="start">Start</button>
      <button id="stop" class="secondary" disabled>Stop</button>
    </div>
    <div id="timeline" class="timeline">
      <p class="empty">No steps yet. Start a session, then drive the app with the sandbox header.</p>
    </div>
  </main>
  <script>
    let sessionId = null;
    let poll = null;
    const timeline = document.getElementById("timeline");
    const status = document.getElementById("status");
    const startBtn = document.getElementById("start");
    const stopBtn = document.getElementById("stop");

    function renderSteps(steps) {
      if (!steps.length) {
        timeline.innerHTML = '<p class="empty">Recording… waiting for inbound API steps.</p>';
        return;
      }
      timeline.innerHTML = steps.map((s) => \`
        <div class="step">
          <div><strong>\${s.request.method}</strong> \${s.request.path}</div>
          <div class="meta">step #\${s.order} · mutations \${(s.mutations||[]).length} · reads \${(s.reads||[]).length}</div>
        </div>
      \`).join("");
    }

    async function refresh() {
      if (!sessionId) return;
      const res = await fetch("/api/sessions/" + sessionId);
      const data = await res.json();
      status.textContent = "Session " + sessionId.slice(0, 8) + " · " + data.status;
      renderSteps(data.steps || []);
    }

    startBtn.onclick = async () => {
      const res = await fetch("/api/projects/demo-coffee/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
      const data = await res.json();
      sessionId = data.id;
      startBtn.disabled = true;
      stopBtn.disabled = false;
      poll = setInterval(refresh, 1000);
      refresh();
    };

    stopBtn.onclick = async () => {
      if (!sessionId) return;
      await fetch("/api/sessions/" + sessionId + "/stop", { method: "POST" });
      stopBtn.disabled = true;
      startBtn.disabled = false;
      if (poll) clearInterval(poll);
      refresh();
    };
  </script>
</body>
</html>`;
}
