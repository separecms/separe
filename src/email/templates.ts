// Email templates: plain text + HTML. Every interpolated value is HTML-escaped. The HTML is built for real mail clients
// (TES-450; snapshots of every template:
// test/email-templates.test.ts and test/fixtures/email/):
//   - inline styles for everything that must survive clients that drop <style>; the <style> block only adds the
//     narrow-screen padding and the dark colours
//   - tables for the layout, with a fixed-width ghost table for Outlook on Windows (Word engine: no max-width, no
//     padding on <a>, no border-radius), a "bulletproof" button (the cell carries the colour), and the name instead of
//     the logo there (Outlook ignores the CSS size of an image)
//   - dark mode: `color-scheme` metas plus `prefers-color-scheme` rules (Apple Mail, iOS Mail, Outlook for Mac and
//     mobile, Thunderbird) and `[data-ogsc]` / `[data-ogsb]` rules (Outlook.com); Gmail inverts colours itself
//   - a hidden preheader padded so the body does not leak into the inbox preview; a plain-text part with every link
//   - no image is required (the logo is optional and its alt text is styled like the name), long names and URLs wrap
//     at 320 px, links are http(s) or mailto only; the templates are English, left to right (no RTL variant)
import type { EmailMessage } from './mailer.ts'
import { escapeHtml } from '../lib/text.ts'
import { utcMinute } from '../lib/time-zone.ts'
import { changeText, countText, sectionText, textParas, type DigestListItem, type DigestSectionView } from '../digest/blocks.ts'

/** WS-N: project branding for the built-in layout (src/email/settings.ts `branding`). */
export interface Brand { name?: string | null; logoUrl?: string | null; accentColor?: string | null; footer?: string | null }
/**
 * TES-530: `manage` is the footer of mail a person can turn off: `label` links to the one-click unsubscribe page
 * (`unsubscribe`, src/email/unsubscribe.ts) when there is one, else to Account › Notifications (`url`), which is also
 * linked as "Notification settings". `list`: items with a link each (the daily digest).
 */
interface Layout { preheader: string; heading: string; paragraphs: string[]; button?: { label: string; url: string }; footer: string; manage?: { label: string; url: string; unsubscribe?: string | null }; brand?: Brand; rows?: { label: string; value: string }[]
  list?: { label: string; text: string; url: string; action: string }[]; details?: EmailDetail[]
  /** TES-819: digest sections (a heading, then list, counts, rows and text blocks), after `list`. */
  sections?: DigestSectionView[] }

/**
 * The technical details of an email (2026-12-01): when, who, from where (src/email/details.ts builds them from the
 * request). Every template takes them as `details`; the layout shows them under the button, quieter than the message
 * ("Details", a label and value per line), and as aligned `Label: value` lines in the plain-text part. Values are one
 * line of text: control characters become spaces and a value is cut at 300 characters.
 */
export interface EmailDetail { label: string; value: string }
/** Details as the layout shows them: one line each, short, the empty ones left out. */
export function cleanDetails(d: readonly EmailDetail[] | undefined): EmailDetail[] {
  const one = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  return (d ?? []).map((r) => ({ label: one(r.label, 60), value: one(r.value, 300) })).filter((r) => r.label && r.value).slice(0, 20)
}

/**
 * What a template gets for the footer of mail a person can turn off: Account › Notifications, or (TES-530, 0.77) that
 * page and the person's one-click unsubscribe link (src/email/unsubscribe.ts `optOut`).
 */
export type Manage = string | { settings: string; unsubscribe?: string | null }
const manageOf = (m: Manage | undefined, label: string): Layout['manage'] | undefined =>
  !m ? undefined : typeof m === 'string' ? { label, url: m } : { label, url: m.settings, unsubscribe: m.unsubscribe ?? null }

/** White or near-black text, whichever reads better on the accent colour. */
const onAccent = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#18181b' : '#ffffff'
}

/** Links in emails are http(s) or mailto, without spaces or control characters; anything else is not linked. */
export function safeLink(url: string): string | null {
  const u = url.trim()
  return /^(https?:\/\/|mailto:)/i.test(u) && !/[\s\u0000-\u001f\u007f]/.test(u) ? u : null
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
/** Long words (URLs, names without spaces) wrap instead of widening the message. */
const WRAP = 'word-break:break-word;overflow-wrap:anywhere'
// Classes exist only for these overrides (narrow screens, dark mode); the light design is inline.
const STYLE = `:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0!important;padding:0!important;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
@media (max-width:480px){.sp-outer{padding:16px 8px!important}.sp-pad{padding:24px 20px!important}}
@media (prefers-color-scheme:dark){.sp-bg{background:#09090b!important}.sp-card{background:#18181b!important;border-color:#3f3f46!important}.sp-h{color:#fafafa!important}.sp-p{color:#e4e4e7!important}.sp-muted{color:#a1a1aa!important}.sp-link{color:#d4d4d8!important}.sp-rule{border-color:#3f3f46!important}}
[data-ogsb] .sp-bg{background:#09090b!important}[data-ogsb] .sp-card{background:#18181b!important}[data-ogsc] .sp-h{color:#fafafa!important}[data-ogsc] .sp-p{color:#e4e4e7!important}[data-ogsc] .sp-muted{color:#a1a1aa!important}[data-ogsc] .sp-link{color:#d4d4d8!important}`
/** Invisible filler after the preheader, so clients do not pull the heading and body into the inbox preview. */
const PREVIEW_FILLER = '&#8199;&#65279;&#847; '.repeat(40).trimEnd()

/** TES-530: items that stack a label, a line and a link (the daily digest, a list of a digest section). */
function listHtml(items: { label?: string; text: string; url?: string | null; action: string }[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 8px">
${items.map((i) => { const href = i.url ? safeLink(i.url) : null; return `<tr><td class="sp-rule" style="padding:12px 0;border-top:1px solid #e4e4e7">
${i.label ? `<div class="sp-muted" style="font-size:13px;line-height:1.4;color:#71717a;${WRAP}">${escapeHtml(i.label)}</div>\n` : ''}<div class="sp-p" style="padding-top:2px;font-size:15px;line-height:1.5;color:#27272a;${WRAP}">${escapeHtml(i.text)}</div>
${href ? `<div style="padding-top:4px;font-size:14px;line-height:1.5"><a class="sp-link" href="${escapeHtml(href)}" target="_blank" style="color:#52525b;text-decoration:underline;${WRAP}">${escapeHtml(i.action)}</a></div>\n` : ''}</td></tr>` }).join('\n')}
</table>\n`
}
const linkHtml = (url: string, label: string) => { const href = safeLink(url); return href ? `<a class="sp-link" href="${escapeHtml(href)}" target="_blank" style="color:#52525b;text-decoration:underline;${WRAP}">${escapeHtml(label)}</a>` : escapeHtml(label) }
/**
 * TES-819: a digest section: its heading, then each block. Counts are cells that wrap (two or three side by side on a
 * phone, up to six on a desktop); rows stack like the layout's rows; text is the Markdown subset (./digest/blocks.ts).
 */
function sectionHtml(s: DigestSectionView): string {
  const head = s.title ? `<h2 class="sp-h" style="margin:24px 0 8px;font-size:16px;line-height:1.35;font-weight:700;color:#18181b;${WRAP}">${escapeHtml(s.title)}</h2>\n` : ''
  const blocks = s.blocks.map((b) => {
    if (b.kind === 'list') return listHtml(b.items.map((i: DigestListItem) => ({ ...i, action: 'Open' }))) + (b.more ? `<p class="sp-muted" style="margin:0 0 12px;font-size:13px;line-height:1.5;color:#71717a">And ${b.more} more.</p>\n` : '')
    if (b.kind === 'counts') return `<div style="margin:4px 0 12px">${b.counts.map((c) => { const ch = changeText(c.change); return `<div style="display:inline-block;vertical-align:top;min-width:96px;margin:0 20px 8px 0">
<div class="sp-h" style="font-size:22px;line-height:1.2;font-weight:700;color:#18181b">${escapeHtml(countText(c.value))}</div>
<div class="sp-muted" style="font-size:13px;line-height:1.4;color:#71717a;${WRAP}">${escapeHtml(c.label)}${ch ? ` · ${escapeHtml(ch)}` : ''}</div>
</div>` }).join('')}</div>\n`
    if (b.kind === 'rows') return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 8px">
${b.rows.map((r) => `<tr><td class="sp-rule" style="padding:8px 0;border-top:1px solid #e4e4e7">
<div class="sp-muted" style="font-size:13px;line-height:1.4;color:#71717a;${WRAP}">${escapeHtml(r.label)}</div>
<div class="sp-p" style="padding-top:2px;font-size:15px;line-height:1.5;color:#27272a;${WRAP}">${escapeHtml(r.value)}</div>
</td></tr>`).join('\n')}
</table>\n`
    const paras = textParas(b.markdown)
    const runs = (p: (typeof paras)[number]) => p.runs.map((r) => (r.url ? linkHtml(r.url, r.text) : r.bold ? `<strong>${escapeHtml(r.text)}</strong>` : escapeHtml(r.text))).join('')
    let out = '', items: string[] = []
    const flush = () => { if (items.length) out += `<ul class="sp-p" style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:1.55;color:#27272a">${items.join('')}</ul>\n`; items = [] }
    for (const p of paras) {
      if (p.list) { items.push(`<li style="${WRAP}">${runs(p)}</li>`); continue }
      flush()
      out += `<p class="sp-p" style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#27272a;${WRAP}">${runs(p)}</p>\n`
    }
    flush()
    return out
  }).join('')
  const more = s.link ? `<p style="margin:0 0 8px;font-size:14px;line-height:1.5">${linkHtml(s.link.url, s.link.label)}</p>\n` : ''
  return head + blocks + more
}

