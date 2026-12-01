/**
 * S3 / object-store plugin — bucket+prefix isolation + put/get/delete observation.
 * In-memory object map by default (no AWS required for tests/demos).
 */

import type {
  AlibiPlugin,
  ObserveResult,
  SnapshotHandle,
  SpanContext,
} from "@alibi/plugin-contract";
import {
  BasePlugin,
  emptyObserve,
  getBuffer,
  getSandboxBinding,
} from "@alibi/plugin-contract";

export interface S3Object {
  body: unknown;
  contentType: string;
  metadata: Record<string, string>;
}

export class InMemoryS3 {
  objects = new Map<string, S3Object>();

  put(
    key: string,
    body: unknown,
    opts?: { contentType?: string; metadata?: Record<string, string> },
  ): S3Object {
    const entry: S3Object = {
      body: structuredClone(body),
      contentType: opts?.contentType ?? "application/octet-stream",
      metadata: { ...(opts?.metadata ?? {}) },
    };
    this.objects.set(key, entry);
    return entry;
  }

  get(key: string): S3Object | null {
    const entry = this.objects.get(key);
    return entry ? structuredClone(entry) : null;
  }

  delete(key: string): boolean {
    return this.objects.delete(key);
  }

  listKeys(prefix: string): string[] {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }

  snapshotPrefix(prefix: string): Record<string, S3Object> {
    const out: Record<string, S3Object> = {};
    for (const [key, value] of this.objects) {
      if (!key.startsWith(prefix)) continue;
      const short = key.startsWith(prefix) ? key.slice(prefix.length) : key;
      out[short] = structuredClone(value);
    }
    return out;
  }

  restorePrefix(prefix: string, objects: Record<string, S3Object>): void {
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(prefix)) this.objects.delete(key);
    }
    for (const [short, entry] of Object.entries(objects ?? {})) {
      const full = short.startsWith(prefix) ? short : `${prefix}${short}`;
      this.objects.set(full, {
        body: structuredClone(entry.body),
        contentType: entry.contentType ?? "application/octet-stream",
        metadata: { ...(entry.metadata ?? {}) },
      });
    }
  }
}

const defaultStore = new InMemoryS3();

export interface S3PluginOptions {
  bucket?: string;
  prefix?: string;
  endpointUrl?: string;
  store?: InMemoryS3;
}

export class S3Plugin extends BasePlugin implements AlibiPlugin {
  override name = "s3";
  bucket: string;
  prefix: string;
  endpointUrl?: string;
  private store: InMemoryS3;

  constructor(options: S3PluginOptions = {}) {
    super();
    this.bucket = options.bucket ?? "alibi";
    this.prefix = options.prefix ?? "alibi/";
    this.endpointUrl = options.endpointUrl;
    this.store = options.store ?? defaultStore;
  }

  activePrefix(): string {
    const binding = getSandboxBinding();
    const extras = (binding?.extras ?? {}) as Record<string, unknown>;
    const prefix = extras.s3_prefix ?? extras.s3Prefix;
    if (typeof prefix === "string" && prefix) return prefix;
    return this.prefix;
  }

  activeBucket(): string {
    const binding = getSandboxBinding();
    const extras = (binding?.extras ?? {}) as Record<string, unknown>;
    const bucket = extras.s3_bucket ?? extras.s3Bucket;
    if (typeof bucket === "string" && bucket) return bucket;
    return this.bucket;
  }

  key(name: string): string {
    const prefix = this.activePrefix();
    return name.startsWith(prefix) ? name : `${prefix}${name}`;
  }

  async put(
    key: string,
    body: unknown,
    opts?: { contentType?: string; metadata?: Record<string, string> },
  ): Promise<S3Object> {
    const full = this.key(key);
    const before = this.store.get(full);
    const entry = this.store.put(full, body, opts);
    getBuffer()?.addMutation({
      plugin: this.name,
      op: "PUT",
      target: key,
      before,
      after: {
        body,
        contentType: opts?.contentType ?? "application/octet-stream",
        metadata: opts?.metadata ?? {},
        bucket: this.activeBucket(),
      },
    });
    return entry;
  }

  async get(key: string): Promise<S3Object | null> {
    const entry = this.store.get(this.key(key));
    getBuffer()?.addRead({
      plugin: this.name,
      op: "GET",
      target: key,
      result: entry,
    });
    return entry;
  }

  async delete(key: string): Promise<boolean> {
    const full = this.key(key);
    const before = this.store.get(full);
    const ok = this.store.delete(full);
    getBuffer()?.addMutation({
      plugin: this.name,
      op: "DELETE",
      target: key,
      before,
      after: undefined,
    });
    return ok;
  }

  async listObjects(prefix = ""): Promise<string[]> {
    const fullPrefix = prefix ? this.key(prefix) : this.activePrefix();
    const keys = this.store.listKeys(fullPrefix);
    const shortPrefix = this.activePrefix();
    const shorts = keys.map((k) =>
      k.startsWith(shortPrefix) ? k.slice(shortPrefix.length) : k,
    );
    getBuffer()?.addRead({
      plugin: this.name,
      op: "LIST",
      target: prefix || "/",
      result: shorts,
    });
    return shorts;
  }

  override async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
    const prefix = this.activePrefix();
    return {
      plugin: this.name,
      ref: `s3://${this.activeBucket()}/${prefix}`,
      createdAt: new Date().toISOString(),
      data: {
        objects: this.store.snapshotPrefix(prefix),
        prefix,
        bucket: this.activeBucket(),
        endpoint: this.endpointUrl,
      },
    };
  }

  override async observe(_ctx: SpanContext): Promise<ObserveResult> {
    const buf = getBuffer();
    if (!buf) return emptyObserve();
    return {
      mutations: buf.mutations.filter((m) => m.plugin === this.name),
      reads: buf.reads.filter((r) => r.plugin === this.name),
    };
  }

  override async restore(
    _ctx: SpanContext,
    handle: SnapshotHandle,
  ): Promise<void> {
    const prefix = this.activePrefix();
    const objects =
      ((handle.data?.objects as Record<string, S3Object>) ?? {}) || {};
    this.store.restorePrefix(prefix, objects);
  }
}

export function createS3Plugin(options?: S3PluginOptions): S3Plugin {
  return new S3Plugin(options);
}
