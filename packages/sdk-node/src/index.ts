/**
 * Alibi Node SDK — Express middleware.
 *
 * Quickstart:
 *   import { alibi } from "@alibi/sdk-node";
 *   alibi.init({ project: "demo", plugins: [sql(), redis()] });
 *   app.use(alibi.middleware());
 *
 * Env: ALIBI_MODE=off|record|verify (default off)
 *      ALIBI_CONTROL_PLANE_URL, ALIBI_SESSION_ID, ALIBI_RUN_ID, ALIBI_CASE_ID
 *      ALIBI_SANDBOX_HEADER (optional; default x-alibi-sandbox)
 *
 * Per-request overrides (sandbox traffic): x-alibi-mode, x-alibi-session-id,
 * x-alibi-run-id, x-alibi-case-id
 */

import { randomUUID } from "node:crypto";
import type { RequestHandler, Request, Response } from "express";
import type { AlibiMode } from "@alibi/domain";
import type { AlibiPlugin, ObserveResult, SpanContext } from "@alibi/plugin-contract";

export interface AlibiInitOptions {
  project: string;
  plugins?: AlibiPlugin[];
  /** Control plane base URL for uploading recorded steps / verify results. */
  controlPlaneUrl?: string;
  /** Header that marks sandbox traffic (default x-alibi-sandbox). */
  sandboxHeader?: string;
  sessionId?: string;
  runId?: string;
  caseId?: string;
}

export interface AlibiHandle {
  init(options: AlibiInitOptions): void;
  middleware(): RequestHandler;
  getMode(req?: Request): AlibiMode;
  /** Exposed for tests / stubs. */
  readonly options: AlibiInitOptions | null;
}

function resolveMode(raw?: string): AlibiMode {
  if (raw === "record" || raw === "verify" || raw === "off") return raw;
  return "off";
}

let configured: AlibiInitOptions | null = null;
let verifyStepCounter = 0;
let baselineRestoredForRun: string | null = null;
let caseCache: { id: string; steps: Array<Record<string, unknown>> } | null =
  null;