function html(l: Layout): string {
  const accent = l.brand?.accentColor && /^#[0-9a-fA-F]{6}$/.test(l.brand.accentColor) ? l.brand.accentColor : '#2B3FD8' // TES-380: Separe cobalt when the project sets no accent
  const name = escapeHtml(l.brand?.name || 'Separe')
  const p = l.paragraphs.map((t) => `<p class="sp-p" style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#27272a;${WRAP}">${escapeHtml(t)}</p>`).join('\n')
  // Rows stack the label over the value: two columns squeeze a long value into a sliver at 320 px.
  const rows = l.rows?.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 8px">
${l.rows.map((r) => `<tr><td class="sp-rule" style="padding:10px 0;border-top:1px solid #e4e4e7">
<div class="sp-muted" style="font-size:13px;line-height:1.4;color:#71717a;${WRAP}">${escapeHtml(r.label)}</div>
<div class="sp-p" style="padding-top:2px;font-size:15px;line-height:1.5;color:#27272a;white-space:pre-wrap;${WRAP}">${escapeHtml(r.value)}</div>
</td></tr>`).join('\n')}
</table>\n` : ''
  const logo = l.brand?.logoUrl && /^https:\/\/[^\s"<>]+$/.test(l.brand.logoUrl) ? escapeHtml(l.brand.logoUrl) : null
  const nameMark = `<div class="sp-h" style="font-weight:700;font-size:15px;line-height:28px;letter-spacing:-0.01em;color:#18181b">${name}</div>`
  const mark = logo
    ? `<!--[if mso]>${nameMark}<![endif]--><!--[if !mso]><!--><img src="${logo}" alt="${name}" height="28" style="display:block;height:28px;width:auto;max-width:200px;border:0;outline:none;text-decoration:none;font-weight:700;font-size:15px;line-height:28px;color:#18181b"><!--<![endif]-->`
    : nameMark
  const url = l.button ? safeLink(l.button.url) : null
  const manage = l.manage ? safeLink(l.manage.url) : null
  const unsubscribe = l.manage?.unsubscribe ? safeLink(l.manage.unsubscribe) : null
  // TES-530: the digest's items stack (label, text, link) like the rows: no columns at 320 px.
  const list = l.list?.length ? listHtml(l.list) : ''
  const sections = (l.sections ?? []).map(sectionHtml).join('')
  const footerLinks = manage
    ? unsubscribe
      ? ` <a class="sp-link" href="${escapeHtml(unsubscribe)}" target="_blank" style="color:#52525b;text-decoration:underline">${escapeHtml(l.manage!.label)}</a> · <a class="sp-link" href="${escapeHtml(manage)}" target="_blank" style="color:#52525b;text-decoration:underline">Notification settings</a>`
      : ` <a class="sp-link" href="${escapeHtml(manage)}" target="_blank" style="color:#52525b;text-decoration:underline">${escapeHtml(l.manage!.label)}</a>`
    : ''
  // The details: a quiet two-column table under the button (a label column of 100 px leaves the value about 150 px at 320 px).
  const det = cleanDetails(l.details)
  const details = det.length ? `<p class="sp-muted" style="margin:24px 0 4px;font-size:12px;line-height:1.4;font-weight:600;color:#71717a">Details</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0">
${det.map((r) => `<tr><td class="sp-muted sp-rule" valign="top" width="100" style="width:100px;padding:6px 12px 6px 0;border-top:1px solid #e4e4e7;font-size:12px;line-height:1.45;color:#71717a;${WRAP}">${escapeHtml(r.label)}</td><td class="sp-p sp-rule" valign="top" style="padding:6px 0;border-top:1px solid #e4e4e7;font-size:12px;line-height:1.45;color:#3f3f46;${WRAP}">${escapeHtml(r.value)}</td></tr>`).join('\n')}
</table>\n` : ''
  const btn = l.button && url ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0"><tr><td align="center" bgcolor="${accent}" style="border-radius:8px;background:${accent};mso-padding-alt:11px 18px">
<a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:11px 18px;font-family:${FONT};font-weight:600;font-size:14px;line-height:20px;color:${onAccent(accent)};text-decoration:none;border-radius:8px;mso-padding-alt:0">${escapeHtml(l.button.label)}</a>
</td></tr></table>
<p class="sp-muted" style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#71717a">Or paste this link into your browser:<br><a class="sp-link" href="${escapeHtml(url)}" target="_blank" style="color:#52525b;word-break:break-all;overflow-wrap:anywhere">${escapeHtml(url)}</a></p>\n` : ''
  return `<!doctype html>
<html lang="en" dir="ltr" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(l.heading)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
${STYLE}
</style>
</head>
<body class="sp-bg" style="margin:0;padding:0;background:#f4f4f5">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:transparent">${escapeHtml(l.preheader)}${PREVIEW_FILLER}</div>
<div role="article" aria-roledescription="email" aria-label="${escapeHtml(l.heading)}" lang="en" dir="ltr" style="font-family:${FONT}">
<table role="presentation" class="sp-bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f4f4f5"><tr><td class="sp-outer" align="center" style="padding:32px 12px">
<!--[if mso]><table role="presentation" align="center" width="520" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<div style="max-width:520px;margin:0 auto">
<table role="presentation" class="sp-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px">
<tr><td class="sp-pad" style="padding:32px;font-family:${FONT};text-align:left">
${mark}
<div style="height:24px;line-height:24px;font-size:1px">&nbsp;</div>
<h1 class="sp-h" style="margin:0 0 16px;font-size:20px;line-height:1.3;font-weight:700;color:#18181b;${WRAP}">${escapeHtml(l.heading)}</h1>
${p}${p ? '\n' : ''}${rows}${list}${sections}${btn}${details}<p class="sp-muted" style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#71717a;${WRAP}">${escapeHtml(l.footer)}${footerLinks}${l.brand?.footer ? `<br>${escapeHtml(l.brand.footer)}` : ''}</p>
</td></tr></table>
</div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</div>
</body>
</html>
`
}
function text(l: Layout): string {
  const url = l.button ? safeLink(l.button.url) : null
  const manage = l.manage ? safeLink(l.manage.url) : null
  const unsubscribe = l.manage?.unsubscribe ? safeLink(l.manage.unsubscribe) : null
  const list = (l.list ?? []).flatMap((i) => { const href = safeLink(i.url); return [`${i.label}: ${i.text}`, ...(href ? [`${i.action}: ${href}`] : []), ''] })
  const sections = (l.sections ?? []).flatMap(sectionText)
  const footer = manage ? (unsubscribe ? [`${l.manage!.label}: ${unsubscribe}`, `Notification settings: ${manage}`] : [`${l.manage!.label}: ${manage}`]) : []
  const det = cleanDetails(l.details)
  const width = Math.max(0, ...det.map((r) => r.label.length + 1))
  const details = det.length ? ['Details', ...det.map((r) => `${`${r.label}:`.padEnd(width)} ${r.value}`), ''] : []
  return [l.heading, '', ...l.paragraphs.flatMap((p) => [p, '']), ...(l.rows?.length ? [...l.rows.map((r) => `${r.label}: ${r.value}`), ''] : []), ...list, ...sections,
    ...(l.button && url ? [`${l.button.label}: ${url}`, ''] : []), ...details, '--', l.footer, ...footer, ...(l.brand?.footer ? [l.brand.footer] : []), ''].join('\n')
}
/** TES-530: subjects are one line (no header injection), the event first and the place after " · ". */
const subjectOf = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim()
const render = (to: string, subject: string, tag: string, l: Layout): EmailMessage => ({ to, subject, tag, text: text(l), html: html(l) })
const hours = (ms: number) => (ms >= 864e5 ? `${Math.round(ms / 864e5)} day${Math.round(ms / 864e5) === 1 ? '' : 's'}` : `${Math.round(ms / 36e5)} hour${Math.round(ms / 36e5) === 1 ? '' : 's'}`)

