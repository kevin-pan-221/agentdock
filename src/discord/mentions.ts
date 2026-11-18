/** A user, role or channel mention as Discord writes it in a message. */
const TOKEN = /<@!?\d+>|<@&\d+>|<#\d+>/g;
/** What may sit between the mentions that open a message: "@a @b", "@a, @b:", "@a and @b". */
const BETWEEN = /^[\s,:;]+/;
const JOINER = /^(?:and|&)\s+/i;

function normal(token: string): string {
  return token.replace("<@!", "<@");
}

/** The mentions a message opens with, before its first word: who it's addressed to. */
export function leadingMentions(content: string): string[] {
  const found: string[] = [];
  let rest = content;
  for (;;) {
    const gap = BETWEEN.exec(rest) ?? (found.length ? JOINER.exec(rest) : null);
    if (gap) {
      rest = rest.slice(gap[0].length);
      continue;
    }
    const token = /^(?:<@!?\d+>|<@&\d+>)/.exec(rest);
    if (!token) return found;
    found.push(normal(token[0]));
    rest = rest.slice(token[0].length);
  }
}

/**
 * A request as an agent should read it. The agents it's addressed to come off its start (and
 * end, for "review this @kpan-codex"); every other mention becomes a name the agent can read
 * and write back, "@bubby" or "@kpan-antigravity", instead of "<@2986…>" or nothing at all.
 */
export function readableRequest(content: string, addressed: Set<string>, name: (token: string) => string | undefined): string {
  let text = content;
  // Strip the addressed agents from the start, keeping anyone else named there.
  let stripped = false;
  for (;;) {
    const gap = BETWEEN.exec(text) ?? (stripped ? JOINER.exec(text) : null);
    const token = gap ? undefined : /^(?:<@!?\d+>|<@&\d+>)/.exec(text);
    if (gap) text = text.slice(gap[0].length);
    else if (token && addressed.has(normal(token[0]))) {
      text = text.slice(token[0].length);
      stripped = true;
    } else break;
  }
  for (;;) {
    const token = /(?:<@!?\d+>|<@&\d+>)[\s.!]*$/.exec(text);
    const raw = token?.[0].match(/^<[^>]+>/)?.[0];
    if (!token || !raw || !addressed.has(normal(raw))) break;
    text = text.slice(0, token.index).trimEnd();
  }
  return text.replace(TOKEN, (token) => name(normal(token)) ?? token).trim();
}
