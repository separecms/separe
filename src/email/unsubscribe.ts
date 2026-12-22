// TES-530 (0.77): one-click unsubscribe (RFC 8058) for every email a person can turn off (the kinds of
// src/email/notifications.ts). Never on account or security mail, invitations or mail to typed-in addresses.
//
//   List-Unsubscribe: <https://cms.example.com/v1/email/unsubscribe/<token>>
//   List-Unsubscribe-Post: List-Unsubscribe=One-Click
//
// The token names the person and the kind (or `digest`: every kind of their daily digest) and is signed with a key
// derived from the server secret (SEPARE_SECRET_KEY or <data>/secret.key, purpose "email-unsubscribe"). It does not
// expire, and changing the person or the kind breaks the signature. GET shows a page with a button (mail scanners and
// link previews fetch links: a GET never changes anything); POST, from that button or from the mail app's one-click
// unsubscribe, turns the kind off and records `user.unsubscribed`. Routes: src/server/routes/email.ts.
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { subKey, hmacHex } from '../lib/keys.ts'
import { safeEqual } from '../auth/crypto.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { escapeHtml } from '../lib/text.ts'
import { isNotificationKind, kindLabel } from './notifications.ts'

export const UNSUBSCRIBE_PATH = '/v1/email/unsubscribe/'
const MAX_TOKEN = 400

const key = (app: App) => subKey('email-unsubscribe', secretKeyFile(app.config))
const signed = (userId: string, kind: string) => `unsubscribe:v1\n${userId}\n${kind}`

/** TES-819: `digest:<id>`, one digest an administrator defined (the notifications module, src/digest/service.ts). */
export const DEFINED_DIGEST = /^digest:[A-Za-z0-9_-]{1,64}$/

/** The signed token for this person and kind. */
export function unsubscribeToken(app: App, userId: string, kind: string): string {
  return `${Buffer.from(`${userId}\n${kind}`, 'utf8').toString('base64url')}.${hmacHex(key(app), signed(userId, kind))}`
}

/** The person and the kind of a token, or null when it is malformed, forged or names an unknown kind. */
export function readUnsubscribeToken(app: App, token: string): { userId: string; kind: string } | null {
  if (typeof token !== 'string' || token.length > MAX_TOKEN || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) return null
  const [payload, sig] = token.split('.')
  let text: string
  try { text = Buffer.from(payload, 'base64url').toString('utf8') } catch { return null }
  const parts = text.split('\n')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  const [userId, kind] = parts
  // The MAC first: nothing about unauthenticated input is revealed either way.
  if (!safeEqual(sig, hmacHex(key(app), signed(userId, kind)))) return null
  if (kind !== 'digest' && !isNotificationKind(kind) && !DEFINED_DIGEST.test(kind)) return null
  return { userId, kind }
}

/** The link of the token (the List-Unsubscribe header and the footer link). */
export const unsubscribeUrl = (app: App, userId: string, kind: string) => `${app.config.publicUrl.replace(/\/$/, '')}${UNSUBSCRIBE_PATH}${unsubscribeToken(app, userId, kind)}`

/** Where a person manages their emails. */
export const notificationsUrl = (app: App) => `${app.config.publicUrl.replace(/\/$/, '')}/admin/account/notifications`

