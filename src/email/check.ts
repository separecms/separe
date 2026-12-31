// TES-692: the connection check and the test email as named steps. Every check (the server's, an organization's and a
// project's transport; Check connection, a save with verify, a test email) answers the same list of steps, each
// { id, title, status: ok | warn | fail | skipped, message, hint? }, so the Studio shows a verdict that agrees with its
// evidence and agents report a step instead of parsing a transcript. Pure functions: the network calls are in
// src/email/instance.ts (verify) and src/email/mailer.ts (sends); this file turns what they saw into steps and
// translates SMTP and provider errors into one sentence with the next step.
import { SmtpError, type SmtpProgress, type SmtpStage } from './smtp.ts'

export type StepStatus = 'ok' | 'warn' | 'fail' | 'skipped'
export interface CheckStep { id: string; title: string; status: StepStatus; message: string; hint?: string }
/** The verdict of a list of steps: fail when one failed, warn when one warns, else ok (skipped steps do not count). */
export type CheckVerdict = 'ok' | 'warn' | 'fail'
export const verdictOf = (steps: CheckStep[]): CheckVerdict => (steps.some((s) => s.status === 'fail') ? 'fail' : steps.some((s) => s.status === 'warn') ? 'warn' : 'ok')

export const KIND_LABEL: Record<string, string> = {
  smtp: 'SMTP', capture: 'Dev inbox', log: 'Server log', resend: 'Resend', postmark: 'Postmark', ses: 'Amazon SES', mailgun: 'Mailgun', sendgrid: 'SendGrid', brevo: 'Brevo', memory: 'Memory (tests)',
}
const label = (kind: string) => KIND_LABEL[kind] ?? kind
const step = (id: string, title: string, status: StepStatus, message: string, hint?: string): CheckStep => ({ id, title, status, message, ...(hint ? { hint } : {}) })
const NOT_REACHED = 'Not checked: an earlier step failed.'
/** The domain of an address ("Acme <hello@acme.com>" → acme.com). */
export const domainOfAddress = (a: string | null | undefined): string | null => (a ? /@([^>\s@]+)>?\s*$/.exec(a)?.[1]?.toLowerCase() ?? null : null)
const bare = (a: string | null | undefined) => (a ? /<([^<>]+)>\s*$/.exec(a)?.[1] ?? a.trim() : null)
const cut = (s: string, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

// ------------------------------------------------------------------------------------------------ SMTP
export type SmtpSecurity = 'starttls' | 'tls' | 'none'
/**
 * TES-396 (0.42): what went wrong in words a first-run wizard can act on. port_blocked (the provider blocks outgoing
 * mail ports) and auth_failed (wrong user name or password) are the two that matter most; they need different fixes.
 */
export type EmailFailureCause = 'port_blocked' | 'auth_failed' | 'tls' | 'host_not_found' | 'connection_refused' | 'private_address' | 'rejected' | 'unreachable' | 'other'
const BLOCKED_TIP = 'Try port 2525 if your provider offers it, or an HTTP API provider (Resend, Postmark, Brevo, Mailgun, SendGrid, Amazon SES), which sends over HTTPS and is never blocked'

/** Explain an SMTP failure: what went wrong and the likely fix (wrong port/TLS combination, login, reachability). */
export function explainSmtpError(e: unknown, o: { host: string; port: number; security: SmtpSecurity }): { stage: string; cause: EmailFailureCause; message: string; hint: string; smtpCode: number | null } {
  const err = e as Error & { code?: string | number }
  const msg = String(err?.message ?? e)
  const code = typeof err?.code === 'string' ? err.code : ''
  const smtpCode = e instanceof SmtpError && err.code ? Number(err.code) : null
  const at = `${o.host}:${o.port}`
  const mismatch = (o.security === 'tls' && o.port !== 465) || (o.security !== 'tls' && o.port === 465)
  const portHint = 'Port 587 uses STARTTLS, port 465 TLS from the first byte, port 25 (and 1025 for Mailpit) usually a plain relay'
  // 0.22 (TES-333): organization transports connect through the SSRF guard (src/lib/outbound.ts guardedLookup).
  // A link-local address is refused on every level: allowing private networks does not help.
  if (code === 'private_address' && /link-local address \(cloud metadata\)/.test(msg)) return { stage: 'connect', cause: 'private_address', smtpCode, message: `The SMTP host ${o.host} resolves to a link-local address (cloud metadata)`, hint: 'Link-local addresses are never reachable. Use the address of a mail server' }
  if (code === 'private_address') return { stage: 'connect', cause: 'private_address', smtpCode, message: `The SMTP host ${o.host} resolves to a private, loopback or link-local address`, hint: 'Organization and project transports send through public mail servers. Self-hosted setups can allow private addresses with SEPARE_ALLOW_PRIVATE_NETWORK=1' }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') return { stage: 'connect', cause: 'host_not_found', smtpCode, message: `The SMTP host ${o.host} was not found`, hint: 'Check the host name (no scheme, no port), e.g. smtp.gmail.com, smtp.office365.com or smtp.mailgun.org' }
  if (code === 'ECONNREFUSED') return { stage: 'connect', cause: 'connection_refused', smtpCode, message: `Nothing accepts connections on ${at}`, hint: `Check the host and the port. ${portHint}` }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return { stage: 'connect', cause: 'port_blocked', smtpCode, message: `${o.host} cannot be reached from this server`, hint: `Check the host, and that the server may make outbound connections on this port (a firewall or the hosting provider may block it). ${BLOCKED_TIP}` }
  if (/^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID)$/.test(code)) {
    return { stage: 'tls', cause: 'tls', smtpCode, message: `The certificate of ${o.host} is not trusted: ${msg}`, hint: 'Use the host name the certificate is issued for (for example smtp.office365.com, not an IP address); a self-signed relay needs security "none" on a trusted network' }
  }
  if (/^ERR_SSL_|^EPROTO$/.test(code) || /wrong version number|packet length too long|unknown protocol|ssl3_get_record|tlsv1 alert|handshake/i.test(msg)) {
    return { stage: 'tls', cause: 'tls', smtpCode, message: `The TLS handshake with ${at} failed: ${msg}`, hint: o.security === 'tls' ? `The server does not speak TLS on port ${o.port}. Choose STARTTLS (port 587 or 25), or port 465 for TLS` : `TLS failed after STARTTLS. ${portHint}` }
  }
  if (/does not offer STARTTLS/.test(msg)) return { stage: 'tls', cause: 'tls', smtpCode, message: `${at} does not offer STARTTLS`, hint: o.port === 465 ? 'Port 465 expects TLS from the first byte: choose security "tls"' : 'Choose security "tls" with port 465, or "none" for a relay on a trusted network (localhost, a private network)' }
  if (/timeout/i.test(msg) || code === 'ETIMEDOUT') {
    return { stage: 'connect', cause: mismatch ? 'tls' : 'port_blocked', smtpCode, message: `${at} did not answer in time`, hint: mismatch
      ? `The port and the security do not match: ${portHint}. With security "${o.security}" try port ${o.security === 'tls' ? 465 : 587}`
      : `The port is probably blocked for outgoing mail: many providers block ports 25, 465 and 587 (DigitalOcean all three, Hetzner 25 and 465) until you ask. ${BLOCKED_TIP}` }
  }
  if (smtpCode === 535 || smtpCode === 534 || smtpCode === 530 || /AUTH .*failed/i.test(msg)) {
    return { stage: 'auth', cause: 'auth_failed', smtpCode, message: `The SMTP server refused the login: ${msg}`, hint: 'Check the username and password. Gmail and Google Workspace need an app password (with 2-Step Verification on); Microsoft 365 needs SMTP AUTH turned on for the mailbox; Mailgun uses the SMTP credentials of the domain, not the API key' }
  }
  if (/no supported AUTH mechanism/.test(msg)) return { stage: 'auth', cause: 'auth_failed', smtpCode, message: msg, hint: o.security === 'none' ? 'Many servers offer a login only after STARTTLS: choose security "starttls"' : 'The server offers no PLAIN or LOGIN login; leave the username empty for a relay that does not need one' }
  if (/SMTP greeting/.test(msg)) return { stage: 'connect', cause: 'rejected', smtpCode, message: msg, hint: 'The server refused the connection; it may not accept mail from this server\'s address' }
  if (/connection closed/i.test(msg)) return { stage: 'connect', cause: mismatch ? 'tls' : 'rejected', smtpCode, message: `${at} closed the connection: ${msg}`, hint: mismatch ? `The port and the security do not match: ${portHint}` : 'The server closed the connection; check the port and the security' }
  return { stage: 'smtp', cause: 'other', smtpCode, message: msg, hint: `Check the host, port and security. ${portHint}` }
}

