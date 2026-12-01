/**
 * Offline control-plane queue — buffer uploads when CP is unreachable.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { envInt } from "./backoff.js";

export interface QueuedRequest {
  id: string;
  method: string;
  path: string;
  jsonBody?: unknown;
  enqueuedAt: number;
  attempts: number;
  lastError?: string;
}

export interface FlushResult {
  flushed: number;
  remaining: number;
  errors: string[];
}

export class OfflineQueue {
  path: string | null;
  maxSize: number;
  private items: QueuedRequest[] = [];

  constructor(opts?: { path?: string | null; maxSize?: number }) {
    this.path =
      opts?.path !== undefined
        ? opts.path
        : process.env.ALIBI_OFFLINE_QUEUE_PATH ?? null;
    this.maxSize = opts?.maxSize ?? envInt("ALIBI_OFFLINE_QUEUE_MAX", 1000);
    this.load();
  }

  private load(): void {
    if (!this.path || !fs.existsSync(this.path)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.path, "utf8")) as unknown;
      if (Array.isArray(raw)) {
        this.items = raw.map((x) => {
          const row = x as Record<string, unknown>;
          return {
            id: String(row.id),
            method: String(row.method),
            path: String(row.path),
            jsonBody: row.jsonBody,
            enqueuedAt: Number(row.enqueuedAt ?? Date.now()),
            attempts: Number(row.attempts ?? 0),
            lastError:
              typeof row.lastError === "string" ? row.lastError : undefined,
          };
        });
      }
    } catch {
      this.items = [];
    }
  }

  private persist(): void {
    if (!this.path) return;
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.items));
    fs.renameSync(tmp, this.path);
  }

  get length(): number {
    return this.items.length;
  }

  snapshot(): QueuedRequest[] {
    return [...this.items];
  }

  clear(): void {
    this.items = [];
    this.persist();
  }

  enqueue(
    method: string,
    reqPath: string,
    jsonBody?: unknown,
  ): QueuedRequest {
    const item: QueuedRequest = {
      id: randomUUID(),
      method: method.toUpperCase(),
      path: reqPath,
      jsonBody,
      enqueuedAt: Date.now(),
      attempts: 0,
    };
    if (this.items.length >= this.maxSize) {
      this.items.shift();
    }
    this.items.push(item);
    this.persist();
    return item;
  }

  async flush(
    send: (method: string, reqPath: string, jsonBody?: unknown) => Promise<unknown>,
    opts?: { maxItems?: number },
  ): Promise<FlushResult> {
    const result: FlushResult = { flushed: 0, remaining: 0, errors: [] };
    let processed = 0;
    while (this.items.length) {
      if (opts?.maxItems != null && processed >= opts.maxItems) break;
      const item = this.items[0]!;
      try {
        await send(item.method, item.path, item.jsonBody);
        if (this.items[0]?.id === item.id) {
          this.items.shift();
          this.persist();
        }
        result.flushed += 1;
        processed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (this.items[0]?.id === item.id) {
          this.items[0]!.attempts += 1;
          this.items[0]!.lastError = msg.slice(0, 500);
          this.persist();
        }
        result.errors.push(msg);
        break;
      }
    }
    result.remaining = this.items.length;
    return result;
  }
}

let defaultQueue: OfflineQueue | null = null;

export function offlineQueueEnabled(): boolean {
  const raw = process.env.ALIBI_OFFLINE_QUEUE ?? "1";
  return raw !== "0" && raw !== "false" && raw !== "False";
}

export function getOfflineQueue(): OfflineQueue {
  if (!defaultQueue) {
    defaultQueue = new OfflineQueue();
  }
  return defaultQueue;
}

export function resetOfflineQueueForTests(): void {
  defaultQueue = null;
}
