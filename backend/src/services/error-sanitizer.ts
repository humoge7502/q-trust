const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_QUERY_PATTERN =
  /([?&](?:api[-_]?key|access[-_]?token|key|token|secret|password)=)[^&\s]+/gi;
const SECRET_HEADER_PATTERN =
  /\b(x-api-key|x-qtrust-api-key|x-qtrust-session|authorization|stripe-signature|x-qtrust-billing-signature)\s*[:=]\s*[^\s,;]+/gi;
const SECRET_ASSIGNMENT_PATTERN =
  /\b(api[-_]?key|access[-_]?token|token|secret|password|credential)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const SENSITIVE_ENV_NAME =
  /(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|MASTER[_-]?KEY|PROVIDER[_-]?KEY|PEPPER|_DSN)/i;

/**
 * Replace configured secret values and credential-shaped text before an error
 * reaches a log, Sentry event, or public response. Hash-like transaction and
 * manifest identifiers are intentionally left intact unless they appear inside
 * a URL or a credential-bearing field.
 */
function configuredSecretValues(): string[] {
  const values = new Set<string>();
  for (const [name, raw] of Object.entries(process.env)) {
    const value = raw?.trim();
    if (!value || value.length < 8 || !SENSITIVE_ENV_NAME.test(name)) continue;
    values.add(value);
    // QTRUST_API_KEYS can contain `key=binding` comma-separated entries. Redact
    // the credential (the left-hand side) too, not only an exact echo of the
    // whole variable or the non-secret organisation binding on the right.
    for (const part of value.split(/[,\s]+/)) {
      const equals = part.indexOf("=");
      const piece = equals > 0 ? part.slice(0, equals) : part;
      if (piece.length >= 8) values.add(piece);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

export function redactSensitiveText(input: string): string {
  if (!input) return input;
  let output = input;
  for (const secret of configuredSecretValues()) {
    if (output.includes(secret)) output = output.split(secret).join("[redacted]");
  }
  return output
    .replace(URL_PATTERN, "[redacted-url]")
    .replace(BEARER_PATTERN, "Bearer [redacted]")
    .replace(SECRET_QUERY_PATTERN, "$1[redacted]")
    .replace(SECRET_HEADER_PATTERN, "$1=[redacted]")
    .replace(SECRET_ASSIGNMENT_PATTERN, "$1=[redacted]");
}

export interface SafeErrorLog {
  name: string;
  message: string;
  code?: string;
  stack?: string;
}

export function sanitizeErrorForLog(error: unknown): SafeErrorLog {
  const normalized =
    error instanceof Error ? error : new Error(typeof error === "string" ? error : "Unknown error");
  const rawCode = (error as { code?: unknown } | null)?.code;
  const safe: SafeErrorLog = {
    // `name` and `code` come from arbitrary thrown values (custom errors and
    // provider SDKs), so they are redacted and bounded like message/stack.
    name: redactSensitiveText(normalized.name || "Error").slice(0, 128),
    message: redactSensitiveText(normalized.message).slice(0, 2000),
  };
  if (typeof rawCode === "string") safe.code = redactSensitiveText(rawCode).slice(0, 128);
  if (normalized.stack) safe.stack = redactSensitiveText(normalized.stack).slice(0, 4000);
  return safe;
}