async function cpFetch(
  base: string,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const root = base.replace(/\/$/, "");
  const url = root.endsWith("/api") ? `${root}${path}` : `${root}/api${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`control-plane ${init?.method ?? "GET"} ${path} -> ${res.status} ${text}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function collectObservations(
  span: SpanContext,
  plugins: AlibiPlugin[],
): Promise<ObserveResult> {
  const mutations: ObserveResult["mutations"] = [];
  const reads: ObserveResult["reads"] = [];
  for (const plugin of plugins) {
    const obs = await plugin.observe(span);
    mutations.push(...obs.mutations);
    reads.push(...obs.reads);
  }
  return { mutations, reads };
}

export const alibi: AlibiHandle = {
  get options() {
    return configured;
  },

  init(options: AlibiInitOptions) {
    configured = {
      ...options,
      sandboxHeader:
        options.sandboxHeader ??
        process.env.ALIBI_SANDBOX_HEADER ??
        "x-alibi-sandbox",
      controlPlaneUrl:
        options.controlPlaneUrl ?? process.env.ALIBI_CONTROL_PLANE_URL,
      sessionId: options.sessionId ?? process.env.ALIBI_SESSION_ID,
      runId: options.runId ?? process.env.ALIBI_RUN_ID,
      caseId: options.caseId ?? process.env.ALIBI_CASE_ID,
    };
    verifyStepCounter = 0;
    baselineRestoredForRun = null;
    caseCache = null;
  },

  getMode(req?: Request): AlibiMode {
    if (req && configured) {
      const header = configured.sandboxHeader ?? "x-alibi-sandbox";
      if (req.header(header)) {
        const override = req.header("x-alibi-mode");
        if (override === "off" || override === "record" || override === "verify") {
          return override;
        }
      }
    }
    return resolveMode(process.env.ALIBI_MODE);
  },

  middleware(): RequestHandler {
    return async (req, res, next) => {
      const mode = alibi.getMode(req);
      if (mode === "off" || !configured) {
        next();
        return;
      }

      const header = configured.sandboxHeader ?? "x-alibi-sandbox";
      const isSandbox = Boolean(req.header(header));
      if (!isSandbox) {
        next();
        return;
      }

      const span: SpanContext = {
        spanId: randomUUID(),
        requestId: String(req.header("x-request-id") ?? randomUUID()),
        projectId: configured.project,
        mode,
      };

      res.setHeader("x-alibi-span-id", span.spanId);

      const sessionId =
        req.header("x-alibi-session-id") ??
        configured.sessionId ??
        process.env.ALIBI_SESSION_ID;
      const runId =
        req.header("x-alibi-run-id") ??
        configured.runId ??
        process.env.ALIBI_RUN_ID;
      const caseId =
        req.header("x-alibi-case-id") ??
        configured.caseId ??
        process.env.ALIBI_CASE_ID;

      const plugins = configured.plugins ?? [];
      const cp = configured.controlPlaneUrl;

      if (mode === "verify" && runId && baselineRestoredForRun !== runId) {
        try {
          for (const plugin of plugins) {
            const handle = await plugin.snapshot(span);
            await plugin.restore(span, handle);
          }
          baselineRestoredForRun = runId;
          verifyStepCounter = 0;
        } catch (err) {
          console.error("alibi baseline restore failed", err);
        }
      }

      const originalJson = res.json.bind(res);
      let responseBody: unknown;
      res.json = ((body: unknown) => {
        responseBody = body;
        return originalJson(body);
      }) as Response["json"];

      res.on("finish", () => {
        void (async () => {
          try {
            const obs = await collectObservations(span, plugins);
            if (mode === "record" && cp && sessionId) {
              await cpFetch(cp, `/sessions/${sessionId}/steps`, {
                method: "POST",
                body: JSON.stringify({
                  request: {
                    method: req.method,
                    path: req.path,
                    headers: {
                      "x-alibi-sandbox": req.header(header) ?? "1",
                      "content-type": req.header("content-type"),
                    },
                    body: req.body,
                  },
                  response: { status: res.statusCode, body: responseBody },
                  mutations: obs.mutations,
                  reads: obs.reads,
                  assertions: [],
                  ignoreRules: [
                    { path: "*.created_at", reason: "volatile" },
                    { path: "*.createdAt", reason: "volatile" },
                  ],
                }),
              });
            } else if (mode === "verify" && cp && runId) {
              let expected:
                | {
                    id?: string;
                    order?: number;
                    response?: { status?: number };
                    mutations?: unknown[];
                    reads?: unknown[];
                  }
                | undefined;
              if (caseId) {
                if (!caseCache || caseCache.id !== caseId) {
                  const c = (await cpFetch(cp, `/cases/${caseId}`)) as {
                    id: string;
                    steps: Array<Record<string, unknown>>;
                  };
                  caseCache = c;
                }
                expected = caseCache.steps[verifyStepCounter] as typeof expected;
                verifyStepCounter += 1;
              }
              const diffs: Array<{
                plugin: string;
                target: string;
                message: string;
                expected?: unknown;
                actual?: unknown;
              }> = [];
              let passed = true;
              if (
                expected?.response?.status != null &&
                expected.response.status !== res.statusCode
              ) {
                passed = false;
                diffs.push({
                  plugin: "http",
                  target: "response.status",
                  message: `status expected ${expected.response.status}, got ${res.statusCode}`,
                  expected: expected.response.status,
                  actual: res.statusCode,
                });
              }
              for (const plugin of plugins) {
                const expMutations = (expected?.mutations ??
                  []) as ObserveResult["mutations"];
                const expReads = (expected?.reads ??
                  []) as ObserveResult["reads"];
                const exp: ObserveResult = {
                  mutations: expMutations.filter(
                    (m: ObserveResult["mutations"][number]) =>
                      m.plugin === plugin.name,
                  ),
                  reads: expReads.filter(
                    (r: ObserveResult["reads"][number]) =>
                      r.plugin === plugin.name,
                  ),
                };
                const act: ObserveResult = {
                  mutations: obs.mutations.filter(
                    (m: ObserveResult["mutations"][number]) =>
                      m.plugin === plugin.name,
                  ),
                  reads: obs.reads.filter(
                    (r: ObserveResult["reads"][number]) =>
                      r.plugin === plugin.name,
                  ),
                };
                const result = await plugin.diff(span, exp, act);
                if (!result.passed) {
                  passed = false;
                  for (const entry of result.entries) {
                    diffs.push({
                      plugin: plugin.name,
                      target: entry.target,
                      message: entry.message,
                      expected: entry.expected,
                      actual: entry.actual,
                    });
                  }
                }
              }
              await cpFetch(cp, `/runs/${runId}/steps`, {
                method: "POST",
                body: JSON.stringify({
                  stepId: expected?.id,
                  order: expected?.order ?? verifyStepCounter,
                  passed,
                  diffs,
                  actual: {
                    request: { method: req.method, path: req.path, body: req.body },
                    response: { status: res.statusCode, body: responseBody },
                    mutations: obs.mutations,
                    reads: obs.reads,
                  },
                }),
              });
            }
          } catch (err) {
            console.error("alibi post-request hook failed", err);
          }
        })();
      });

      next();
    };
  },
};

export default alibi;
export type { AlibiMode, AlibiPlugin, SpanContext };