/** What a failure after the login means (a test email): the server refused the sender, a recipient or the message. */
function explainSmtpSendError(e: unknown, stage: SmtpStage): { message: string; hint: string } {
  const msg = String((e as Error)?.message ?? e)
  if (stage === 'sender') return { message: `The server refused the sender: ${msg}`, hint: 'Send from an address the account may use: often the login address, or one on a domain the mail service verified' }
  if (stage === 'recipients') return { message: `The server refused the recipient: ${msg}`, hint: 'Check the address. A relay without a login often sends only to its own domains' }
  return { message: `The server refused the message: ${msg}`, hint: 'Its answer says why (content, size or a sending policy); the mail service\'s log has the details' }
}

const SMTP_STEPS: { id: Exclude<SmtpStage, 'done'>; title: string }[] = [
  { id: 'connect', title: 'Connection' }, { id: 'greeting', title: 'Greeting' }, { id: 'tls', title: 'Encryption' }, { id: 'auth', title: 'Login' },
  { id: 'sender', title: 'Sender' }, { id: 'recipients', title: 'Recipients' }, { id: 'message', title: 'Message' },
]
const isLoopback = (host: string) => { const h = host.toLowerCase().replace(/^\[|\]$/g, ''); return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h) }

export interface SmtpCheck {
  host: string; port: number; security: SmtpSecurity; user?: string | null
  /** The sender address (verify: named in the skipped Sender step). */
  from?: string | null
  /** The recipients of a test email. */
  to?: string[]
  /** A test email (Sender, Recipients and Message are real steps) or a connection check (they are not run). */
  send: boolean
  progress: SmtpProgress
  /** The error the conversation ended with. */
  error?: unknown
}

