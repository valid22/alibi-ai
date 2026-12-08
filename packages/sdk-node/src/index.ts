/**
 * Alibi Node SDK — Express middleware.
 *
 * Quickstart:
 *   import { alibi } from "@alibi/sdk-node";
 *   import { createPostgresPlugin } from "@alibi/plugin-sql";
 *   import { createRedisPlugin } from "@alibi/plugin-redis";
 *   alibi.init({ project: "demo", plugins: [sql, redis] });
 *   app.use(alibi.middleware());
 *
 * Env: ALIBI_MODE=off|record|verify (default off)
 *      ALIBI_CONTROL_PLANE_URL, ALIBI_SESSION_ID, ALIBI_RUN_ID, ALIBI_CASE_ID
 *      ALIBI_SANDBOX_HEADER, ALIBI_SANDBOX_ID
 *      ALIBI_FAIL_CLOSED (default 1), ALIBI_REDACT (default 1)
 *
 * Per-request overrides (sandbox traffic): x-alibi-mode, x-alibi-session-id,
 * x-alibi-run-id, x-alibi-case-id, x-alibi-sandbox-id
 */

export {
  alibi,
  isPublicPath,
  type AlibiHandle,
  type AlibiInitOptions,
} from "./core.js";
export { ControlPlaneClient } from "./client.js";
export {
  computeBackoffMs,
  retryWithBackoff,
  isTransientCpError,
} from "./backoff.js";
export {
  OfflineQueue,
  getOfflineQueue,
  offlineQueueEnabled,
  type FlushResult,
  type QueuedRequest,
} from "./offline-queue.js";
export {
  metrics,
  withSpan,
  recordPoolWait,
  recordRestore,
  recordRecordLatency,
  type AlibiSpan,
  type MetricSample,
} from "./observability.js";
export {
  redactValue,
  redactSql,
  redactHeaders,
  REDACTED,
  DEFAULT_PII_PATHS,
} from "./redaction.js";

export type { AlibiMode } from "@alibi/domain";
export type {
  AlibiPlugin,
  SpanContext,
  SnapshotHandle,
  ObserveResult,
  DiffResult,
  SandboxBinding,
} from "@alibi/plugin-contract";
export {
  getSpan,
  getBuffer,
  getSandboxBinding,
  requirePinnedBinding,
  connectionPinKey,
  sandboxBindingFromApi,
  runWithSpan,
  runWithSpanAsync,
  suspendObservations,
  suspendObservationsAsync,
  runWithSandbox,
  runWithSandboxAsync,
  SandboxSafetyError,
  BasePlugin,
  emptyObserve,
  ObservationBuffer,
} from "@alibi/plugin-contract";

import { alibi } from "./core.js";
export default alibi;