export function inviteEmail(o: { to: string; url: string; inviterName?: string | null; projectName?: string | null; roleName: string; expiresInMs: number; instanceName?: string; /** 0.18 (WS-O1) */ organizationName?: string | null; details?: EmailDetail[] }): EmailMessage {
  const who = o.inviterName || 'An administrator'
  const name = o.projectName ?? o.organizationName ?? null
  const where = o.projectName ? `the project “${o.projectName}”` : o.organizationName ? `the organization “${o.organizationName}”` : `${o.instanceName ?? 'a Separe instance'}`
  return render(o.to, name ? `You're invited to ${name} on Separe` : 'You have been invited to Separe', 'invite', {
    details: o.details,
    preheader: `${who} invited you to ${where}.`,
    heading: name ? `Join ${name}` : 'Join Separe',
    paragraphs: [`${who} invited you to ${where} as ${o.roleName}.`, `The invitation expires in ${hours(o.expiresInMs)}. If you already have an account with this email address, sign in to accept it.`],
    button: { label: 'Accept invitation', url: o.url },
    footer: 'If you were not expecting this invitation, you can ignore this email.',
  })
}

export function resetEmail(o: { to: string; url: string; expiresInMs: number; byAdmin?: boolean; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, 'Reset your Separe password', 'reset', {
    details: o.details,
    preheader: 'Use this link to choose a new password.',
    heading: 'Reset your password',
    paragraphs: [o.byAdmin ? 'An administrator created a password reset link for your account.' : 'Someone (hopefully you) asked to reset the password for this account.',
      `The link works once and expires in ${hours(o.expiresInMs)}. Resetting signs out all your other sessions.`],
    button: { label: 'Choose a new password', url: o.url },
    footer: 'If you did not ask for this, ignore this email: your password stays the same.',
  })
}

/**
 * TES-537: a sign-in link (src/auth/magic-link.ts). An account email: sensitive (the body is never kept in the email
 * log), no unsubscribe link. `device` is the browser that asked, so a person who did not ask can tell.
 */
export function magicLinkEmail(o: { to: string; url: string; expiresInMs: number; host: string; device?: string | null; details?: EmailDetail[] }): EmailMessage {
  const minutes = Math.round(o.expiresInMs / 60e3)
  return render(o.to, 'Sign in to Separe', 'magic-link', {
    details: o.details,
    preheader: `Your sign-in link for ${o.host}. It works once, for ${minutes} minutes.`,
    heading: 'Sign in to Separe',
    paragraphs: [`Use this link to sign in to ${o.host}${o.device ? `. It was asked for from ${o.device}` : ''}.`,
      `The link works once, for ${minutes} minutes, and only in the browser where you asked for it. If your account has two-factor authentication, you enter a code next.`],
    button: { label: 'Sign in', url: o.url },
    footer: 'If you did not ask for this, ignore this email: nobody can sign in with it from another browser.',
  })
}

/**
 * TES-582: the first sign-in with an organization's provider that does not vouch for the address (src/auth/sso/sign-in.ts).
 * Whoever started it may have typed somebody else's address at the provider, so the text says what opening it does.
 */
export function ssoConfirmEmail(o: { to: string; url: string; expiresInMs: number; host: string; organization: string; details?: EmailDetail[] }): EmailMessage {
  const minutes = Math.round(o.expiresInMs / 60e3)
  return render(o.to, `Confirm your address for ${o.organization} on Separe`, 'sso-confirm', {
    details: o.details,
    preheader: `Finish your sign-in on ${o.host}. The link works once, for ${minutes} minutes.`,
    heading: 'Confirm your email address',
    paragraphs: [`You signed in to ${o.organization} on ${o.host} with single sign-on for the first time. Confirm that this address is yours to finish. You are asked only once.`,
      `The link works once, for ${minutes} minutes, and only in the browser where you signed in.`],
    button: { label: 'Confirm my address', url: o.url },
    footer: `If you did not sign in, ignore this email: without the link, nobody gets in with your address. If it comes again, tell an administrator of ${o.organization}.`,
  })
}

/**
 * TES-537: a step-up confirmation link (src/auth/step-up.ts): it confirms a sensitive change in the Studio session that
 * asked for it. An account email: sensitive, no unsubscribe link; the link is never kept in the log.
 */
export function stepUpEmail(o: { to: string; url: string; expiresInMs: number; host: string; action: string; details?: EmailDetail[] }): EmailMessage {
  const minutes = Math.round(o.expiresInMs / 60e3)
  return render(o.to, 'Confirm it\'s you on Separe', 'step-up', {
    details: o.details,
    preheader: `Confirm a change on ${o.host}. The link works once, for ${minutes} minutes.`,
    heading: 'Confirm it\'s you',
    paragraphs: [`You asked to confirm a change on ${o.host}: ${o.action}.`,
      `The link works once, for ${minutes} minutes, and only in the browser and session where you asked for it. Afterwards you have five minutes to make the change.`],
    button: { label: 'Confirm it\'s me', url: o.url },
    footer: 'If you did not ask for this, ignore this email and check your sessions in Account › Sessions.',
  })
}

export function emailChangeEmail(o: { to: string; url: string; oldEmail: string; expiresInMs: number; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, 'Confirm your new email address', 'email-change', {
    details: o.details,
    preheader: 'Confirm the new email address for your Separe account.',
    heading: 'Confirm your new email address',
    paragraphs: [`You asked to change the email address of your Separe account from ${o.oldEmail} to ${o.to}.`, `The link expires in ${hours(o.expiresInMs)}.`],
    button: { label: 'Confirm email address', url: o.url },
    footer: 'If you did not ask for this, ignore this email and nothing changes.',
  })
}

export function emailChangeNoticeEmail(o: { to: string; newEmail: string; /** TES-530: Account › Sessions */ url?: string; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, 'Your Separe email address is changing', 'email-change-notice', {
    details: o.details,
    preheader: 'A change of your account email address was requested.',
    heading: 'Email change requested',
    paragraphs: [`Someone signed in to your Separe account asked to change its email address to ${o.newEmail}. The change only happens once the new address is confirmed.`,
      'If this was not you, change your password now and review your active sessions.'],
    ...(o.url ? { button: { label: 'Review your sessions', url: o.url } } : {}),
    footer: 'This notice was sent to the current address of the account.',
  })
}

export function securityNoticeEmail(o: { to: string; event: string; detail?: string; /** TES-530: Account › Sessions */ url?: string; /** TES-597: the button's label for another page */ buttonLabel?: string
  /** TES-597 (review): a paragraph with items that link somewhere (the tokens a recovery kept) */ more?: { paragraph: string; list: NonNullable<Layout['list']> }
  /** 2026-12-01: what to do if it was not the person (default: reset the password, contact the administrator) */ ifNotYou?: string; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, `Security notice: ${o.event}`, 'security-notice', {
    details: o.details,
    preheader: o.event,
    heading: o.event,
    paragraphs: [o.detail ?? 'This change was made to your Separe account.', ...(o.more ? [o.more.paragraph] : []), o.ifNotYou ?? 'If this was not you, reset your password and contact your administrator.'],
    ...(o.more?.list.length ? { list: o.more.list } : {}),
    ...(o.url ? { button: { label: o.buttonLabel ?? 'Review your sessions', url: o.url } } : {}),
    footer: 'You receive security notices about sign-ins and changes to your account. They cannot be turned off.',
  })
}

/**
 * TES-835: an administrator asks a person to turn on two-factor authentication (Send a reminder). `where` is the level
 * that asks (an organization, a project or the server); `deadline` the person's deadline when a policy requires it.
 */