/** The steps of an SMTP conversation and, when it failed, the explained failure (the failing step's message and hint). */
export function smtpSteps(c: SmtpCheck): { steps: CheckStep[]; failure: { message: string; hint: string } | null } {
  const p = c.progress
  const failedAt = c.error !== undefined && p.stage !== 'done' ? p.stage : null
  const failure = failedAt === null ? null
    : failedAt === 'sender' || failedAt === 'recipients' || failedAt === 'message' ? explainSmtpSendError(c.error, failedAt)
    : (() => { const x = explainSmtpError(c.error, c); return { message: x.message, hint: x.hint } })()
  // Implicit TLS (port 465): the handshake comes before the greeting.
  const sequence = c.security === 'tls' ? [SMTP_STEPS[0], SMTP_STEPS[2], SMTP_STEPS[1], ...SMTP_STEPS.slice(3)] : SMTP_STEPS
  const order = c.send ? sequence : sequence.filter((s) => s.id !== 'recipients' && s.id !== 'message')
  const reached = failedAt === null ? Infinity : sequence.findIndex((s) => s.id === failedAt)
  const from = bare(c.from)
  const steps = order.map(({ id, title }): CheckStep => {
    const i = sequence.findIndex((s) => s.id === id)
    if (!c.send && id === 'sender') {
      return step(id, title, 'skipped', `Not checked: only a test email shows whether the server accepts ${from ?? 'the sender address'}.`)
    }
    if (i > reached) return step(id, title, 'skipped', NOT_REACHED)
    if (i === reached) return step(id, title, 'fail', failure!.message, failure!.hint)
    switch (id) {
      case 'connect': return step(id, title, 'ok', `Reached ${c.host}:${c.port}.`)
      case 'greeting': return step(id, title, 'ok', p.greeting ? `The server answered: ${cut(p.greeting, 100)}.` : 'The server answered.')
      case 'tls':
        if (p.encrypted) return step(id, title, 'ok', `Encrypted with ${p.tls ?? 'TLS'}${c.security === 'tls' ? '' : ' (STARTTLS)'}.`)
        if (isLoopback(c.host)) return step(id, title, 'skipped', 'Not encrypted: a relay on this machine needs no encryption.')
        return step(id, title, 'warn', 'Not encrypted: the login and every email cross the network in clear text.', 'Choose STARTTLS (port 587) or TLS (port 465) when the server offers it; keep None only for a relay on a network you trust')
      case 'auth': return p.auth
        ? step(id, title, 'ok', `Logged in${c.user ? ` as ${c.user}` : ''} with AUTH ${p.auth}.`)
        : step(id, title, 'skipped', 'No login: the server takes mail without one.')
      case 'sender': return step(id, title, 'ok', `The server accepted the sender${from ? ` ${from}` : ''}.`)
      case 'recipients': return step(id, title, 'ok', `The server accepted ${c.to?.length ? c.to.join(', ') : 'the recipients'}.`)
      default: return step(id, title, 'ok', p.reply ? `The server took the message: ${cut(p.reply, 120)}.` : 'The server took the message.')
    }
  })
  return { steps, failure }
}