/** What an email a person can turn off carries: the footer links and the RFC 8058 headers. */
export interface OptOut { settings: string; unsubscribe: string; headers: Record<string, string> }
export function optOut(app: App, user: Pick<User, 'id'>, kind: string): OptOut {
  const unsubscribe = unsubscribeUrl(app, user.id, kind)
  return { settings: notificationsUrl(app), unsubscribe, headers: { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }
}

/** Whoever reads a log must not be able to unsubscribe the recipient: src/email/redact.ts. */
export { redactUnsubscribeLinks, redactBody } from './redact.ts'

// ------------------------------------------------------------------------------------------------ the page
/** The page of GET (confirm) and POST (done), and of a link that does not work (invalid). Light and dark, no script. */
export function unsubscribePage(o: { state: 'confirm' | 'done' | 'invalid'; kind?: string; action?: string; settings: string; already?: boolean; digestName?: string | null }): string {
  const defined = !!o.kind && DEFINED_DIGEST.test(o.kind)
  const what = defined ? (o.digestName ? `the digest “${o.digestName}”` : 'this digest') : o.kind === 'digest' ? 'the daily digest' : o.kind ? `“${kindLabel(o.kind)}” emails` : 'these emails'
  const already = defined ? 'You were already unsubscribed from this digest.' : o.kind === 'digest' ? 'The daily digest was already off.' : `${o.kind ? `“${kindLabel(o.kind)}” emails` : 'These emails'} were already off.`
  const title = o.state === 'confirm' ? 'Unsubscribe' : o.state === 'done' ? 'You are unsubscribed' : 'This link does not work'
  const body = o.state === 'confirm'
    ? `<h1>Stop ${escapeHtml(what)}?</h1>
<p>You will no longer get ${escapeHtml(what)} from Separe at this address. ${defined ? 'Only you can subscribe again, in Account › Notifications.' : o.kind === 'digest' ? 'The kinds it held are turned off; you still see them in the Studio.' : 'You still see them in the Studio.'}</p>
<form method="post" action="${escapeHtml(o.action ?? '')}"><input type="hidden" name="List-Unsubscribe" value="One-Click"><button type="submit">Unsubscribe</button></form>
<p class="muted">Changed your mind? Close this page and nothing changes. <a href="${escapeHtml(o.settings)}">Manage all notifications</a></p>`
    : o.state === 'done'
      ? `<h1>You are unsubscribed</h1>
<p>${o.already ? escapeHtml(already) : `You will no longer get ${escapeHtml(what)}.`} Account and security emails still reach you.</p>
<p><a class="button" href="${escapeHtml(o.settings)}">Manage notifications</a></p>
<p class="muted">Turn them on again any time in Account › Notifications.</p>`
      : `<h1>This link does not work</h1>
<p>The unsubscribe link is incomplete or no longer valid. Copy the whole link from the email, or sign in and change your emails in Account › Notifications.</p>
<p><a class="button" href="${escapeHtml(o.settings)}">Open Account › Notifications</a></p>`
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} · Separe</title>
<style>
:root{color-scheme:light dark;--bg:#f4f4f5;--card:#fff;--text:#18181b;--muted:#71717a;--border:#e4e4e7;--accent:#2B3FD8;--on-accent:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#09090b;--card:#18181b;--text:#fafafa;--muted:#a1a1aa;--border:#3f3f46;--accent:#6b7cff;--on-accent:#09090b}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--text);font:15px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;display:flex;align-items:flex-start;justify-content:center;padding:48px 16px}
main{width:100%;max-width:480px;background:var(--card);border:1px solid var(--border);border-radius:12px;padding:32px;overflow-wrap:anywhere}
.mark{font-weight:700;letter-spacing:-0.01em;margin:0 0 24px}
h1{font-size:20px;line-height:1.3;margin:0 0 12px}
p{margin:0 0 16px}
.muted{color:var(--muted);font-size:13px}
a{color:inherit}
button,.button{display:inline-block;border:0;border-radius:8px;background:var(--accent);color:var(--on-accent);font-family:inherit;font-weight:600;font-size:14px;line-height:20px;padding:10px 18px;cursor:pointer;text-decoration:none}
button:focus-visible,.button:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
form{margin:0 0 16px}
@media (max-width:480px){body{padding:16px}main{padding:24px 20px}}
</style>
</head>
<body>
<main>
<p class="mark">Separe</p>
${body}
</main>
</body>
</html>
`
}

/** Security headers of the page: no scripts, no framing, the token never leaves in a Referer. */
export const UNSUBSCRIBE_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
}