export function twoFactorReminderEmail(o: { to: string; where: string; by: string | null; required: boolean; deadline: string | null; url: string; details?: EmailDetail[] }): EmailMessage {
  // "14 March 2027": English words in an English email, the day in UTC (the deadline is an instant).
  const due = o.deadline ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(o.deadline)) : null
  return render(o.to, o.required ? `Set up two-factor authentication${due ? ` by ${due}` : ''}` : 'Please set up two-factor authentication', 'two-factor-reminder', {
    details: o.details,
    preheader: o.required ? `${o.where} requires two-factor authentication.` : `${o.by ?? 'An administrator'} asks you to protect your account.`,
    heading: 'Set up two-factor authentication',
    paragraphs: [
      o.required
        ? `${o.where} requires two-factor authentication for your Separe account.${due ? ` Set it up by ${due} (UTC); after that day, signing in continues straight into the setup.` : ' Signing in continues straight into the setup.'}`
        : `${o.by ?? 'An administrator'} of ${o.where} asks you to turn on two-factor authentication for your Separe account.`,
      'It takes a minute: open Account › Security, scan a QR code with an authenticator app (1Password, Google Authenticator, Authy, Bitwarden) and save your recovery codes.',
    ],
    button: { label: 'Set up two-factor authentication', url: o.url },
    footer: `Sent by ${o.by ?? 'an administrator'} of ${o.where}. Reminders about account security cannot be turned off.`,
  })
}

/** TES-281: an email.send step of an automation (paragraphs from the text, separated by blank lines). */
export function automationEmail(o: { to: string; subject: string; heading: string; text: string; button?: { label: string; url: string }; project: string; automation: string; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  const paragraphs = o.text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).slice(0, 50)
  return render(o.to, o.subject, 'automation', {
    details: o.details,
    preheader: paragraphs[0]?.slice(0, 120) ?? o.subject,
    heading: o.heading,
    paragraphs,
    ...(o.button ? { button: o.button } : {}),
    footer: `Sent by the automation “${o.automation}” of ${o.project}.`,
    brand: o.brand,
  })
}

/**
 * The notifications module: activity a rule sends to an email channel (src/notifications/). One entry, or a burst as
 * a list. The footer names the rule and where an administrator changes it: the addresses are typed into a channel,
 * so there is no personal opt-out link.
 */
export function channelNotificationEmail(o: { to: string; title: string; text: string; url: string | null; list: { label: string; text: string; url: string | null }[]; more: number; rule: string; where: string; manageUrl: string; subtitle?: string | null; facts?: { label: string; value: string }[]; brand?: Brand; /** TES-819: a digest's own footer */ footer?: string | null }): EmailMessage {
  const paragraphs = [o.subtitle ?? '', o.text, ...(o.more > 0 ? [`And ${o.more} more.`] : [])].map((p) => p.trim()).filter(Boolean)
  return render(o.to, subjectOf(o.title.slice(0, 150)), 'notification-channel', {
    preheader: (o.text || o.title).slice(0, 120),
    heading: o.title,
    paragraphs,
    ...(o.list.length ? { list: o.list.map((i) => ({ label: i.label, text: i.text, url: i.url ?? '', action: 'Open in Separe' })) } : {}),
    ...(o.facts?.length ? { rows: o.facts } : {}),
    ...(o.url ? { button: { label: 'Open in Separe', url: o.url } } : {}),
    footer: o.footer || `Sent by the notification rule “${o.rule}” of ${o.where}. An administrator changes it in Notifications to channels.`,
    manage: { label: 'Notifications to channels', url: o.manageUrl },
    brand: o.brand,
  })
}

/** WS-N: a form submission notification (fields as a table; none when the form sets notify.includeData: false). */
export function formSubmissionEmail(o: { to: string; subject: string; formName: string; project: string; receivedAt: string; fields: { label: string; value: string }[]; url: string; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, o.subject, 'form.submitted', {
    details: o.details,
    preheader: `New submission: ${o.formName}`,
    heading: `New submission: ${o.formName}`,
    paragraphs: o.fields.length ? [] : ['Details are hidden for this form. Open Submissions to read it.'],
    rows: o.fields,
    button: { label: 'Open in Submissions', url: o.url },
    footer: `Received ${o.receivedAt} by ${o.project}.`,
    brand: o.brand,
  })
}