// ------------------------------------------------------------------------------------------------ API providers
const keyWord = (kind: string) => (kind === 'postmark' ? 'server token' : kind === 'ses' ? 'access key' : 'API key')
const keyTitle = (kind: string) => (kind === 'postmark' ? 'Server token' : kind === 'ses' ? 'Access key' : 'API key')
const parse = (text: string): any => { try { return JSON.parse(text) } catch { return null } }
/** The provider's own words from an error body. */
const providerMessage = (text: string): string => {
  const d = parse(text)
  const m = d?.message ?? d?.Message ?? d?.errors?.[0]?.message ?? d?.error?.message ?? (typeof d?.error === 'string' ? d.error : null)
  return cut(String(m ?? text ?? '').trim() || 'no details', 300)
}

/** Which step a provider's refusal belongs to, in one sentence with the next step. Unknown answers keep the provider's message. */
export interface ProviderFailure { step: 'connect' | 'key' | 'access' | 'sender' | 'recipients' | 'message'; message: string; hint: string; cause: EmailFailureCause }
export interface ProviderContext { /** TES-732: when the provider last accepted an email from this sender's domain through this transport (the email log). */ provenAt?: string | null; from?: string | null; mailgun?: { domain: string | null; region: 'us' | 'eu' }; ses?: { region: string } }

