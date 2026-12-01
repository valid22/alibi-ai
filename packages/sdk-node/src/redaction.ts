/**
 * Secret / PII redaction for bodies, SQL, and observation payloads.
 */

const SECRET_KEY_RE =
  /(password|passwd|secret|token|authorization|api[_-]?key|ssn|credit[_-]?card|cookie|private[_-]?key)/i;

const SQL_LITERAL_RE =
  /(password|token|secret|api_key)\s*=\s*'([^']*)'/gi;

export const DEFAULT_PII_PATHS = [
  "*.password",
  "*.ssn",
  "*.email",
  "*.phone",
  "*.creditCard",
  "*.authorization",
  "headers.authorization",
  "headers.cookie",
] as const;

export const REDACTED = "[REDACTED]";

export function redactSql(sql: string): string {
  return sql.replace(SQL_LITERAL_RE, (_m, key: string) => `${key}='${REDACTED}'`);
}

function pathMatches(path: string, patterns: Iterable<string>): boolean {
  const lower = path.toLowerCase();
  for (const p of patterns) {
    const norm = p.startsWith("*.") ? p.slice(2).toLowerCase() : p.toLowerCase();
    if (lower === norm || lower.endsWith(`.${norm}`) || lower === p.toLowerCase()) {
      return true;
    }
  }
  return false;
}

export function redactValue(
  value: unknown,
  opts?: { extraPaths?: Iterable<string>; path?: string },
): unknown {
  const patterns = [...DEFAULT_PII_PATHS, ...(opts?.extraPaths ?? [])];
  const path = opts?.path ?? "";

  if (value == null) return value;
  if (Array.isArray(value)) {
    return value.map((v, i) =>
      redactValue(v, { extraPaths: patterns, path: `${path}[${i}]` }),
    );
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const child = path ? `${path}.${k}` : k;
      if (
        SECRET_KEY_RE.test(String(k)) ||
        pathMatches(child, patterns) ||
        pathMatches(String(k), patterns)
      ) {
        out[k] = REDACTED;
      } else {
        out[k] = redactValue(v, { extraPaths: patterns, path: child });
      }
    }
    return out;
  }
  if (typeof value === "string" && path && pathMatches(path, patterns)) {
    return REDACTED;
  }
  return value;
}

export function redactHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SECRET_KEY_RE.test(k) ? REDACTED : v;
  }
  return out;
}