/** TES-486: Inbox submissions assigned to someone (a link only: never the submitted data). */
export function submissionAssignedEmail(o: { to: string; form: string; project: string; count: number; by: string | null; url: string; brand?: Brand; /** TES-530: Account › Notifications */ manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const what = o.count === 1 ? `a ${o.form} submission` : `${o.count} ${o.form} submissions`
  const subject = `Assigned to you: ${what} · ${o.project}`.replace(/[\r\n]+/g, ' ')
  return render(o.to, subject, 'submissions.assigned', {
    details: o.details,
    preheader: `${o.by ? `${o.by} assigned` : 'You were assigned'} ${what}`,
    heading: o.count === 1 ? `A ${o.form} submission is yours` : `${o.count} ${o.form} submissions are yours`,
    paragraphs: [`${o.by ? `${o.by} assigned` : 'Someone assigned'} ${what} in ${o.project} to you. Open Submissions to read ${o.count === 1 ? 'it' : 'them'} and reply.`],
    button: { label: 'Open in Submissions', url: o.url },
    footer: `You receive this because you were assigned work in ${o.project}.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off these emails') } : {}),
    brand: o.brand,
  })
}

/**
 * TES-521: a mention or a reply in a comment thread (docs/reference/emails.md conventions). No comment text: the
 * person reads it in the Studio. The subject names no document: every email:read holder sees subjects in the email
 * log. The body names it (`title`, of the `what` type): the recipient may read it, and the log shows bodies only to
 * readers of the source.
 */
export function commentEmail(o: { to: string; reason: 'mention' | 'reply'; by: string; what: string; title: string; project: string; url: string; /** Account › Notifications (and, 0.77, the unsubscribe link) */ manage: Manage; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  const thing = `“${o.title}” (${o.what})`
  const mention = o.reason === 'mention'
  const subject = `${mention ? 'Mention' : 'Reply'} from ${o.by} · ${o.project}`.replace(/[\r\n]+/g, ' ')
  return render(o.to, subject, mention ? 'comments.mention' : 'comments.reply', {
    details: o.details,
    preheader: `${o.by} ${mention ? 'mentioned you in a comment on' : 'replied in a comment thread on'} ${thing}`,
    heading: mention ? `${o.by} mentioned you` : `${o.by} replied`,
    paragraphs: [`${o.by} ${mention ? 'mentioned you in a comment on' : 'replied in a comment thread you are part of on'} ${thing} in ${o.project}.`, 'Open the comment to read it and reply.'],
    button: { label: 'Open the comment', url: o.url },
    footer: `You receive this because ${mention ? 'you were mentioned' : 'you wrote in this thread'} in ${o.project}.`,
    manage: manageOf(o.manage, mention ? 'Turn off mention emails' : 'Turn off reply emails'),
    brand: o.brand,
  })
}

/**
 * TES-482 (N3): someone mentioned the recipient in the text of a page (kind content.mention). Like commentEmail: the
 * subject names no document, the body does (the recipient may read it), and the text around the mention is not sent.
 */
export function mentionEmail(o: { to: string; by: string; what: string; title: string; project: string; url: string; manage: Manage; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  const thing = `“${o.title}” (${o.what})`
  return render(o.to, `Mention from ${o.by} · ${o.project}`.replace(/[\r\n]+/g, ' '), 'content.mention', {
    details: o.details,
    preheader: `${o.by} mentioned you in ${thing}`,
    heading: `${o.by} mentioned you`,
    paragraphs: [`${o.by} mentioned you in the text of ${thing} in ${o.project}.`, 'Open the page to read it: it opens where you are mentioned.'],
    button: { label: 'Open the page', url: o.url },
    footer: `You receive this because you were mentioned in ${o.project}.`,
    manage: manageOf(o.manage, 'Turn off page mention emails'),
    brand: o.brand,
  })
}

/**
 * TES-771: a notification of the Inbox (src/inbox/notify.ts): something waits in Needs you, a review request, a
 * reminder, an agent's question or goal report, a failed automation run, a document that entered a saved view. Like the
 * other item emails, the subject names the kind and the project, never a document; the body has the line (written for
 * this person: it names a document only when they may read it).
 */
export function inboxEmail(o: { to: string; kind: string; subject: string; heading: string; line: string; text?: string | null; project: string; url: string; button: string; footer: string; manage: Manage; manageLabel: string; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`${o.subject} · ${o.project}`), o.kind, {
    details: o.details,
    preheader: o.line.slice(0, 120),
    heading: o.heading,
    paragraphs: [o.line, ...(o.text ? [o.text] : [])],
    button: { label: o.button, url: o.url },
    footer: o.footer,
    manage: manageOf(o.manage, o.manageLabel),
    brand: o.brand,
  })
}

/**
 * TES-586: a note the person follows: it changed (`updated`, rapid edits grouped), someone commented on it (`comment`)
 * or one of its reminders is due (`reminder`). Kinds notes.updated (changes and comments) and notes.reminder. Like
 * commentEmail: the subject names no note, the body does (the log shows it only to people who may read the note).
 */
export function noteEmail(o: { to: string; kind: 'updated' | 'comment' | 'reminder'; by: string | null; title: string; project: string; url: string; excerpt?: string; count?: number; reminder?: string | null; manage: Manage; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  const thing = `“${o.title}”`
  const by = o.by ?? 'Someone'
  const edits = o.count && o.count > 1 ? ` (${o.count} saves)` : ''
  // The subject names no note: every email:read holder sees subjects in the email log (the body only readers of the note).
  const subject = o.kind === 'reminder' ? `Reminder on a note · ${o.project}` : o.kind === 'comment' ? `${by} commented on a note · ${o.project}` : `${by} updated a note · ${o.project}`
  const heading = o.kind === 'reminder' ? `Reminder: ${o.title}` : o.kind === 'comment' ? `${by} commented on a note` : `${by} updated a note`
  const lead = o.kind === 'reminder' ? `A reminder on the note ${thing} in ${o.project} is due${o.reminder ? `: ${o.reminder}` : '.'}`
    : o.kind === 'comment' ? `${by} commented on the note ${thing} in ${o.project}.` : `${by} changed the note ${thing} in ${o.project}${edits}.`
  return render(o.to, subject.replace(/[\r\n]+/g, ' '), o.kind === 'reminder' ? 'notes.reminder' : 'notes.updated', {
    details: o.details,
    preheader: lead,
    heading,
    paragraphs: [lead, ...(o.excerpt ? [`“${o.excerpt}”`] : []), 'Open the note to read it.'],
    button: { label: 'Open the note', url: o.url },
    footer: `You receive this because you subscribe to this note in ${o.project}. To stop, click Unfollow on the note.`,
    manage: manageOf(o.manage, o.kind === 'reminder' ? 'Turn off note reminder emails' : 'Turn off note emails'),
    brand: o.brand,
  })
}

/**
 * TES-585: a reply in a project discussion the recipient follows (discussions.reply), or a mention in one of its posts
 * (discussions.mention). Like commentEmail: the subject names no discussion, the body does (the recipient may read it),
 * and the post's text is not sent.
 */
export function discussionEmail(o: { to: string; reason: 'mention' | 'reply'; by: string; title: string; project: string; url: string; manage: Manage; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  const mention = o.reason === 'mention'
  const thing = `the discussion “${o.title}”`
  const subject = `${mention ? 'Mention' : 'New reply'} from ${o.by} · ${o.project}`.replace(/[\r\n]+/g, ' ')
  return render(o.to, subject, mention ? 'discussions.mention' : 'discussions.reply', {
    details: o.details,
    preheader: `${o.by} ${mention ? 'mentioned you in' : 'replied in'} ${thing}`,
    heading: mention ? `${o.by} mentioned you` : `${o.by} replied`,
    paragraphs: [`${o.by} ${mention ? 'mentioned you in' : 'replied in'} ${thing} in ${o.project}.`, 'Open the discussion to read it and reply.'],
    button: { label: 'Open the discussion', url: o.url },
    footer: `You receive this because ${mention ? 'you were mentioned' : 'you follow this discussion'} in ${o.project}.`,
    manage: manageOf(o.manage, mention ? 'Turn off discussion mention emails' : 'Turn off discussion reply emails'),
    brand: o.brand,
  })
}

/** WS-N: the test message of the email settings (Studio, API, MCP, CLI). */
export function testEmail(o: { to: string[]; project: string | null; provider: string; publicUrl: string; brand?: Brand; /** 0.22: `project` names an organization */ organization?: boolean; details?: EmailDetail[] }): EmailMessage {
  return { ...render(o.to[0] ?? '', `Test email from ${o.project ?? 'Separe'}`, 'test', {
    details: o.details,
    preheader: 'Your email settings work.',
    heading: 'Your email settings work',
    paragraphs: [`This test was sent ${o.project ? `for the ${o.organization ? 'organization' : 'project'} “${o.project}” ` : ''}through ${o.provider}.`, `If this arrived in the spam folder, check the SPF, DKIM and DMARC records of the sender domain (${o.project && !o.organization ? 'Settings › Email › Delivery → Domain check' : 'the domain check of the email settings'}).`],
    footer: `Sent from ${o.publicUrl}.`,
    brand: o.brand,
  }), to: o.to }
}

/** WS-K (0.10): an automation failure alert (settings.alerts of the automation). TES-530: links to the failed run. */
export function automationAlertEmail(o: { to: string; project: string; automation: string; failures: number; error: string; runId: string; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const times = o.failures === 1 ? 'Its last run failed.' : `Its last ${o.failures} runs failed in a row.`
  return render(o.to, subjectOf(`Automation failing: ${o.automation} · ${o.project}`), 'automation.alert', {
    details: o.details,
    preheader: `${o.automation}: ${o.error}`.slice(0, 120),
    heading: `“${o.automation}” is failing`,
    paragraphs: [`${times} Last error: ${o.error}`, 'You get this email once per failing streak: nothing more is sent until a run succeeds again. Acknowledge the alert in the Studio to tell your team you are on it.'],
    button: { label: 'Open the failed run', url: o.url },
    footer: `You receive this because the automation's alert settings in ${o.project} name you or your role.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off automation alerts') } : {}),
    brand: o.brand,
  })
}

/** TES-450: an automation was paused because the person who enabled it lost access (sent to project owners and admins). */
export function automationPausedEmail(o: { to: string; project: string; automation: string; reason: string; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Automation paused: ${o.automation} · ${o.project}`), 'automation.paused', {
    details: o.details,
    preheader: o.reason.slice(0, 120),
    heading: `“${o.automation}” is paused`,
    paragraphs: [o.reason, 'Its runs used a credential limited to that person\'s permissions, so it stopped. A project admin can review it and enable it again; the run-as credential is then bound to the admin who enables it.'],
    button: { label: 'Open the automation', url: o.url },
    footer: `You receive this because you are an owner or admin of ${o.project}.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off automation alerts') } : {}),
    brand: o.brand,
  })
}