export function translateProviderError(kind: string, status: number, text: string, ctx: ProviderContext = {}, phase: 'verify' | 'send' = 'verify'): ProviderFailure {
  const L = label(kind)
  const said = providerMessage(text)
  const d = parse(text)
  const domain = domainOfAddress(ctx.from)
  const auth = status === 401 || status === 403
  const key = (message: string, hint: string): ProviderFailure => ({ step: 'key', message, hint, cause: 'auth_failed' })
  const sender = (message: string, hint: string): ProviderFailure => ({ step: 'sender', message, hint, cause: 'rejected' })
  switch (kind) {
    case 'resend':
      if (/domain is not verified|not verified/i.test(said)) return sender(`${domain ?? 'The sender domain'} is not verified with Resend.`, 'Add the domain at resend.com/domains, add the DNS records Resend lists, and verify it')
      if (/only send testing emails to your own email/i.test(said)) return { step: 'recipients', message: 'Without a verified domain, Resend sends only to the address of your Resend account.', hint: 'Verify a domain at resend.com/domains and send from an address on it', cause: 'rejected' }
      if (auth || /api key is invalid|invalid_api_key|missing_api_key/i.test(said)) return key('Resend refused the API key: it is not valid.', 'Copy the key again from resend.com → API Keys (it starts with re_)')
      break
    case 'postmark': {
      const code = Number(d?.ErrorCode)
      if (code === 10 || auth) return key('Postmark refused the server token.', 'Use a server API token (Servers → your server → API Tokens), not the account token')
      if (code === 400 || /sender signature/i.test(said)) return sender(`${bare(ctx.from) ?? 'The sender'} is not a confirmed sender signature or domain in Postmark.`, 'Postmark → Sender Signatures: add and confirm the address, or verify its domain')
      if (code === 412) return { step: 'recipients', message: `Postmark refused the recipient: ${said}`, hint: 'While Postmark reviews a new account, it sends only to addresses on the sender\'s domain', cause: 'rejected' }
      break
    }
    case 'ses': {
      const region = ctx.ses?.region ?? 'the region'
      if (/SignatureDoesNotMatch|signature we calculated does not match/i.test(text)) return key('The secret access key does not match the access key id.', 'Copy the secret again (AWS shows it only when the key is created), or create a new access key')
      if (/InvalidClientTokenId|UnrecognizedClient|security token included in the request is invalid/i.test(text)) return key('Amazon SES does not know this access key id.', 'Check the access key id, and that the key is active in IAM')
      if (/AccessDenied|not authorized to perform/i.test(text)) return { step: phase === 'verify' ? 'access' : 'key', message: `The access key may not ${phase === 'verify' ? 'read the SES account (ses:GetAccount)' : 'send (ses:SendEmail)'}.`, hint: 'Add ses:SendEmail and ses:GetAccount to the IAM user\'s policy', cause: 'auth_failed' }
      if (/not verified|MessageRejected/i.test(text)) return sender(`Amazon SES refused it: ${said}`, `Verify the sender domain in the SES console of ${region}; while the account is in the sandbox, verify each recipient too`)
      if (auth) return key(`Amazon SES refused the access key: ${said}`, 'Check the access key id, the secret and the region')
      break
    }
    case 'mailgun': {
      const md = ctx.mailgun?.domain ?? domain ?? 'the domain'
      const region = (ctx.mailgun?.region ?? 'us').toUpperCase()
      if (status === 404) return sender(`Mailgun does not know ${md} in the ${region} region.`, `Check the sending domain, and the region: a domain created in the ${region === 'EU' ? 'US' : 'EU'} region needs that region here`)
      if (auth) return key('Mailgun refused the API key.', 'Use the account\'s private API key or a sending key of this domain, and check the region: EU domains need the EU region')
      if (/not allowed to send|authorized recipients|sandbox/i.test(said)) return { step: 'recipients', message: `Mailgun refused the recipient: ${said}`, hint: 'A sandbox domain sends only to authorized recipients: add them in Mailgun, or send from your own domain', cause: 'rejected' }
      break
    }
    case 'sendgrid':
      if (/sender identity|from address does not match/i.test(said)) return sender(`${bare(ctx.from) ?? 'The sender'} is not a verified sender in SendGrid.`, 'SendGrid → Settings → Sender Authentication: verify the address or authenticate the domain')
      if (status === 403 || /permission|scope/i.test(said)) return { step: 'access', message: 'The key may not send mail: it lacks the Mail Send permission.', hint: 'SendGrid → Settings → API Keys: give the key Mail Send access, or create one with it', cause: 'auth_failed' }
      if (auth) return key('SendGrid refused the API key.', 'SendGrid → Settings → API Keys: create a key with Mail Send access (it starts with SG.)')
      break
    case 'brevo':
      if (/unrecogni[sz]ed IP|IP address/i.test(said)) return key('Brevo refused this server\'s IP address.', 'Brevo → Security → Authorised IPs: add this server\'s address, or turn the IP restriction off')
      if (/sender/i.test(said) && status < 500) return sender(`Brevo refused the sender: ${said}`, 'Brevo → Senders, domains & dedicated IPs: add and verify the sender or its domain')
      if (auth) return key('Brevo does not know this API key.', 'SMTP & API → API Keys: use an API key (xkeysib-…), not the SMTP key')
      break
  }
  if (auth) return key(`${L} refused the ${keyWord(kind)}: ${said}`, `Check the ${keyWord(kind)}`)
  if (status === 429) return { step: 'message', message: `${L} is limiting the rate of requests.`, hint: 'Wait a minute and try again', cause: 'rejected' }
  if (status >= 500) return { step: phase === 'verify' ? 'key' : 'message', message: `${L} had a temporary error (${status}): ${said}`, hint: 'Try again in a few minutes; the provider\'s status page says whether it is down', cause: 'unreachable' }
  return { step: phase === 'verify' ? 'key' : 'message', message: `${L} answered ${status}: ${said}`, hint: phase === 'verify' ? 'The provider refused the check; its answer is in details.response' : 'The provider refused the message; its answer says why', cause: 'rejected' }
}

