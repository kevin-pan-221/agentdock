/**
 * Masks secrets in anything posted to Discord. Agents read config files and run commands with
 * credentials in them, and whatever they print or ask to run would otherwise land in a channel.
 * This can't catch every secret; it catches the common shapes, and always the bot's own token.
 */
const known = new Set<string>();

/** A value that must never be posted, such as this bot's own token. */
export function registerSecret(value: string) {
  if (value.length >= 8) known.add(value);
}

const HIDDEN = "[hidden]";
const keep = (value: string) => `${value.slice(0, 4)}…${HIDDEN}`;

const PATTERNS: [RegExp, (match: string, ...groups: string[]) => string][] = [
  // A Google sign-in link carries the owner's half-finished login: whoever opens it can finish it.
  [/https?:\/\/accounts\.google\.com\/[^\s)>\]`"']*/g, () => `[Google sign-in link ${HIDDEN}]`],
  // Sign-in codes and tokens in any other link's query.
  [/([?&](?:code|plt|access_token|id_token|refresh_token|oauth_token)=)[^\s)>\]`"'&#]+/gi, (_, prefix: string) => `${prefix}${HIDDEN}`],
  // Whole private keys.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, () => `[private key ${HIDDEN}]`],
  // Discord bot tokens: base64 ID, timestamp, signature.
  [/\b[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6,7}\.[A-Za-z\d_-]{27,40}\b/g, keep],
  // Discord webhook URLs carry their token in the path.
  [/(discord(?:app)?\.com\/api\/webhooks\/\d+\/)[\w-]+/g, (_, prefix: string) => `${prefix}${HIDDEN}`],
  // Provider keys with recognizable prefixes.
  [/\b(?:gh[pousr]_[A-Za-z\d]{30,}|github_pat_[A-Za-z\d_]{40,}|sk-ant-[\w-]{20,}|sk-(?:proj-)?[\w-]{20,}|AIza[\w-]{35}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|glpat-[\w-]{20,})\b/g, keep],
  // Authorization headers, whatever the token looks like.
  [/(Authorization["']?\s*[:=]\s*["']?(?:Bot|Bearer|Basic|token)\s+)[^\s"',]+/gi, (_, prefix: string) => `${prefix}${HIDDEN}`],
  // key = value, key: "value" and --key value for names that mean a secret.
  [
    /\b((?:api[_-]?key|apikey|secret|client[_-]?secret|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|password|passwd|private[_-]?key)["']?\s*(?:[:=]|\s)\s*["']?)([A-Za-z\d_\-./+=]{12,})/gi,
    // A value with no digit is a word, not a key ("password reset-requirements", "token consumption").
    (match: string, prefix: string, value: string) => (/^(?:process\.env|os\.environ|\$\{?)/.test(value) || !/\d/.test(value) ? match : `${prefix}${keep(value)}`),
  ],
];

export function maskSecrets(text: string): string {
  let masked = text;
  for (const secret of known) masked = masked.split(secret).join(keep(secret));
  for (const [pattern, replace] of PATTERNS) masked = masked.replace(pattern, replace as (match: string, ...groups: string[]) => string);
  return masked;
}
