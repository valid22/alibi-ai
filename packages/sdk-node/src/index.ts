/**
 * Alibi Node SDK — Express middleware.
 *
 * Quickstart:
 *   import { alibi } from "@alibi/sdk-node";
 *   alibi.init({ project: "demo", plugins: [sql(), redis()] });
 *   app.use(alibi.middleware());
 *
 * Env: ALIBI_MODE=off|record|verify (default off)
 */

import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import type { AlibiMode } from "@alibi/domain";
import type { AlibiPlugin, SpanContext } from "@alibi/plugin-contract";

export interface AlibiInitOptions {
  project: string;
  plugins?: AlibiPlugin[];
  /** Control plane base URL for uploading recorded steps / verify results. */
  controlPlaneUrl?: string;
  /** Header that marks sandbox traffic (default x-alibi-sandbox). */
  sandboxHeader?: string;
}

export interface AlibiHandle {
  init(options: AlibiInitOptions): void;
  middleware(): RequestHandler;
  getMode(): AlibiMode;
  /** Exposed for tests / stubs. */
  readonly options: AlibiInitOptions | null;
}

function resolveMode(raw?: string): AlibiMode {
  if (raw === "record" || raw === "verify" || raw === "off") return raw;
  return "off";
}

let configured: AlibiInitOptions | null = null;

export const alibi: AlibiHandle = {
  get options() {
    return configured;
  },

  init(options: AlibiInitOptions) {
    configured = {
      sandboxHeader: "x-alibi-sandbox",
      controlPlaneUrl: process.env.ALIBI_CONTROL_PLANE_URL,
      ...options,
    };
  },

  getMode(): AlibiMode {
    return resolveMode(process.env.ALIBI_MODE);
  },

  middleware(): RequestHandler {
    return async (req, res, next) => {
      const mode = alibi.getMode();
      if (mode === "off" || !configured) {
        next();
        return;
      }

      const header = configured.sandboxHeader ?? "x-alibi-sandbox";
      const isSandbox = Boolean(req.header(header));
      // Non-sandbox traffic: pass through (isolation via mode + marker).
      if (!isSandbox && mode !== "record") {
        // Still allow verify only on marked sandbox traffic.
        if (mode === "verify") {
          next();
          return;
        }
      }

      const span: SpanContext = {
        spanId: randomUUID(),
        requestId: String(req.header("x-request-id") ?? randomUUID()),
        projectId: configured.project,
        mode,
      };

      res.setHeader("x-alibi-span-id", span.spanId);

      // TODO(record): start span, observe plugins on finish, POST step to control plane
      // TODO(verify): restore baseline if needed, replay expectations, diff, report run
      void span;
      void configured.plugins;

      next();
    };
  },
};

export default alibi;
export type { AlibiMode, AlibiPlugin, SpanContext };