/** A provider that could not be reached (DNS, proxy, firewall). */
export const unreachable = (kind: string, error: string): ProviderFailure => ({ step: 'connect', message: `${label(kind)} could not be reached: ${error}`, hint: 'Check that this server can make outbound HTTPS requests (a proxy or firewall may block them)', cause: 'unreachable' })

/** Order the provider steps and fill the ones after a failure. */
function providerOrder(kind: string, known: Partial<Record<ProviderFailure['step'], CheckStep>>, failed: ProviderFailure | null, ids: ProviderFailure['step'][]): CheckStep[] {
  const titles: Record<ProviderFailure['step'], string> = { connect: 'Connection', key: keyTitle(kind), access: 'Permissions', sender: 'Sender', recipients: 'Recipients', message: 'Message' }
  const all = failed && !ids.includes(failed.step) ? [failed.step, ...ids] : ids
  const sorted = (['connect', 'key', 'access', 'sender', 'recipients', 'message'] as const).filter((x) => all.includes(x))
  let after = false
  return sorted.map((id) => {
    if (failed && id === failed.step) { after = true; return step(id, titles[id], 'fail', failed.message, failed.hint) }
    if (after) return step(id, titles[id], 'skipped', NOT_REACHED)
    return known[id] ?? step(id, titles[id], 'ok', `${label(kind)} accepted it.`)
  })
}

export interface ProviderVerify { steps: CheckStep[]; failure: ProviderFailure | null; summary: string }

/**
 * The steps of a provider's connection check from its answer to the one read-only call (src/email/instance.ts
 * providerCheck). A 2xx proves the key; what the answer says beyond that (the key's permissions, the account's state,
 * the From domain) becomes its own step. Otherwise the Sender step is skipped: a test email proves it.
 */
