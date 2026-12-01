/**
 * Exponential backoff with full jitter for CP connectivity + pool waits.
 */

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function computeBackoffMs(
  attempt: number,
  opts?: { baseMs?: number; maxMs?: number },
): number {
  const base = opts?.baseMs ?? envInt("ALIBI_CP_BACKOFF_BASE_MS", 100);
  const max = opts?.maxMs ?? envInt("ALIBI_CP_BACKOFF_MAX_MS", 5_000);
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt));
  return Math.floor(Math.random() * (exp + 1));
}

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  opts?: {
    maxRetries?: number;
    baseMs?: number;
    maxMs?: number;
    retryOn?: (err: unknown) => boolean;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<T> {
  const retries = opts?.maxRetries ?? envInt("ALIBI_CP_MAX_RETRIES", 3);
  const sleeper =
    opts?.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (opts?.retryOn && !opts.retryOn(err)) throw err;
      if (attempt >= retries) throw err;
      const delay = computeBackoffMs(attempt, {
        baseMs: opts?.baseMs,
        maxMs: opts?.maxMs,
      });
      await sleeper(delay);
    }
  }
  throw last;
}

export function isTransientCpError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  // Network / abort
  if (
    err.name === "AbortError" ||
    /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(msg)
  ) {
    return true;
  }
  // control-plane METHOD path -> STATUS ...
  const m = msg.match(/->\s*(\d{3})\b/);
  if (m) {
    const code = Number(m[1]);
    return [408, 425, 429, 500, 502, 503, 504].includes(code);
  }
  return false;
}