/** TES-430: a server backup failed (sent to every instance admin once per failing streak). */
export function serverBackupFailedEmail(o: { to: string; error: string; url: string; server: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Server backup failed · ${hostOf(o.server)}`), 'backups.failed', {
    details: o.details,
    preheader: o.error.slice(0, 120),
    heading: 'The server backup failed',
    paragraphs: [`The last backup of ${o.server} did not finish: ${o.error}`, 'Nothing more is sent until a backup succeeds again. The backup history shows the error and what to do.'],
    button: { label: 'Open the backup history', url: o.url },
    footer: 'You receive this because you are an instance admin and failure emails are on in Server admin › Backups › Settings › Alerts.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off server alerts') } : {}),
  })
}

/** TES-450: an analytics alert fired or resolved, or a test of the alert channels (settings.analytics.alerts). */
export function analyticsAlertEmail(o: { to: string; project: string; projectId: string; kind: 'fired' | 'resolved' | 'test'; label: string; rule: string; measure: string; time: string; url: string; brand?: Brand; details?: EmailDetail[] }): EmailMessage {
  const subject = subjectOf(o.kind === 'test' ? `Test analytics alert · ${o.project}` : `${o.kind === 'fired' ? 'Analytics alert' : 'Analytics alert resolved'}: ${o.label} · ${o.project}`)
  const footer = `You receive this because the analytics alerts of ${o.project} name your address. An admin changes the addresses in Analytics › Settings › Alerts.`
  if (o.kind === 'test') {
    return render(o.to, subject, 'analytics.alert', {
      details: o.details,
      preheader: `A test of the analytics alerts of ${o.project}.`,
      heading: 'Test alert',
      paragraphs: [`This is a test notification for the analytics alerts of ${o.project} (${o.projectId}).`, 'Real alerts look like this one and link to the alert settings.'],
      button: { label: 'Open the alert settings', url: o.url },
      footer,
      brand: o.brand,
    })
  }
  return render(o.to, subject, 'analytics.alert', {
    details: o.details,
    preheader: `${o.label}: ${o.measure}`.slice(0, 120),
    heading: o.kind === 'fired' ? `“${o.label}” fired` : `“${o.label}” resolved`,
    paragraphs: [`${o.kind === 'fired' ? 'An analytics alert fired' : 'An analytics alert resolved'} in ${o.project} (${o.projectId}).`],
    rows: [{ label: 'Rule', value: `${o.label} (${o.rule})` }, { label: 'Measured', value: o.measure }, { label: 'Time', value: o.time }],
    button: { label: 'Open the alert settings', url: o.url },
    footer,
    brand: o.brand,
  })
}

// ------------------------------------------------------------------------------------------------ TES-530: new notices

/** The host of a URL (a server notice names the server by it), or the text itself. */
function hostOf(url: string): string { try { return new URL(url).host || url } catch { return url } }
const day = (iso: string) => iso.slice(0, 10)

/**
 * TES-694: an agent's call that acts outside projects waits for an administrator of the organization (`organization`)
 * or of the server (null), in Needs you of their Inbox. Like the approval of an
 * automation it never quotes what the call would do (its arguments can hold names, addresses or text): the subject
 * names the tool and where it waits, the body who asked and until when. TES-719: a call in a project (`project`) waits
 * in the project's Tasks, for the people who may decide it there.
 */
export function agentCallWaitingEmail(o: { to: string; organization: string | null; project?: string; agent: string; tool: string; expiresAt: string; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const where = o.project ?? o.organization ?? 'this server'
  return render(o.to, subjectOf(`Approval waiting: ${o.tool.slice(0, 80)} · ${(o.project ?? o.organization ?? 'Server admin').slice(0, 80)}`), 'tasks.approval.agent', {
    details: o.details,
    preheader: `“${o.tool}” waits for your decision.`,
    heading: 'An agent waits for your approval',
    paragraphs: [`${o.agent} asked to run “${o.tool}” in ${where}. A person has to approve this call, so nothing has happened yet.`,
      `Decide by ${utcMinute(o.expiresAt)}. After that the request expires and the agent has to ask again.`],
    button: { label: 'Open the Inbox', url: o.url },
    footer: o.project ? `You receive this because you may decide this request in ${o.project}.` : o.organization ? `You receive this because you administer ${o.organization}.` : 'You receive this because you administer this server.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off approval emails') } : {}),
    brand: o.brand,
  })
}

/**
 * TES-530: an automation's approval step waits for this person (an assignee, or an owner or admin when no assignee is a
 * member). The subject never has the task title (it often names the document, and the email log shows subjects); the
 * body has it only when `title` is given, for people who may read the run's document.
 */
export function approvalWaitingEmail(o: { to: string; project: string; automation: string; title: string | null; dueAt: string | null; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Approval waiting: ${o.automation.slice(0, 80)} · ${o.project}`), 'tasks.approval', {
    details: o.details,
    preheader: `“${o.automation}” waits for your decision.`,
    heading: 'An approval waits for you',
    paragraphs: [o.title ? `The automation “${o.automation}” in ${o.project} waits for your decision: ${o.title}` : `The automation “${o.automation}” in ${o.project} waits for your decision. Open the Inbox to see what it is about.`,
      o.dueAt ? `Decide by ${day(o.dueAt)} (UTC). After that the automation goes on as it was set up to.` : 'The automation waits until someone decides.'],
    button: { label: 'Open the Inbox', url: o.url },
    footer: `You receive this because the approval step names you or your role in ${o.project}, or nobody else may decide it.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off approval emails') } : {}),
    brand: o.brand,
  })
}

/** TES-530: a scheduled publish or unpublish (one document, or a release) failed; sent to the person who scheduled it. */
export function publishFailedEmail(o: { to: string; project: string; action: 'publish' | 'unpublish'; what: string; /** null: hidden (the recipient may not read the document) */ error: string | null; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Scheduled ${o.action} failed: ${o.what.slice(0, 80)} · ${o.project}`), 'publishing.failed', {
    details: o.details,
    preheader: (o.error ?? `The scheduled ${o.action} did not run.`).slice(0, 120),
    heading: `A scheduled ${o.action} failed`,
    paragraphs: [o.error ? `The scheduled ${o.action} of ${o.what} in ${o.project} did not run: ${o.error}` : `The scheduled ${o.action} of ${o.what} in ${o.project} did not run. The Studio shows why.`, `Nothing was ${o.action}ed. Fix the problem, then schedule it again or ${o.action} it now.`],
    button: { label: 'Open it in the Studio', url: o.url },
    footer: `You receive this because you scheduled it in ${o.project}.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off these emails') } : {}),
    brand: o.brand,
  })
}

/**
 * TES-551 (M2): an AI agent run the person started waits for an approval, failed, or finished with changes or proposals.
 * TES-551 (M6): `delegatedBy` names the agent above a delegated run that waits (its held call); `delegated` is the tree
 * of a top-level run that ended: how many runs it handed tasks to (proposals and writes count the whole tree) and the
 * ones that did not finish, each named with what happened.
 */
export function agentRunEmail(o: { to: string; project: string; agent: string; status: 'waiting' | 'failed' | 'succeeded' | 'timed_out'; /** the run's error message */ error: string | null; /** TES-932: it stopped at a limit and can be continued */ stopped?: boolean; proposals: number; writes: number; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[]
  delegatedBy?: string | null; delegated?: { runs: number; unfinished: { agent: string; what: string }[] } | null }): EmailMessage {
  const what = o.status === 'waiting' ? 'waits for an approval' : o.stopped ? 'stopped before it finished' : o.status === 'succeeded' ? 'finished' : o.status === 'timed_out' ? 'ran out of time' : 'failed'
  const done = [o.writes ? `${o.writes} change${o.writes === 1 ? '' : 's'}` : '', o.proposals ? `${o.proposals} proposal${o.proposals === 1 ? '' : 's'} to review` : ''].filter(Boolean).join(' and ')
  const tree = o.delegated?.runs ? `It handed ${o.delegated.runs} task${o.delegated.runs === 1 ? '' : 's'} to other agents${done ? '; the counts include their work' : ''}.${o.delegated.unfinished.length ? ` ${o.delegated.unfinished.length === 1 ? 'One' : o.delegated.unfinished.length} of them did not finish (below).` : ''}` : ''
  const details = [...(o.delegatedBy ? [{ label: 'Delegated by', value: `the ${o.delegatedBy} agent` }] : []), ...(o.delegated?.unfinished ?? []).map((u) => ({ label: u.agent, value: u.what })), ...(o.details ?? [])]
  return render(o.to, subjectOf(`${o.agent.slice(0, 60)} ${what} · ${o.project}`), 'agents.run', {
    details: details.length ? details : undefined,
    preheader: o.status === 'waiting' ? `${o.agent} needs a person before it goes on.` : (o.error ?? (done ? `${done}.` : `The run ${what}.`)).slice(0, 120),
    heading: o.status === 'waiting' ? 'An agent waits for your approval' : o.status === 'succeeded' ? 'An agent run finished' : 'An agent run stopped',
    paragraphs: [
      o.status === 'waiting' ? `The AI agent “${o.agent}” in ${o.project} holds a call that needs a person. Approve or reject it in the Inbox; the run goes on after the decision.`
        : o.status === 'succeeded' ? `The AI agent “${o.agent}” in ${o.project} finished the run you started${done ? `, with ${done}` : ''}.`
          : o.stopped ? `The AI agent “${o.agent}” in ${o.project} did not finish the run you started. ${o.error}.${done ? ` It left ${done}.` : ''}`
          : `The AI agent “${o.agent}” in ${o.project} stopped before it finished${o.error ? `: ${o.error}` : '.'}`,
      ...(o.delegatedBy ? [`It works on a task the “${o.delegatedBy}” agent handed it, and that run waits for it.`] : []),
      ...(tree ? [tree] : []),
      o.status === 'waiting' ? 'If nobody decides within 7 days, the run goes on without the call.' : o.stopped ? 'Continue it on the run page: it goes on where it stopped, with a fresh allowance, and does not repeat what is done.' : 'The run page shows each step, its cost and what it changed; a run can be undone there.',
    ],
    button: { label: o.status === 'waiting' ? 'Open the Inbox' : 'Open the run', url: o.url },
    footer: o.delegatedBy ? `You receive this because you started the agent run that handed it this task in ${o.project}.` : `You receive this because you started this agent run in ${o.project}.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off agent run emails') } : {}),
    brand: o.brand,
  })
}