export function providerVerifySteps(kind: string, res: { status: number; text: string } | { error: string }, ctx: ProviderContext = {}): ProviderVerify {
  const L = label(kind)
  const domain = domainOfAddress(ctx.from)
  // TES-732: where the provider cannot be asked about the sender, an email it accepted from the domain proves it.
  const proveWithTest = (why = 'Not checked without sending') => ctx.provenAt
    ? step('sender', 'Sender', 'ok', `${L} accepted an email from ${domain ?? 'this sender'} on ${ctx.provenAt.slice(0, 10)} (the email log).`)
    : step('sender', 'Sender', 'skipped', `${why}: a test email proves that ${L} accepts ${domain ?? 'the sender domain'}.`)
  const keyOk = step('key', keyTitle(kind), 'ok', `${L} accepted the ${keyWord(kind)}.`)
  const fail = (f: ProviderFailure): ProviderVerify => ({ steps: providerOrder(kind, { key: keyOk }, f, f.step === 'connect' ? ['connect', 'key', 'sender'] : ['key', 'sender']), failure: f, summary: f.message })
  if ('error' in res) return fail(unreachable(kind, res.error))
  const d = parse(res.text)
  const ok = res.status >= 200 && res.status < 300
  const steps: CheckStep[] = [keyOk]
  // Resend: a sending-only key is a valid key; it may not list the domains (401 restricted_api_key).
  if (kind === 'resend' && res.status === 401 && /restricted_api_key/.test(res.text)) {
    steps.push(step('access', 'Permissions', 'ok', 'A sending-only key: enough to send; the domain list cannot be read with it.'), proveWithTest('Not checked: a sending-only key cannot read the domains'))
    return { steps, failure: null, summary: `${L} accepted the API key (a sending-only key).` }
  }
  // SES: a key that may send but not read the account (ses:GetAccount) is valid too.
  if (kind === 'ses' && res.status === 403 && /AccessDenied|not authorized to perform/i.test(res.text)) {
    steps.push(step('access', 'Permissions', 'warn', 'The key may not read the SES account (ses:GetAccount), so its sending limits are unknown.', 'Add ses:GetAccount to the IAM user\'s policy, or send a test email to prove the key may send'), proveWithTest())
    return { steps, failure: null, summary: `${L} accepted the access key; it may not read the account.` }
  }
  if (!ok) return fail(translateProviderError(kind, res.status, res.text, ctx, 'verify'))
  switch (kind) {
    case 'resend': {
      steps.push(step('access', 'Permissions', 'ok', 'Full access: the key can send and read the domains.'))
      const list: { name?: string; status?: string }[] = Array.isArray(d?.data) ? d.data : []
      const found = domain ? list.find((x) => String(x.name ?? '').toLowerCase() === domain) : undefined
      if (!domain) steps.push(step('sender', 'Sender', 'skipped', 'No From address to check.'))
      else if (domain === 'resend.dev') steps.push(step('sender', 'Sender', 'warn', 'resend.dev is Resend\'s test domain: it sends only to the address of your Resend account.', 'Verify your own domain at resend.com/domains and send from an address on it'))
      else if (found?.status === 'verified') steps.push(step('sender', 'Sender', 'ok', `${domain} is verified with Resend.`))
      else if (found) steps.push(step('sender', 'Sender', 'warn', `${domain} is not verified with Resend yet (${found.status ?? 'unknown'}): Resend refuses emails from it until it is.`, 'Add the DNS records Resend lists at resend.com/domains, then verify the domain there'))
      else steps.push(step('sender', 'Sender', 'warn', `${domain} is not a domain of this Resend account: Resend refuses emails from it.`, `Add ${domain} at resend.com/domains and verify it, or send from a domain that is verified`))
      break
    }
    case 'postmark': {
      if (d?.DeliveryType === 'Sandbox') steps.push(step('access', 'Delivery', 'warn', 'This Postmark server is in sandbox mode: it accepts emails and delivers none.', 'Use the token of a live server, or switch this server to live in Postmark'))
      else if (d?.DeliveryType === 'Live') steps.push(step('access', 'Delivery', 'ok', 'A live server: its emails are delivered.'))
      steps.push(proveWithTest())
      break
    }
    case 'ses': {
      const region = ctx.ses?.region ?? ''
      if (d?.SendingEnabled === false) {
        const f: ProviderFailure = { step: 'access', message: `Sending is paused for this SES account${region ? ` in ${region}` : ''}.`, hint: 'Amazon SES pauses sending after too many bounces or complaints: see the account dashboard in the SES console', cause: 'rejected' }
        return { steps: providerOrder(kind, { key: keyOk }, f, ['key', 'access', 'sender']), failure: f, summary: f.message }
      }
      if (d?.ProductionAccessEnabled === false) steps.push(step('access', 'Account', 'warn', `The account is in the SES sandbox${region ? ` in ${region}` : ''}: it sends only to addresses verified in SES, at most 200 a day.`, 'Request production access in the SES console (Account dashboard)'))
      else if (d?.ProductionAccessEnabled === true) steps.push(step('access', 'Account', 'ok', `Production access${region ? ` in ${region}` : ''}: it sends to any address${d?.SendQuota?.Max24HourSend ? `, up to ${d.SendQuota.Max24HourSend} a day` : ''}.`))
      steps.push(proveWithTest())
      break
    }
    case 'mailgun': {
      const dom = d?.domain ?? {}
      const name = String(dom.name ?? ctx.mailgun?.domain ?? '')
      if (dom.type === 'sandbox' || /^sandbox/i.test(name)) steps.push(step('sender', 'Sender', 'warn', `${name} is a Mailgun sandbox domain: it sends only to authorized recipients.`, 'Add your own domain in Mailgun → Sending → Domains, or add the recipients as authorized recipients'))
      else if (dom.state === 'active') steps.push(step('sender', 'Sender', 'ok', `${name} is active in Mailgun.`))
      else if (dom.state === 'disabled') {
        const f: ProviderFailure = { step: 'sender', message: `Mailgun disabled ${name}: it sends nothing from it.`, hint: 'Mailgun → Sending → Domains: see why the domain is disabled, or contact Mailgun support', cause: 'rejected' }
        return { steps: providerOrder(kind, { key: keyOk }, f, ['key', 'sender']), failure: f, summary: f.message }
      } else if (dom.state) steps.push(step('sender', 'Sender', 'warn', `${name} is not verified in Mailgun yet (${dom.state}): emails from it are refused until its DNS records check out.`, `Mailgun → Sending → Domains → ${name}: add the DNS records, then verify them`))
      else steps.push(proveWithTest())
      break
    }
    case 'sendgrid': {
      const scopes: string[] = Array.isArray(d?.scopes) ? d.scopes : []
      if (scopes.length && !scopes.includes('mail.send')) {
        const f: ProviderFailure = { step: 'access', message: 'The key may not send mail: it lacks the Mail Send permission.', hint: 'SendGrid → Settings → API Keys: give the key Mail Send access, or create one with it', cause: 'auth_failed' }
        return { steps: providerOrder(kind, { key: keyOk }, f, ['key', 'access', 'sender']), failure: f, summary: f.message }
      }
      if (scopes.length) steps.push(step('access', 'Permissions', 'ok', 'The key may send mail (Mail Send).'))
      steps.push(proveWithTest())
      break
    }
    default: steps.push(proveWithTest())
  }
  const warn = steps.find((s) => s.status === 'warn')
  return { steps, failure: null, summary: `${L} accepted the ${keyWord(kind)}.${warn ? ` ${warn.message}` : ''}` }
}

