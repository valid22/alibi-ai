# Browser / UI recording

> [Docs index](./README.md) · [Architecture](./architecture-mvp.md)

Backend capture remains primary (one inbound API = one step). Browser recording is an **optional authoring aid**: drive the app in a browser and capture UI actions into the live Record session so they land in the saved case timeline.

## How it works

1. Start Junnu’s Record session in the control plane (sandbox checkout as usual; `junnu-key-demo`).
2. Prefer **Open Corner Cup** / the Start popup — the demo website at `:4200` already stamps sandbox headers on API calls.
3. Optionally use the **Browser drive** panel on `/record` for extra documentary UI steps, or load `recorder.js` on the app page.
4. Each action POSTs to `POST /api/sessions/:id/browser-steps` and appears on the step timeline with `source: "browser"`.
5. SDK middleware continues to capture API side effects for the same session when the app is hit with sandbox headers.

## Step shape

```json
{
  "source": "browser",
  "browser": {
    "type": "click",
    "selector": "#pay",
    "url": "http://127.0.0.1:4200/",
    "timestamp": "2026-12-01T20:00:00.000Z"
  },
  "request": { "method": "BROWSER", "path": "click:#pay" },
  "mutations": [],
  "reads": []
}
```

API steps from the SDK keep `source: "api"` (default).

## Recorder script

Serve `/recorder.js` from the control plane. On the target page:

```html
<script src="http://127.0.0.1:4100/recorder.js"
  data-alibi-cp="http://127.0.0.1:4100"
  data-alibi-session="SESSION_ID"
  data-alibi-api-key="junnu-key-demo"></script>
```

The script listens for clicks, form fills, and submits and forwards them as browser steps. It does **not** replace SDK plugin observation.

## API

`POST /api/sessions/:id/browser-steps`

Body: `{ "type": "navigate"|"click"|"fill"|"select"|"submit"|"wait"|"assert_text"|"keydown", "url?", "selector?", "value?", "label?", "timestamp?" }`

Requires the same recorder auth as viewing the live session.

## Limits (shipped)

- Manual / assisted capture into cases — not full Playwright replay in verify-live
- Cross-origin iframe recording may be blocked by the browser; use the bookmarklet/script on the app origin
- Verify-live still gates on SDK side-effect diffs; browser steps are documentary unless you add a driver later