/** TES-530: a token this person created (or their own personal token) expires within a week. */
export function tokenExpiringEmail(o: { to: string; label: string; what: string; place: string; expiresAt: string; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Token expires on ${day(o.expiresAt)}: ${o.label.slice(0, 60)} · ${o.place}`), 'tokens.expiring', {
    details: o.details,
    preheader: `${o.label} stops working on ${day(o.expiresAt)}.`,
    heading: 'A token expires soon',
    paragraphs: [`The ${o.what} “${o.label}” stops working on ${day(o.expiresAt)} (UTC). Whatever uses it then gets 401 errors.`,
      'If it is still needed, create a new token and replace the old one where it is used. If not, nothing needs to be done.'],
    button: { label: 'Open the tokens', url: o.url },
    footer: 'You receive this because you created the token. It is sent once per token.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off these emails') } : {}),
    brand: o.brand,
  })
}

/** TES-530: the disk of the server's data directory is almost full (the doctor's warning thresholds). */
export function diskLowEmail(o: { to: string; server: string; /** the machine whose disk it is (several can share one database) */ host: string; free: string; total: string; percent: string; path: string; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Disk almost full: ${o.free} left · ${o.host}`), 'server.disk', {
    details: o.details,
    preheader: `${o.free} free of ${o.total} (${o.percent}) on ${o.host}.`,
    heading: 'A server disk is almost full',
    paragraphs: [`The disk of the data directory on ${o.host} (${o.server}) has ${o.free} free of ${o.total} (${o.percent}).`, 'When it is full, uploads, backups and saving content stop working. Free space or grow the volume. Server admin › Database & storage shows what takes the space.'],
    rows: [{ label: 'Host', value: o.host }, { label: 'Directory', value: o.path }],
    button: { label: 'Open Server admin › Database & storage', url: o.url },
    footer: 'You receive this because you are an instance admin. It is sent once per host until the disk has room again.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off server alerts') } : {}),
  })
}

/**
 * A spike of failed sign-ins (src/security/alerts.ts): on the whole server, against one account (`account`), or against a
 * member of an organization (`organization` too). Counts only: no address a client came from. The subject names no
 * account (the server's log shows subjects).
 */
export function signInAlertEmail(o: { to: string; server: string; organization?: string | null; account?: string | null; failures: number; minutes: number; accounts: number; addresses: number; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`
  const counted = `${many(o.failures, 'failed sign-in')} in ${many(o.minutes, 'minute')}`
  const against = o.account ? `against ${o.organization ? 'the member' : 'the account'} ${o.account}` : `against ${many(o.accounts, 'account')}`
  const where = o.organization ?? o.server.replace(/^https?:\/\//, '')
  return render(o.to, subjectOf(`${counted}${o.account ? ' against one account' : ''} · ${where}`), o.organization ? 'organizations.signins' : 'server.signins', {
    details: o.details,
    preheader: `${counted} ${against}, from ${many(o.addresses, 'address', 'addresses')}.`,
    heading: o.account ? 'Many failed sign-ins against one account' : 'Many failed sign-ins on the server',
    paragraphs: [
      `There were ${counted} ${against}${o.organization ? ` of ${o.organization}` : ` on ${o.server}`}, from ${many(o.addresses, 'address', 'addresses')}. Attempts that were refused because of too many tries are counted too.`,
      o.account
        ? 'If it is not the person themselves, someone may be guessing the password. Ask the person whether they tried to sign in, and check that their account has two-factor authentication on.'
        : 'Someone may be guessing passwords. Look at the attempts, block the addresses they come from, and check that administrators have two-factor authentication on.',
    ],
    button: { label: 'Open the failed sign-ins', url: o.url },
    footer: `You receive this because you ${o.organization ? `administer ${o.organization}` : 'are an instance admin'}. The next notice about the same ${o.account ? 'account' : 'server'} comes after an hour at the earliest.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off these emails') } : {}),
  })
}

/** TES-530: an organization's storage or monthly API requests reached 90% of its quota. `quota` is "storage" or "monthly API request". */
export function quotaNearEmail(o: { to: string; organization: string; quota: string; used: string; limit: string; percent: string; effect: string; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const name = o.quota.charAt(0).toUpperCase() + o.quota.slice(1)
  return render(o.to, subjectOf(`${name} quota at ${o.percent} · ${o.organization}`), 'organizations.quota', {
    details: o.details,
    preheader: `${o.used} of ${o.limit} used.`,
    heading: `${o.organization} is near its ${o.quota} quota`,
    paragraphs: [`${o.organization} has used ${o.used} of ${o.limit} (${o.percent}) of its ${o.quota} quota.`, `At the limit, ${o.effect}. Ask the server administrator for a higher quota, or use less.`],
    button: { label: 'Open the organization usage', url: o.url },
    footer: `You receive this because you administer ${o.organization}. It is sent once until the usage drops below 80%.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off these emails') } : {}),
  })
}

/** TES-925: backups of the organization's policy failed or are late. `projects`: the first ones, `more`: how many are not listed. */
export function organizationBackupsEmail(o: { to: string; organization: string; projects: { name: string; status: 'failing' | 'late'; lastSuccess: string | null; error: string | null }[]; more: number; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const n = o.projects.length + o.more
  const what = `${n} ${n === 1 ? 'project' : 'projects'}`
  return render(o.to, subjectOf(`Backups of ${what} need attention · ${o.organization}`), 'organizations.backups', {
    details: o.details,
    preheader: o.projects.map((p) => p.name).join(', ').slice(0, 120),
    heading: `Backups of ${what} need attention`,
    paragraphs: [
      `The backup policy of ${o.organization} could not back up ${n === 1 ? 'this project' : 'these projects'}:`,
      ...o.projects.map((p) => `${p.name}: ${p.status === 'late' ? 'the backup is late' : `failed${p.error ? ` (${p.error.slice(0, 200)})` : ''}`}. ${p.lastSuccess ? `Last success ${p.lastSuccess}.` : 'No backup yet.'}`),
      ...(o.more ? [`And ${o.more} more.`] : []),
    ],
    button: { label: 'Open the backups', url: o.url },
    footer: `You receive this because you administer ${o.organization}. It is sent once per project until its backup succeeds again.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off these emails') } : {}),
  })
}

// ------------------------------------------------------------------------------------------------ TES-530 (0.77)

/** A whole date and time in UTC, for deadlines and certificates ("2026-11-24 10:00 UTC"). */

/**
 * TES-530: the daily digest: the day's notifications of the kinds a person put into it, grouped as items (each with its
 * own link). The subject names no project or document (several projects, and the server log shows subjects); each
 * item's text was built for this person (titles only of documents they may read).
 */
export function digestEmail(o: { to: string; server: string; /** shown as it is: the time in the person's zone */ since: string; items: { label: string; text: string; url: string }[]; more: number; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const total = o.items.length + o.more
  const n = `${total} notification${total === 1 ? '' : 's'}`
  return render(o.to, subjectOf(`Daily digest: ${n} · ${hostOf(o.server)}`), 'notifications.digest', {
    details: o.details,
    preheader: o.items.slice(0, 2).map((i) => i.text).join(' · ').slice(0, 120) || n,
    heading: 'Your daily digest',
    paragraphs: [`${n} since ${o.since}, in one email instead of one each.`, ...(o.more ? [`The ${o.more} older one${o.more === 1 ? ' is' : 's are'} not listed here: the Studio shows them all.`] : [])],
    // TES-819: the held notifications are the personal digest's one section (untitled: the heading says it).
    sections: [{ title: null, blocks: [{ kind: 'list', items: o.items }] }],
    button: { label: 'Open the Studio', url: o.url },
    footer: 'You receive this because you chose a daily digest in Account › Notifications.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off the digest') } : {}),
  })
}

/**
 * TES-819: a digest an administrator defined (the notifications module): its name, the period, then its sections, each
 * rendered for this recipient. The subject and preheader carry the digest's name, the place and counts only, never a
 * document title or submission data (the email log shows subjects to every email:read holder). `test`: the subject
 * starts with [Test] and there is no unsubscribe link (a test goes to the person who asked for it).
 */
export function definedDigestEmail(o: { to: string; name: string; place: string; period: string; sections: DigestSectionView[]; updates: number; url: string; brand?: Brand; manage?: Manage; test?: boolean; why: string; details?: EmailDetail[] }): EmailMessage {
  const shown = o.sections.length
  const what = o.updates ? `${o.updates} update${o.updates === 1 ? '' : 's'}` : `${shown} section${shown === 1 ? '' : 's'}`
  return render(o.to, subjectOf(`${o.test ? '[Test] ' : ''}${o.name.slice(0, 80)}: ${what} · ${o.place.slice(0, 80)}`), 'digest', {
    details: o.details,
    preheader: `${what} in ${o.place}, ${o.period}.`,
    heading: o.name,
    paragraphs: [`${o.place}, ${o.period}.`],
    sections: o.sections,
    button: { label: 'Open the Studio', url: o.url },
    footer: o.test ? 'A test of this digest, rendered with your access. Recipients get the same layout with what they may see.' : o.why,
    ...(o.manage && !o.test ? { manage: manageOf(o.manage, 'Unsubscribe from this digest') } : {}),
    brand: o.brand,
  })
}