/** The steps of a test email through a provider: the key, the sender and the message, from the provider's answer. */
export function providerSendSteps(kind: string, r: { ok: boolean; status?: number; response?: string; error?: string; id?: string | null; message?: string; hint?: string }, ctx: ProviderContext = {}): CheckStep[] {
  const L = label(kind)
  const from = bare(ctx.from)
  const known: Partial<Record<ProviderFailure['step'], CheckStep>> = {
    key: step('key', keyTitle(kind), 'ok', `${L} accepted the ${keyWord(kind)}.`),
    sender: step('sender', 'Sender', 'ok', `${L} accepted the sender${from ? ` ${from}` : ''}.`),
    message: step('message', 'Message', 'ok', `${L} accepted the message${r.id ? ` (${cut(r.id, 80)})` : ''}. Check the inbox, and the spam folder.`),
  }
  if (r.ok) return providerOrder(kind, known, null, ['key', 'sender', 'message'])
  const f = r.status ? translateProviderError(kind, r.status, r.response ?? '', ctx, 'send')
    : r.error ? unreachable(kind, r.error)
    : { step: 'message' as const, message: r.message ?? `${L} did not take the message.`, hint: r.hint ?? 'Send the test again', cause: 'other' as const }
  return providerOrder(kind, known, f, ['key', 'sender', 'message'])
}

// ------------------------------------------------------------------------------------------------ local transports
/** The dev inbox and the server log: one step, nothing to connect to. */
export function localSteps(kind: string, phase: 'verify' | 'send' = 'verify'): CheckStep[] {
  if (kind === 'capture') return [step('local', 'Dev inbox', 'ok', phase === 'verify' ? 'Nothing to connect to: emails stay on this server, in the dev inbox.' : 'Kept in the dev inbox: nothing was delivered.')]
  if (kind === 'memory') return [step('local', 'Memory', 'ok', 'Kept in memory (tests): nothing was delivered.')]
  return [step('local', 'Server log', 'ok', phase === 'verify' ? 'Nothing to connect to: emails are printed to the server log, not delivered.' : 'Printed to the server log: nothing was delivered.')]
}

/** One step for a send that never reached a transport (missing settings, a suppressed address, a suspended organization). */
export const notSentStep = (e: { code?: string; message: string; hint?: string }): CheckStep =>
  e.code === 'email_suppressed' ? step('recipients', 'Recipients', 'fail', e.message, e.hint) : step('settings', 'Settings', 'fail', e.message, e.hint)
