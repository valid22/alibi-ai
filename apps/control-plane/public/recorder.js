/**
 * Alibi browser recorder — capture UI actions into a live Record session.
 *
 * Include on the target app origin:
 *   <script src="http://CP/recorder.js"
 *     data-alibi-cp="http://CP"
 *     data-alibi-session="SESSION_ID"
 *     data-alibi-api-key="…"></script>
 */
(() => {
  if (window.__alibiRecorderInstalled) return;
  window.__alibiRecorderInstalled = true;

  const script = document.currentScript;
  const cp = (
    script?.getAttribute("data-alibi-cp") ||
    window.__alibiControlPlane ||
    ""
  ).replace(/\/$/, "");
  const sessionId =
    script?.getAttribute("data-alibi-session") ||
    window.__alibiSessionId ||
    "";
  const apiKey =
    script?.getAttribute("data-alibi-api-key") ||
    window.__alibiApiKey ||
    "";

  if (!cp || !sessionId) {
    console.warn("[alibi-recorder] missing data-alibi-cp or data-alibi-session");
    return;
  }

  async function postStep(action) {
    try {
      const headers = { "content-type": "application/json" };
      if (apiKey) headers["x-alibi-api-key"] = apiKey;
      const res = await fetch(`${cp}/api/sessions/${sessionId}/browser-steps`, {
        method: "POST",
        headers,
        body: JSON.stringify(action),
      });
      if (!res.ok) {
        console.warn("[alibi-recorder] step failed", res.status, await res.text());
      }
    } catch (err) {
      console.warn("[alibi-recorder] network error", err);
    }
  }

  function cssPath(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let part = node.nodeName.toLowerCase();
      if (node.classList?.length) {
        part += "." + [...node.classList].slice(0, 2).map((c) => CSS.escape(c)).join(".");
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  document.addEventListener(
    "click",
    (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      postStep({
        type: "click",
        selector: cssPath(t),
        url: location.href,
        label: (t.textContent || "").trim().slice(0, 80) || undefined,
        timestamp: new Date().toISOString(),
      });
    },
    true,
  );

  document.addEventListener(
    "change",
    (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) {
        return;
      }
      postStep({
        type: t instanceof HTMLSelectElement ? "select" : "fill",
        selector: cssPath(t),
        value: t.type === "password" ? "***" : String(t.value ?? "").slice(0, 200),
        url: location.href,
        timestamp: new Date().toISOString(),
      });
    },
    true,
  );

  document.addEventListener(
    "submit",
    (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      postStep({
        type: "submit",
        selector: cssPath(t),
        url: location.href,
        timestamp: new Date().toISOString(),
      });
    },
    true,
  );

  postStep({
    type: "navigate",
    url: location.href,
    label: document.title,
    timestamp: new Date().toISOString(),
  });

  console.info("[alibi-recorder] capturing into session", sessionId.slice(0, 8));
})();