/**
 * TES-530: a webhook has failed for 24 hours (once per failing streak, to the project's admins). The webhook's name is
 * only in the body (the email log shows subjects to every email:read holder); never its URL, headers or secret, and no
 * error text (it can quote the URL).
 */
export function webhookFailingEmail(o: { to: string; project: string; webhook: string; dataset: string; since: string; failures: number; lastStatus: number | null; disabled: boolean; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Webhook failing for a day · ${o.project}`), 'webhooks.failing', {
    details: o.details,
    preheader: `“${o.webhook}” has failed since ${utcMinute(o.since)}.`,
    heading: `“${o.webhook}” keeps failing`,
    paragraphs: [`The webhook “${o.webhook}” of ${o.project} (dataset ${o.dataset}) has failed since ${utcMinute(o.since)}: ${o.failures} attempt${o.failures === 1 ? '' : 's'} in a row${o.lastStatus ? `, the last one answered HTTP ${o.lastStatus}` : ''}.`,
      o.disabled ? 'Separe turned it off after 50 failures: its deliveries wait until someone fixes the receiver and switches it on again.' : 'Deliveries are retried for a while, then given up. The delivery log shows each attempt and its answer.',
      'Nothing more is sent about it until a delivery works again.'],
    button: { label: 'Open the deliveries', url: o.url },
    footer: `You receive this because you administer ${o.project}.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off webhook emails') } : {}),
    brand: o.brand,
  })
}

/** TES-530: one reminder a day before an approval times out (the "Approval waiting" rules: the title only for readers). */
export function approvalReminderEmail(o: { to: string; project: string; automation: string; title: string | null; dueAt: string; url: string; brand?: Brand; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Approval due tomorrow: ${o.automation.slice(0, 80)} · ${o.project}`), 'tasks.approval.reminder', {
    details: o.details,
    preheader: `“${o.automation}” times out at ${utcMinute(o.dueAt)}.`,
    heading: 'An approval times out tomorrow',
    paragraphs: [o.title ? `The automation “${o.automation}” in ${o.project} still waits for a decision: ${o.title}` : `The automation “${o.automation}” in ${o.project} still waits for a decision. Open the Inbox to see what it is about.`,
      `Decide by ${utcMinute(o.dueAt)}. After that the automation goes on as it was set up to. This is the only reminder.`],
    button: { label: 'Open the Inbox', url: o.url },
    footer: `You receive this because the approval step names you or your role in ${o.project}, or nobody else may decide it.`,
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off approval emails') } : {}),
    brand: o.brand,
  })
}

/** TES-775: an update through the updater finished: updated, rolled back, stopped before it changed anything, or failed. */
export function serverUpdateEmail(o: { to: string; server: string; outcome: 'updated' | 'rolled_back' | 'unchanged' | 'failed'; version: string; from: string | null; message: string; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const host = hostOf(o.server)
  const head = o.outcome === 'updated' ? `Separe was updated to ${o.version}` : o.outcome === 'rolled_back' ? `The update to Separe ${o.version} was rolled back` : o.outcome === 'unchanged' ? `The update to Separe ${o.version} did not start` : `The update to Separe ${o.version} failed`
  const next = o.outcome === 'updated' ? 'Server admin › Updates has the log of the update.' : o.outcome === 'failed' ? 'Someone must look at the server now: Server admin › Updates has the log and the next step.' : 'Server admin › Updates has the log and what to do next.'
  return render(o.to, subjectOf(`${head} · ${host}`), 'server.updates', {
    details: o.details,
    preheader: o.message.slice(0, 120),
    heading: head,
    paragraphs: [`${o.server}${o.from ? ` ran ${o.from}` : ''}. ${o.message}`, next],
    button: { label: 'Open Server admin › Updates', url: o.url },
    footer: 'You receive this because you are an instance admin and the server has the updater.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off server update emails') } : {}),
  })
}

/** The security fixes the email lists per release; the rest are a count. */
const MAX_FIXES = 8
/** TES-530: the update check found a newer Separe release with security fixes (once per release, to instance admins). */
export function securityReleaseEmail(o: { to: string; server: string; current: string; version: string; versions: string[]; /** what each release fixes, one plain line per entry */ fixes?: { version: string; fixes: string[] }[]; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const others = o.versions.filter((v) => v !== o.version)
  // The lines come from the release notes: shown as plain text (rows, never Markdown), a few per release.
  const sections = (o.fixes ?? []).filter((r) => r.fixes.length).slice(0, 5).map((r): DigestSectionView => ({
    title: `Fixed in ${r.version}`,
    blocks: [{ kind: 'list', items: r.fixes.slice(0, MAX_FIXES).map((f) => ({ label: '', text: f.replace(/`/g, ''), url: null })), ...(r.fixes.length > MAX_FIXES ? { more: r.fixes.length - MAX_FIXES } : {}) }],
  }))
  return render(o.to, subjectOf(`Security release: Separe ${o.version} · ${hostOf(o.server)}`), 'server.security', {
    details: o.details,
    preheader: `Separe ${o.version} fixes security issues; ${hostOf(o.server)} runs ${o.current}.`,
    heading: `Separe ${o.version} fixes security issues`,
    paragraphs: [`A newer release of Separe has security fixes. ${o.server} runs ${o.current}.`,
      ...(others.length ? [`Also with security fixes: ${others.join(', ')}.`] : []),
      'Server admin › Updates shows what changed and the steps to upgrade this installation.'],
    ...(sections.length ? { sections } : {}),
    button: { label: 'Open Server admin › Updates', url: o.url },
    footer: 'You receive this because you are an instance admin. It is sent once per release.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off security release emails') } : {}),
  })
}

/** TES-530: the site's TLS certificate expires within 14 days (install-script servers; Caddy renews it 30 days ahead). */
export function certificateExpiringEmail(o: { to: string; host: string; validTo: string; days: number; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  const when = o.days <= 0 ? 'has expired' : `expires in ${o.days} day${o.days === 1 ? '' : 's'}`
  return render(o.to, subjectOf(`Certificate ${when} · ${o.host}`), 'server.certificate', {
    details: o.details,
    preheader: `The certificate of ${o.host} ${when} (${utcMinute(o.validTo)}).`,
    heading: `The certificate ${when}`,
    paragraphs: [`The TLS certificate of ${o.host} ${o.days <= 0 ? 'expired' : 'is valid until'} ${utcMinute(o.validTo)}. Caddy renews it about 30 days before it expires, so renewing has failed.`,
      'Check that the site address still points at this server and that ports 80 and 443 are open, then look at the Caddy logs (docker compose logs caddy). Browsers refuse the site once the certificate has expired.'],
    rows: [{ label: 'Host', value: o.host }, { label: 'Valid until', value: utcMinute(o.validTo) }],
    button: { label: 'Open Server admin › Site address', url: o.url },
    footer: 'You receive this because you are an instance admin. It is sent once until the certificate is renewed.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off server alerts') } : {}),
  })
}

/** TES-530: the site address no longer resolves to the server's addresses (SEPARE_SERVER_IPS). */
export function domainMovedEmail(o: { to: string; host: string; machine: string; addresses: string[]; serverIps: string[]; url: string; manage?: Manage; details?: EmailDetail[] }): EmailMessage {
  return render(o.to, subjectOf(`Site address no longer points here · ${o.host}`), 'server.domain', {
    details: o.details,
    preheader: `${o.host} resolves to ${o.addresses.join(', ') || 'nothing'}, not to this server.`,
    heading: 'The site address no longer points at the server',
    paragraphs: [`${o.host} resolves to ${o.addresses.length ? o.addresses.join(', ') : 'no address at all'}, but this server (${o.machine}) has ${o.serverIps.join(', ')}. People and websites that use the address do not reach Separe, and the certificate cannot be renewed.`,
      'Fix the A and AAAA records at the DNS provider, or change the site address in Server admin › Site address if the server moved.'],
    rows: [{ label: 'Site address', value: o.host }, { label: 'It resolves to', value: o.addresses.join(', ') || 'nothing' }, { label: 'This server', value: o.serverIps.join(', ') }],
    button: { label: 'Open Server admin › Site address', url: o.url },
    footer: 'You receive this because you are an instance admin. It is sent once until the address points here again.',
    ...(o.manage ? { manage: manageOf(o.manage, 'Turn off server alerts') } : {}),
  })
}
