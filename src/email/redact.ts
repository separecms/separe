// TES-530 (0.77): a person's one-click unsubscribe link is theirs alone (src/email/unsubscribe.ts). Whatever keeps or
// shows a copy of an email (the email log, debug transcripts, the server log, the sandbox) or of a request path (the
// firewall's decision log) replaces the token with `[redacted]`. No imports: the transports and the firewall use it.
// TES-537: the same for a sign-in link (`/admin/sign-in/link#ticket=…`, src/auth/magic-link.ts): whoever reads a copy
// must not be able to sign in with it. Only the dev inbox's server-log print (capture) shows it, for local development.

const TOKEN_IN_TEXT = /(\/v1\/email\/unsubscribe\/)[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}/g
const SIGN_IN_LINK = /(\/admin\/(?:(?:sign-in\/link|step-up)#ticket|sign-in\/sso#confirm)=)[A-Za-z0-9_%-]+/g // TES-537: sign-in and step-up links; TES-582: the address of a first single sign-on
const TOKEN_IN_PATH = /^(\/v1\/email\/unsubscribe\/)[^/?#]+/

/** Unsubscribe links in text, HTML or a transcript line. */
export const redactUnsubscribeLinks = (s: string): string => s.replace(TOKEN_IN_TEXT, '$1[redacted]').replace(SIGN_IN_LINK, '$1[redacted]')

/** The token of an unsubscribe request path (whatever it holds: a guess is no one's business either). */
export const redactUnsubscribePath = (path: string): string => path.replace(TOKEN_IN_PATH, '$1[redacted]')

/** Headers that carry the link (`List-Unsubscribe`, `List-Unsubscribe-Post`; Mailgun's form names them `h:List-…`). */
export const isUnsubscribeHeader = (name: string): boolean => /^(h:)?list-unsubscribe/i.test(name)

/** A stored body as a log shows it: the link redacted in the text, the HTML and every header value. */
export function redactBody<T extends { text: string; html?: string; headers?: Record<string, string> }>(b: T): T {
  return {
    ...b,
    text: redactUnsubscribeLinks(b.text),
    ...(b.html !== undefined ? { html: redactUnsubscribeLinks(b.html) } : {}),
    ...(b.headers ? { headers: Object.fromEntries(Object.entries(b.headers).map(([k, v]) => [k, redactUnsubscribeLinks(String(v))])) } : {}),
  }
}
