// Secret redaction shared by the CLI, MCP server, and web UI. Keep this module free of Node imports.

const TOKEN_RULES: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, "[redacted-private-key]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted-aws-key]"],
  [/\bgithub_pat_[A-Za-z0-9_]{22,}/g, "[redacted-token]"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/g, "[redacted-token]"],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, "[redacted-token]"],
  [/\bsk-(?:proj-|ant-[a-z]+\d*-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, "[redacted-token]"],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g, "[redacted-token]"],
  [/\bwhsec_[A-Za-z0-9+/=]{20,}/g, "[redacted-token]"],
  [/\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]{10,}/g, "[redacted-token]"],
  [/(\bhttps:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/)[A-Za-z0-9/_-]+/g, "$1[redacted]"],
  [/(\bhttps:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/)[A-Za-z0-9/_-]+/g, "$1[redacted]"],
  [/\bAIza[0-9A-Za-z_-]{35}/g, "[redacted-token]"],
  [/\bya29\.[A-Za-z0-9_-]{20,}/g, "[redacted-token]"],
  [/\bGOCSPX-[A-Za-z0-9_-]{20,}/g, "[redacted-token]"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, "[redacted-token]"],
  [/\b(?:xai|pplx|tvly)-[A-Za-z0-9_-]{20,}/g, "[redacted-token]"],
  [/\b(?:gsk|r8|sbp|sb_secret|lin_api|ntn|dckr_pat|dop_v1|shpat|shpss)_[A-Za-z0-9_-]{20,}/g, "[redacted-token]"],
  [/\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g, "[redacted-private-key]"],
  [/\bnpm_[A-Za-z0-9]{36}/g, "[redacted-token]"],
  [/\bhf_[A-Za-z0-9]{30,}/g, "[redacted-token]"],
  [/\bpypi-[A-Za-z0-9_-]{50,}/g, "[redacted-token]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted-jwt]"],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/-]{20,}=*/g, "$1 [redacted]"]
];

// Quantifiers before a keyword are bounded: an open-ended one rescans long runs from every position.
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)([^\s:/@]*):([^\s/@]+)@/gi;

const KEYWORD = String.raw`api[_-]?key|secret|token|passw(?:or)?d|passphrase|private[_-]?key|access[_-]?key|account[_-]?key|client[_-]?secret|database[_-]?url|dsn`;

/** `KEY=value`, `key: "value with spaces"`, and escaped JSON (`\"key\": \"value\"`). */
const ASSIGNMENT = new RegExp(
  String.raw`\b([A-Za-z0-9_.-]{0,80}?(?:${KEYWORD})(?:[_.-][A-Za-z0-9]{1,40}){0,6})\b(\\?["']?\s{0,20}[:=]\s{0,20})(?:(["'\x60])((?:(?!\3)[^\\\n]|\\.){1,2000})\3|(\\?["'\x60]?)([^\s"'\x60,;)}\]\\]+))`,
  "gi"
);

/** `--password value` and `curl -u user:value`. */
const CLI_FLAG = new RegExp(String.raw`((?:^|\s)--?(?:[a-z0-9]{1,20}-){0,4}(?:${KEYWORD})\s{1,4}["']?)([^\s"'-][^\s"']{3,})`, "gi");
const CURL_USER = /(\bcurl\b[^\n]{0,400}?\s(?:-u|--user)[ =]?["']?[^\s:"']{1,200}:)([^\s"']+)/g;

const NOT_A_LITERAL =
  /^(?:\$|process\.env|import\.meta|os\.environ|env\b|<|\{|\[redacted|null$|undefined$|true$|false$|none$|string$|number$|boolean$|any$|unknown$|await$|new$|this\b|typeof$|x{3,}|\*{3,}|\.{3})/i;

const HIGH_ENTROPY = /[A-Za-z0-9+/_-]{32,}={0,2}/g;

export function redactSecrets(text: string): string {
  if (!text) return text;
  let next = text;
  for (const [pattern, replacement] of TOKEN_RULES) next = next.replace(pattern, replacement);
  next = next.replace(URL_CREDENTIALS, "$1$2:[redacted]@");
  next = next.replace(ASSIGNMENT, (match, key: string, separator: string, quote: string | undefined, quoted: string | undefined, open: string | undefined, bare: string | undefined) => {
    const value = quoted ?? bare ?? "";
    if (value.length < 4 || value.includes("(") || NOT_A_LITERAL.test(value)) return match;
    return quote ? `${key}${separator}${quote}[redacted]${quote}` : `${key}${separator}${open || ""}[redacted]`;
  });
  next = next.replace(CLI_FLAG, (match, flag: string, value: string) => (NOT_A_LITERAL.test(value) || /^\d+$/.test(value) ? match : `${flag}[redacted]`));
  next = next.replace(CURL_USER, (match, prefix: string, value: string) => (NOT_A_LITERAL.test(value) ? match : `${prefix}[redacted]`));
  return next.replace(HIGH_ENTROPY, (token) => (looksLikeSecret(token) ? "[redacted-secret]" : token));
}

export function hasRedactions(text: string): boolean {
  return /\[redacted(?:-[a-z-]+)?\]/.test(text);
}

/** Recursively redact every string in a JSON-like value. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item)) as T;
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = redactDeep(item);
    return result as T;
  }
  return value;
}

/** Files whose contents should never be copied into a handoff, even redacted. */
export function isSensitivePath(path: string): boolean {
  const name = path.split(/[\\/]/).pop() || path;
  if (/^\.env\.(?:example|sample|template|defaults)$/i.test(name)) return false;
  return (
    /^\.env(?:\..+)?$/i.test(name) ||
    /^(?:\.npmrc|\.pypirc|\.netrc|\.pgpass|\.htpasswd|\.git-credentials|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml))$/i.test(name) ||
    /^id_(?:rsa|dsa|ecdsa|ed25519)$/i.test(name) ||
    /\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(name)
  );
}

function looksLikeSecret(token: string): boolean {
  const bare = token.replace(/[-_=]/g, "");
  if (/^[0-9a-f]+$/i.test(bare)) return false;
  if (!/[a-z]/.test(token) || !/[A-Z]/.test(token) || !/[0-9]/.test(token)) return false;
  if (token.split("/").length > 3) return false;
  return shannonEntropy(token) >= 4.5;
}

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) || 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}
