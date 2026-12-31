// WS-N: the email pipeline (`emailService(app)`). Every message goes through send(): resolve the transport (project
// settings or the instance transport), suppression list, sandbox, a row in the email log (which is also the durable
// outbox), one immediate attempt, retries with backoff by the worker, delivery events.
// 0.17: the API providers, delivery events, suppressions and the domain check are the `email` module (src/modules.ts);
// SMTP, the dev inbox, the log, sandbox and branding are core.
import { emailBrandFallback } from '../branding/brand.ts' // TES-830
import { isIP } from 'node:net'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, randomSecret, sha256 } from '../lib/ids.ts'
import { decryptSecret, isEncrypted } from '../lib/secrets.ts'
import { guardedLookup, linkLocalGuardedLookup, allowPrivateNetwork, isPrivateAddress } from '../lib/outbound.ts'
import {
  type EmailMessage, type EmailTransport, type Mailer, type MailMeta, type SendResult, type SendProgress, EmailSendError, isEmail, recipientsOf, deliversVia, MAX_EMAIL_RECIPIENTS,
  CaptureTransport, LogTransport, SmtpTransport, ResendTransport, PostmarkTransport, SesTransport, MailgunTransport, SendgridTransport, BrevoTransport, testApiUrl, emailLogLine,
} from './mailer.ts'
import { localSteps, notSentStep, providerSendSteps, smtpSteps, type CheckStep, type SmtpSecurity } from './check.ts' // TES-692
import { newSmtpProgress } from './smtp.ts'
import { EmailStore, LEASE_MS, senderProvenAt, type MessageRow, type MessageStatus, type MessageError, type MessageFilter } from './store.ts'
import {
  type EmailSettings, withDefaults, applyPatch, describeSecrets, missingFor, maskAddress, EVENT_PROVIDERS, SECRET_KEYS,
} from './settings.ts'
import { sealSecrets, type StoredSecrets } from '../lib/secrets.ts'
import { parseProviderEvents, denied, type EventRequest } from './events.ts'
import { checkDomain, domainOf, type DomainCheck } from './domain.ts'
import { testEmail, type Brand } from './templates.ts'
import { accountDetails } from './details.ts' // 2026-12-01
import { emailDeliveryStatus, outcomeFromRow, type EmailDeliveryStatus } from './status.ts'
import { bareHost, isLinkLocalHost } from './provider-settings.ts'
import { organizationTransport, transportSummary } from './organization.ts'
import type { TransportLevel } from './store.ts'
import { KIND_LABEL, defaultSettings, linkLocalHostError, verifyLocal, verifyProvider, verifySmtp, type InstanceEmailSettings, type InstanceKind, type VerifyResult } from './instance.ts'
import { isObj } from '../lib/json.ts'
import { escapeHtml } from '../lib/text.ts'
import { redactBody, redactUnsubscribeLinks } from './redact.ts' // TES-530; TES-537: secret links

/** Retry delays after the 1st, 2nd … failed attempt; after the last one the message fails. */
const ACCOUNT_SOURCES = new Set(['account', 'invite'])
/** TES-537: the template tag of sign-in link emails (src/email/templates.ts magicLinkEmail). */
export const SIGN_IN_LINK_TAG = 'magic-link'
/**
 * TES-537: emails whose link signs in or confirms a person (sign-in and step-up links). They are never kept in clear
 * text: the row holds a copy with the link redacted from the start, the real message goes to the transport from
 * memory, and a failed send is not retried (a fresh link is asked for instead).
 */
export const SECRET_LINK_TAGS: ReadonlySet<string> = new Set([SIGN_IN_LINK_TAG, 'step-up', 'sso-confirm'])
const secretLink = (tag: string | null | undefined) => !!tag && SECRET_LINK_TAGS.has(tag)

interface SendInput {
  /** null = instance mail (account emails). */
  projectId: string | null
  /** automation | form | alert | analytics | invite | account | test | plugin | resend */
  source: string
  /** Link back to the origin: { automationId, runId, stepId } | { dataset, type, documentId } | … */
  ref?: Record<string, unknown>
  message: EmailMessage
  /** Unique per project: a repeated send returns the first message (a failed one is queued again). */
  idempotencyKey?: string
  /** Account mail with bearer links: instance transport, no suppression, no sandbox, no stored body. */
  sensitive?: boolean
  /** Leave the first attempt to the worker (default: try now). */
  defer?: boolean
  /** 0.22 (TES-333): instance mail of an organization (its invitations): sent through the organization's transport when it has one. */
  organizationId?: string | null
}
interface SendOutcome {
  id: string
  status: MessageStatus
  to: string[]
  provider: string
  providerMessageId?: string | null
  error?: MessageError | null
  /** True when the idempotency key matched an earlier message. */
  duplicate?: boolean
  transcript?: string[] | null
}

/** What a send resolves to: the transport and the envelope settings. */
export interface Resolved {
  scope: 'project' | 'instance'
  /** 0.22 (TES-333): whose transport: the project's own, its organization's, or the server's. */
  level: TransportLevel
  /** The organization whose transport it is (level "organization"). */
  organizationId?: string | null
  provider: string
  transport: EmailTransport | null
  /** Why there is no transport (missing credentials, decryption failure). */
  problem?: EmailSendError
  from: string
  replyTo: string | null
  settings: EmailSettings
}


export class EmailService {
  app: App
  store: EmailStore
  /** The clock (ms); tests move it. */
  now: () => number = () => Date.now()
  /** The demo seed sets it: while true, nothing is handed to a transport that delivers or to the server log (only the dev inbox gets the messages). They are logged as not sent. */
  quiet = false
  #lastPrune = 0
  #busy = false

  constructor(app: App) {
    this.app = app
    this.store = new EmailStore(app.admin.db)
  }

  get instanceMailer(): Mailer { return this.app.identity.mailer }


  /** Stored settings of a project merged over the defaults, plus its sealed credentials. */
  config(projectId: string): { settings: EmailSettings; secrets: StoredSecrets; eventsTokenHash: string | null; updatedAt: string | null; updatedBy: string | null } {
    const r = this.store.settings(projectId)
    return { settings: withDefaults(r?.settings), secrets: r?.secrets ?? {}, eventsTokenHash: r?.eventsTokenHash ?? null, updatedAt: r?.updatedAt ?? null, updatedBy: r?.updatedBy ?? null }
  }

  /**
   * The branding of mail sent for a project: the name and logo of its brand, else its organization's
   * (src/branding/brand.ts; the logo's PNG copy), with the accent colour and footer of Settings › Email › Look of
   * emails. A name or logo address an older version stored in the email settings wins until it is removed (TES-959).
   */
  brand(projectId: string): Brand { return this.#withBrand(this.config(projectId).settings.branding, projectId) }
  #withBrand(own: Brand, projectId: string | null | undefined): Brand {
    if (!projectId || (own.name && own.logoUrl)) return own
    const fallback = emailBrandFallback(this.app, projectId)
    return { ...own, name: own.name ?? fallback.name, logoUrl: own.logoUrl ?? fallback.logoUrl }
  }

  #plain(secrets: StoredSecrets, key: string): string | undefined {
    const v = secrets[key]?.value
    if (!v) return undefined
    if (!isEncrypted(v)) return v
    try { return decryptSecret(v) } catch {
      throw new EmailSendError(`The credential ${key} cannot be decrypted (was SEPARE_SECRET_KEY changed or removed?)`, { code: 'email_not_configured', permanent: true, hint: 'Enter the credential again in Settings › Email › Delivery' })
    }
  }

  /** Build the transport for a project (or the instance). `plain` overrides stored credentials (test before saving). */
  resolve(projectId: string | null, o: { sensitive?: boolean; settings?: EmailSettings; secrets?: StoredSecrets; plain?: Record<string, string>; organizationId?: string | null } = {}): Resolved {
    const inst = this.instanceMailer
    const server = (): Resolved => ({ scope: 'instance', level: 'server', provider: inst.transport.name, transport: inst.transport, from: inst.from, replyTo: inst.replyTo ?? null, settings: withDefaults(null) })
    if (projectId === null || o.sensitive) {
      // 0.22 (TES-333): organization invitations (and organization test emails) go through the organization's transport
      // and sender when it has a working one (src/email/organization.ts explains why); every other account email uses the server's.
      if (projectId === null && o.organizationId) {
        const t = organizationTransport(this.app, o.organizationId)
        if (t && !t.problem) return { scope: 'instance', level: 'organization', organizationId: t.organizationId, provider: t.kind, transport: t.transport, from: t.from, replyTo: t.replyTo, settings: withDefaults(null) }
      }
      return server()
    }
    const cfg = o.settings ? { settings: o.settings, secrets: o.secrets ?? this.config(projectId).secrets } : this.config(projectId)
    const s = cfg.settings
    const base = { scope: 'project' as const, level: 'project' as const, provider: s.provider, from: s.from ?? inst.from, replyTo: s.replyTo, settings: s }
    if (s.provider === 'inherit') {
      // 0.22 (TES-333): inherit = the organization's transport when it has one, else the server's.
      const t = organizationTransport(this.app, this.app.identity.orgs.ofProject(projectId), { projectId })
      if (t) return { ...base, level: 'organization', organizationId: t.organizationId, provider: t.kind, transport: t.transport, ...(t.problem ? { problem: t.problem } : {}), from: s.from ?? t.from, replyTo: s.replyTo ?? t.replyTo }
      return { ...base, level: 'server', provider: inst.transport.name, transport: inst.transport }
    }
    if (s.provider === 'capture') return { ...base, transport: new CaptureTransport() }
    if (s.provider === 'log') return { ...base, transport: new LogTransport() }
    try {
      const plain: Record<string, string> = {}
      for (const k of SECRET_KEYS) { const v = o.plain?.[k] ?? this.#plain(cfg.secrets, k); if (v) plain[k] = v }
      const missing = [...missingFor(s, plain), ...(s.provider !== 'smtp' && !s.from ? ['from'] : [])]
      if (missing.length) throw new EmailSendError(`The ${s.provider} settings are incomplete: ${missing.join(', ')}`, { code: 'email_not_configured', permanent: true, hint: `Set ${missing.join(', ')} in Settings › Email › Delivery (PATCH /v1/projects/${projectId}/email)` })
      const api = testApiUrl()
      let transport: EmailTransport
      switch (s.provider) {
        case 'smtp': {
          const host = s.smtp.host!
          const allowPrivate = allowPrivateNetwork(this.app.config.publicUrl)
          const bare = bareHost(host)
          if (isLinkLocalHost(host)) throw linkLocalHostError(host)
          if (!allowPrivate && ((isIP(bare) && isPrivateAddress(bare)) || bare === 'localhost' || bare.endsWith('.localhost'))) {
            throw new EmailSendError(`The SMTP host ${host} is a private address`, { code: 'email_host_blocked', permanent: true, hint: 'Projects send through public mail servers. Self-hosted setups can allow private addresses with SEPARE_ALLOW_PRIVATE_NETWORK=1' })
          }
          transport = new SmtpTransport({ host: bare, port: s.smtp.port ?? (s.smtp.secure ? 465 : 587), secure: s.smtp.secure, user: s.smtp.user ?? undefined, pass: plain['smtp.pass'],
            requireTls: s.smtp.requireTls ?? undefined, authMethod: s.smtp.authMethod ?? undefined, lookup: allowPrivate ? linkLocalGuardedLookup : guardedLookup })
          break
        }
        case 'resend': transport = new ResendTransport(plain['resend.apiKey'], api); break
        case 'postmark': transport = new PostmarkTransport(plain['postmark.serverToken'], s.postmark.stream, api); break
        case 'ses': transport = new SesTransport({ region: s.ses.region, accessKeyId: s.ses.accessKeyId!, secretAccessKey: plain['ses.secretAccessKey'], configurationSet: s.ses.configurationSet ?? undefined, baseUrl: api }); break
        case 'mailgun': transport = new MailgunTransport(plain['mailgun.apiKey'], s.mailgun.domain!, s.mailgun.region, api); break
        case 'sendgrid': transport = new SendgridTransport(plain['sendgrid.apiKey'], api); break
        case 'brevo': transport = new BrevoTransport(plain['brevo.apiKey'], api); break
        default: throw new EmailSendError(`Unknown provider ${s.provider}`, { code: 'email_not_configured', permanent: true })
      }
      return { ...base, transport }
    } catch (e) {
      if (e instanceof EmailSendError) return { ...base, transport: null, problem: e }
      throw e
    }
  }

  // ================================================================ sending
  async send(input: SendInput): Promise<SendOutcome> {
    const m = input.message
    const to = [...new Set(recipientsOf(m.to).map((x) => String(x ?? '').trim()).filter(Boolean))]
    if (!to.length) throw new SepareError(422, 'invalid_email', 'A message needs at least one recipient', { hint: 'Pass to: one address or a list' })
    const bad = to.find((x) => !isEmail(x))
    if (bad) throw new SepareError(422, 'invalid_email', `Not an email address: ${bad}`, { hint: 'Fix or drop that address' })
    if (to.length > MAX_EMAIL_RECIPIENTS) throw new SepareError(422, 'too_many_recipients', `A message has at most ${MAX_EMAIL_RECIPIENTS} recipients (${to.length} given)`, { hint: 'Send to a mailing list address, or send several messages' })
    if (input.projectId !== null) this.app.project(input.projectId)
    const sensitive = input.sensitive ?? ACCOUNT_SOURCES.has(input.source)
    const pid = input.projectId
    const key = input.idempotencyKey?.slice(0, 300)
    const now = this.now()

    const organizationId = pid === null ? input.organizationId ?? null : null
    if (key) {
      const prev = this.store.messageByKey(pid, key)
      if (prev && prev.status !== 'failed') return { ...this.#outcome(prev), duplicate: true }
      if (prev) {
        // A failed message with the same key is queued again (a retried automation step after the config was fixed).
        // Its envelope is built again from this send: the failed row may hold masked recipients (log.maskRecipients),
        // and the suppression list and sandbox may have changed since.
        const resolved = this.resolve(pid, { sensitive, organizationId })
        const env = this.#envelope(pid, sensitive, resolved, to, m, input.source)
        if (!env.allowed.length) {
          this.store.updateMessage(prev.id, { status: 'suppressed', nextAttemptAt: null, leaseUntil: null, body: null, to: env.blocked,
            error: env.notSent })
          return { ...this.#outcome(this.store.message(prev.id)!), duplicate: true }
        }
        this.store.updateMessage(prev.id, { status: 'queued', error: null, attempts: 0, nextAttemptAt: new Date(now).toISOString(), leaseUntil: input.defer ? null : now + LEASE_MS,
          to: recipientsOf(env.msg.to), originalTo: env.originalTo, subject: env.msg.subject.replace(/[\r\n]+/g, ' ').trim(), from: resolved.from, provider: resolved.provider,
          body: storedBody(env.msg) })
        if (!input.defer) await this.deliver(this.store.message(prev.id)!, { resolved })
        return { ...this.#outcome(this.store.message(prev.id)!), duplicate: true }
      }
    }

    const resolved = this.resolve(pid, { sensitive, organizationId })
    const base = {
      level: resolved.level, organizationId: resolved.organizationId ?? organizationId,
      projectId: pid, source: input.source, ref: input.ref ?? null, tag: m.tag ?? null, idempotencyKey: key ?? null, from: resolved.from,
      replyTo: m.replyTo ?? resolved.replyTo, subject: m.subject.replace(/[\r\n]+/g, ' ').trim(), provider: resolved.provider, providerMessageId: null,
      attempts: 0, error: null, transcript: null, sensitive, createdAt: new Date(now).toISOString(), sentAt: null,
    }
    const { allowed, blocked, msg, originalTo, notSent } = this.#envelope(pid, sensitive, resolved, to, m, input.source)
    if (blocked.length) {
      const id = newId('eml')
      this.store.insertMessage({ ...base, id, status: 'suppressed', to: blocked, originalTo: null, body: null, nextAttemptAt: null, leaseUntil: null,
        idempotencyKey: allowed.length ? null : base.idempotencyKey,
        error: notSent })
      if (!allowed.length) return this.#outcome(this.store.message(id)!)
    }
    const id = newId('eml')
    const secret = secretLink(m.tag) // TES-537: stored redacted, sent now from memory
    this.store.insertMessage({ ...base, id, status: 'queued', subject: msg.subject.replace(/[\r\n]+/g, ' ').trim(), to: recipientsOf(msg.to), originalTo,
      body: secret ? redactBody(storedBody(msg)) : storedBody(msg), nextAttemptAt: new Date(now).toISOString(), leaseUntil: input.defer && !secret ? null : now + LEASE_MS })
    if (!input.defer || secret) await this.deliver(this.store.message(id)!, { resolved, ...(secret ? { body: storedBody(msg) } : {}) })
    return this.#outcome(this.store.message(id)!)
  }

  #outcome(r: MessageRow): SendOutcome {
    return { id: r.id, status: r.status, to: r.to, provider: r.provider, providerMessageId: r.providerMessageId, error: r.error, ...(r.transcript ? { transcript: r.transcript } : {}) }
  }

  /**
   * Who a message goes to: the suppression list (project mail only; account mail always goes
   * out) splits the recipients, and the sandbox sends the rest to the test addresses instead.
   */
  #envelope(pid: string | null, sensitive: boolean, resolved: Resolved, to: string[], m: EmailMessage, source: string) {
    let allowed = to, blocked: string[] = []
    if (pid && !sensitive) {
      const sup = this.store.suppressed(pid, to.map((x) => x.toLowerCase()))
      blocked = to.filter((x) => sup.has(x.toLowerCase()))
      allowed = to.filter((x) => !sup.has(x.toLowerCase()))
    }
    const sandbox = resolved.scope === 'project' && resolved.settings.sandbox.enabled && resolved.settings.sandbox.to.length > 0 && source !== 'test'
    // Addresses nobody can receive (example.com, .test, .invalid: RFC 2606 and 6761), such as the demo people's: a real
    // provider refuses or bounces them, which reads as failing email and costs sender reputation. They are recorded as
    // not sent. The capture and memory transports keep them (development, tests), and the sandbox redirects them.
    // A sender in such a domain is a test setup itself (a fake provider), and sends as before.
    let reserved: string[] = []
    if (this.quiet && resolved.transport && (deliversVia(resolved.transport.name) || resolved.transport.name === 'log')) {
      // The demo seed writes content the way people do, which notifies them: none of it leaves the server, and none of
      // it is reported in the server log as mail that waits for a transport (TES-928).
      reserved = allowed
      allowed = []
    } else if (!sandbox && resolved.transport && deliversVia(resolved.transport.name) && !reservedAddress(senderAddress(resolved.from))) {
      reserved = allowed.filter(reservedAddress)
      allowed = allowed.filter((x) => !reservedAddress(x))
    }
    let msg: EmailMessage = { ...m, to: allowed }
    let originalTo: string[] | null = null
    if (sandbox) {
      originalTo = allowed
      msg = sandboxed(msg, allowed, resolved.settings.sandbox.to)
    }
    return { allowed, blocked: [...blocked, ...reserved], reserved, msg, originalTo, notSent: this.#notSent([...blocked, ...reserved], reserved) }
  }

  /** Why the blocked recipients get nothing (a log entry's `error`). */
  #notSent(blocked: string[], reserved: string[]) {
    const list = blocked.join(', ')
    if (this.quiet && reserved.length) return { code: 'email_demo_seed', message: `${list}: demo content, written by the seed`, hint: 'The demo seed sends no email. Nothing needs fixing' }
    if (reserved.length === blocked.length) return { code: 'email_reserved_address', message: `${list}: no mailbox can exist at ${blocked.length === 1 ? 'this address' : 'these addresses'} (a domain reserved for examples and tests)`, hint: 'Nothing was sent, and nothing needs fixing for demo content. Use a real address to receive this email' }
    return { code: 'email_suppressed', message: `${list} ${blocked.length === 1 ? 'is' : 'are'} on the suppression list`, hint: 'Remove the address in Email → Suppressions if it works again' }
  }

  /** One attempt for a queued row this process holds the lease on. */
  async deliver(row: MessageRow, o: { resolved?: Resolved; trace?: boolean; /** TES-537: the real body of a secret-link email (never stored) */ body?: MessageRow['body']; /** TES-692: what the transport saw (a test email's steps) */ progress?: SendProgress } = {}): Promise<MessageRow> {
    const now = this.now()
    const resolved = o.resolved ?? this.resolve(row.projectId, { sensitive: row.sensitive, organizationId: row.projectId === null ? row.organizationId : null })
    const s = resolved.settings
    // 0.22 (TES-333): a suspended organization sends nothing: not its projects' mail, not through its transport. (No
    // retention-related emails exist; account emails such as password resets are not the organization's and still go out.)
    const suspended = this.#suspendedOrganization(row)
    if (suspended) {
      const error: MessageError = { code: 'organization_suspended', message: `Organization "${suspended.name}" is suspended: its email is not sent`, hint: 'The instance admin (superadmin) can lift the suspension; send the email again afterwards', permanent: true }
      this.store.updateMessage(row.id, { status: 'failed', attempts: row.attempts, error, leaseUntil: null, nextAttemptAt: null, body: row.projectId === null ? row.body : null, level: resolved.level })
      return this.store.message(row.id)!
    }
    // Per-project rate limit: wait in the queue, never drop.
    if (resolved.scope === 'project' && row.source !== 'test' && this.store.sentSince(row.projectId!, new Date(now - 3600_000).toISOString()) >= s.rateLimitPerHour) {
      this.store.updateMessage(row.id, { leaseUntil: null, nextAttemptAt: new Date(now + 60_000).toISOString(), error: { code: 'email_rate_limited', message: `The project sent ${s.rateLimitPerHour} emails in the last hour; this one waits`, hint: 'Raise rateLimitPerHour in Settings › Email › Delivery if this volume is expected', permanent: false } })
      return this.store.message(row.id)!
    }
    const debug = o.trace || (!!s.debug.until && Date.parse(s.debug.until) > now)
    const transcript: string[] = []
    // TES-530: the transcript is shown to whoever reads the log: never the recipient's unsubscribe link.
    const trace = debug ? (l: string) => { if (transcript.length < 200) transcript.push(`${new Date(this.now()).toISOString().slice(11, 23)} ${redactUnsubscribeLinks(l)}`) } : undefined
    const attempts = row.attempts + 1
    // TES-450: the extra headers of send() are stored with the body, so the worker's retries carry them too.
    // TES-537: a secret-link email is sent only from the body in memory; a stored (redacted) copy is never sent.
    const secret = secretLink(row.tag)
    const body = secret ? o.body ?? null : row.body
    const headers = { ...(body?.headers ?? {}), ...(row.originalTo ? { 'X-Separe-Original-To': row.originalTo.join(', ') } : {}), 'X-Separe-Message-Id': row.id }
    // One recipient goes out as a plain string (transports and tests that read `to` keep working).
    const message: EmailMessage & { from: string } = { to: row.to.length === 1 ? row.to[0] : row.to, subject: row.subject, text: body?.text ?? '', ...(body?.html ? { html: body.html } : {}), from: row.from,
      ...(row.replyTo ? { replyTo: row.replyTo } : {}), ...(row.tag ? { tag: row.tag } : {}), headers }
    // 0.19 (WS-Q): a failed instance email keeps its body until the daily body prune, so Server admin › Email can send it again.
    // TES-537: a sign-in link is never kept once it was tried (not in the dev inbox, not for a resend: it expires anyway).
    const keepBody = (status: MessageStatus) => status === 'queued' || (!secret && (resolved.provider === 'capture' || (!row.sensitive && s.log.storeBodies) || (status === 'failed' && row.projectId === null)))
    const mask = (list: string[] | null) => (list && s.log.maskRecipients && resolved.scope === 'project' ? list.map(maskAddress) : list)
    try {
      if (!resolved.transport) throw resolved.problem ?? new EmailSendError('No email transport', { code: 'email_not_configured', permanent: true })
      if (!body) throw new EmailSendError(secret ? 'A sign-in or confirmation link is sent once and never again' : 'The message body is no longer stored', { code: 'email_body_not_stored', permanent: true, ...(secret ? { hint: 'Ask for a new link' } : {}) })
      let r: { id?: string }
      if (resolved.transport.name === 'log' && resolved.scope === 'project') {
        // Project mail may carry personal data (form submissions): the log gets the envelope, never the text.
        console.log(`[separe email] ${row.projectId}: "${row.subject}" to ${row.to.length} recipient(s) (${row.source}) was not delivered: no email transport is configured (docs/self-hosting/email.md)`)
        trace?.('log: printed the envelope to the server log (not delivered)')
        r = {}
      } else {
        r = await resolved.transport.send(message, { idempotencyKey: row.idempotencyKey ? `${row.projectId ?? 'instance'}:${row.idempotencyKey}` : row.id, trace, ...(o.progress ? { progress: o.progress } : {}) })
      }
      if (resolved.transport.name === 'capture' && row.sensitive && emailLogLine()) emailLogLine()!({ to: row.to, subject: row.subject })
      else if (resolved.transport.name === 'capture' && row.sensitive) console.log(`\n[separe email] dev inbox: to=${row.to.join(', ')} subject=${JSON.stringify(row.subject)}\n${message.text.split('\n').map((l) => '  ' + l).join('\n')}\n`)
      const status: MessageStatus = deliversVia(resolved.transport.name) || resolved.transport.name === 'memory' ? 'sent' : 'captured'
      this.store.updateMessage(row.id, { status, providerMessageId: r.id ?? null, sentAt: new Date(this.now()).toISOString(), attempts, error: null, leaseUntil: null, nextAttemptAt: null,
        transcript: debug ? transcript : null, body: keepBody(status) ? row.body : null, to: mask(row.to)!, originalTo: mask(row.originalTo), provider: resolved.provider, from: row.from,
        level: resolved.level, organizationId: resolved.organizationId ?? row.organizationId })
    } catch (e) {
      const err = e instanceof EmailSendError ? e : new EmailSendError((e as Error).message ?? String(e))
      const next = this.store.queue.failure(row.attempts, now, err.permanent || secret) // C16: the shared backoff; TES-537: a link is not retried
      const final = next.gaveUp
      // A transient error's hint says "the message is retried": not true once the attempts are used up.
      const hint = final && !err.permanent ? `Gave up after ${attempts} attempts. Fix the cause, then resend the email from the log` : err.hint
      const error: MessageError = { code: err.code, message: err.message.slice(0, 1000), ...(hint ? { hint } : {}), permanent: err.permanent }
      console.error(`[separe email] ${resolved.provider} failed to send "${row.subject}" (${row.id}, attempt ${attempts}): ${err.message}${final ? '' : ' (will retry)'}`)
      this.store.updateMessage(row.id, final
        ? { status: 'failed', attempts, error, leaseUntil: null, nextAttemptAt: null, transcript: debug ? transcript : null, body: keepBody('failed') ? row.body : null, to: mask(row.to)!, originalTo: mask(row.originalTo), provider: resolved.provider, level: resolved.level }
        : { attempts, error, leaseUntil: null, nextAttemptAt: next.nextAttemptAt, transcript: debug ? transcript : null, provider: resolved.provider, level: resolved.level })
    }
    return this.store.message(row.id)!
  }

  /** The organization (suspended) whose mail this row is: its project's organization, or the organization of an invitation. */
  #suspendedOrganization(row: Pick<MessageRow, 'projectId' | 'organizationId'>) {
    const orgs = this.app.identity?.orgs
    if (!orgs) return null
    const oid = row.projectId ? orgs.ofProject(row.projectId) : row.organizationId
    const org = oid ? orgs.get(oid) : undefined
    return org?.suspendedAt ? org : null
  }

  /** The Mailer hook: instance mail (and project invitations) through the pipeline. */
  async sendViaMailer(msg: EmailMessage, meta: MailMeta): Promise<SendResult> {
    try {
      const r = await this.send({ projectId: meta.projectId ?? null, source: meta.source ?? 'account', ref: meta.ref, message: msg, sensitive: meta.sensitive, organizationId: meta.organizationId })
      const ok = r.status === 'sent' || r.status === 'captured'
      return { ok, id: r.providerMessageId ?? undefined, messageId: r.id, status: r.status, ...(ok ? {} : { error: r.error?.message ?? r.status }) }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  }

  // ================================================================ worker
  /** Send due queued messages; prune the log once an hour. */
  async tick(): Promise<number> {
    if (this.#busy) return 0
    this.#busy = true
    let n = 0
    try {
      const now = this.now()
      for (const row of this.store.due(now)) {
        if (!this.store.claim(row.id, now)) continue
        await this.deliver(this.store.message(row.id)!)
        n++
      }
      if (now - this.#lastPrune > 3600_000) { this.#lastPrune = now; this.prune() }
    } catch (e) {
      console.error('[separe email] worker', e)
    } finally { this.#busy = false }
    return n
  }
  start(intervalMs = 2000): () => void {
    return this.app.jobs.every('email-outbox', { intervalMs, run: () => this.tick() })
  }

  /** Retention: delete old rows, drop old bodies (per project settings; instance rows: 30 days). */
  prune(): { deleted: number; bodies: number } {
    const now = this.now()
    const ago = (days: number) => new Date(now - days * 864e5).toISOString()
    let deleted = 0, bodies = 0
    const custom = this.store.settingsRows()
    for (const r of custom) {
      const s = withDefaults(r.settings)
      deleted += this.store.prune({ projectId: r.projectId }, ago(s.log.retentionDays))
      bodies += this.store.pruneBodies(r.projectId, ago(s.log.bodyDays))
    }
    deleted += this.store.prune({ otherThan: custom.map((r) => r.projectId) }, ago(30))
    deleted += this.store.prune({ projectId: null }, ago(30)) // account emails (no project) are kept for 30 days
    bodies += this.store.pruneBodies(null, ago(1))
    return { deleted, bodies }
  }

  // ================================================================ settings API
  settingsView(projectId: string) {
    const c = this.config(projectId)
    const r = this.resolve(projectId)
    const inst = this.instanceMailer
    const plainSet = Object.fromEntries(Object.keys(c.secrets).map((k) => [k, 'set']))
    const missing = c.settings.provider === 'inherit' || c.settings.provider === 'capture' || c.settings.provider === 'log' ? [] : [...missingFor(c.settings, plainSet), ...(c.settings.provider !== 'smtp' && !c.settings.from ? ['from'] : [])]
    const url = this.app.config.publicUrl.replace(/\/$/, '')
    return {
      settings: { ...c.settings, debug: { ...c.settings.debug, active: !!c.settings.debug.until && Date.parse(c.settings.debug.until) > this.now() } },
      secrets: describeSecrets(c.secrets),
      ready: !missing.length && !r.problem,
      missing,
      problem: r.problem ? { code: r.problem.code, message: r.problem.message, hint: r.problem.hint } : null,
      effective: { provider: r.provider, from: r.from, replyTo: r.replyTo, delivers: deliversVia(r.provider), inherited: c.settings.provider === 'inherit', level: r.level },
      inherits: this.inheritance(projectId), // 0.22 (TES-333): what "inherit" means for this project
      instance: { transport: inst.transport.name, from: inst.from, delivers: inst.delivers, source: inst.origin }, // 0.19 (WS-Q): source = env, stored (Server admin › Email) or default
      status: this.deliveryStatus(projectId), // TES-298
      /** Delivery events: the URL each provider posts to (bounces and complaints suppress the address). */
      events: {
        tokenSet: !!c.eventsTokenHash,
        urls: Object.fromEntries(EVENT_PROVIDERS.map((p) => [p, `${url}/p/${projectId}/v1/email/events/${p}`])),
        auth: { resend: 'signature', mailgun: 'signature', sendgrid: 'signature', ses: 'signature+token', postmark: 'token', brevo: 'token' },
      },
      updatedAt: c.updatedAt, updatedBy: c.updatedBy,
    }
  }

  /**
   * 0.22 (TES-333): what a project on "inherit" sends through: its organization's transport when the organization has
   * one, else the server's. `label` reads "Organization: Acme (SMTP smtp.acme.com)" or "Server default (Dev inbox)".
   */
  inheritance(projectId: string) {
    const oid = this.app.identity.orgs.ofProject(projectId)
    const t = organizationTransport(this.app, oid, { projectId })
    if (t) {
      return { level: 'organization' as const, organization: { id: t.organizationId, name: t.organizationName }, transport: t.kind as string, host: t.host, label: `Organization: ${t.organizationName} (${transportSummary(t.kind, t.host)})`,
        from: t.from, delivers: deliversVia(t.kind), problem: t.problem ? { code: t.problem.code, message: t.problem.message, hint: t.problem.hint ?? null } : null }
    }
    const inst = this.instanceMailer
    return { level: 'server' as const, organization: null, transport: inst.transport.name, host: null, label: `Server default (${transportSummary(inst.transport.name)})`, from: inst.from, delivers: inst.delivers, problem: null }
  }

  /** TES-298: does this project's email arrive? Settings + the email log (Getting started, doctor, analytics). */
  deliveryStatus(projectId: string): EmailDeliveryStatus {
    const row = this.store.settings(projectId)
    const inst = this.instanceMailer
    let problem: { message: string; hint?: string } | null = null
    try { const r = this.resolve(projectId); if (r.problem) problem = { message: r.problem.message, hint: r.problem.hint } } catch (e) { problem = { message: (e as Error).message } }
    const inh = this.inheritance(projectId)
    return emailDeliveryStatus({
      settings: row?.settings ?? null, secretKeys: Object.keys(row?.secrets ?? {}), settingsUpdatedAt: row?.updatedAt ?? null,
      instance: { transport: inst.transport.name, from: inst.from }, problem,
      ...(inh.level === 'organization' ? { inheritsFrom: { transport: inh.transport, from: inh.from, label: `organization ${inh.organization!.name}` } } : {}),
      last: outcomeFromRow(this.store.lastOutcome(projectId)), failed24h: this.store.failedSince(projectId, new Date(this.now() - 864e5).toISOString()),
    })
  }

  putSettings(projectId: string, body: unknown, access: Access, o: { verified?: boolean } = {}) {
    const c = this.config(projectId)
    const { settings, secrets } = applyPatch(c.settings, body, this.now())
    const sealed = sealSecrets(c.secrets, secrets, new Date(this.now()).toISOString())
    this.store.saveSettings(projectId, settings, sealed, access.author)
    const changed = isObj(body) ? Object.keys(body).filter((k) => k !== 'secrets') : []
    this.app.activity.record({ action: 'email.settings_updated', projectId, actor: access, target: { type: 'email', id: 'settings' },
      details: { fields: changed, credentials: Object.keys(secrets).map((k) => `${k}:${secrets[k] === null ? 'removed' : 'set'}`), provider: settings.provider, ...(o.verified ? { verified: true } : {}) } })
    return this.settingsView(projectId)
  }

  rotateEventsToken(projectId: string, access: Access) {
    const token = randomSecret(24)
    this.store.setEventsTokenHash(projectId, sha256(token), this.config(projectId).settings, access.author)
    this.app.activity.record({ action: 'email.events_token_rotated', projectId, actor: access, target: { type: 'email', id: 'events' } })
    const url = this.app.config.publicUrl.replace(/\/$/, '')
    return { token, urls: Object.fromEntries(EVENT_PROVIDERS.map((p) => [p, `${url}/p/${projectId}/v1/email/events/${p}${p === 'resend' || p === 'mailgun' || p === 'sendgrid' ? '' : `?token=${token}`}`])) }
  }

  // ================================================================ test, resend, domain
  /** Send the test message now and return its transcript. `draft` tests unsaved settings (same shape as PUT). */
  async test(projectId: string | null, o: { to?: unknown; draft?: unknown; /** 0.19: a transport that is not saved (Server admin › Email dry run) */ resolved?: Resolved; /** 0.22: an organization's test email (logged with the organization) */ organizationId?: string }, access: Access | null, fallbackTo?: string): Promise<{ ok: boolean; message: ReturnType<EmailService['messageView']>; transcript: string[]; error: MessageError | null; steps: CheckStep[] }> {
    const to = o.to === undefined || o.to === null || o.to === '' ? (fallbackTo ? [fallbackTo] : []) : Array.isArray(o.to) ? o.to : [o.to]
    if (!to.length) throw new SepareError(422, 'invalid_email', 'Pass the address to send the test to', { hint: '{ "to": "you@example.com" }' })
    if (to.length > 5 || !to.every(isEmail)) throw new SepareError(422, 'invalid_email', 'to must be one to five email addresses', { hint: '{ "to": "you@example.com" } or a list of up to five' })
    const since = new Date(this.now() - 10 * 60_000).toISOString()
    const recent = o.organizationId ? this.store.organizationTests(o.organizationId, since) : this.store.listMessages({ projectId, source: ['test'], limit: 20 }).filter((m) => m.createdAt >= since && !m.organizationId).length
    if (recent >= 10) throw new SepareError(429, 'rate_limited', 'At most 10 test emails per 10 minutes', { hint: 'Wait a few minutes; the email log shows the earlier tests' })
    let resolved: Resolved
    if (o.resolved) resolved = o.resolved
    else if (projectId && o.draft !== undefined) {
      const c = this.config(projectId)
      const { settings, secrets } = applyPatch(c.settings, o.draft, this.now())
        const plain = Object.fromEntries(Object.entries(secrets).filter((e): e is [string, string] => typeof e[1] === 'string'))
      const kept = Object.fromEntries(Object.entries(c.secrets).filter(([k]) => secrets[k] !== null))
      resolved = this.resolve(projectId, { settings, secrets: kept, plain })
    } else resolved = this.resolve(projectId, { organizationId: o.organizationId })
    const project = projectId ? this.app.project(projectId) : null
    const organization = o.organizationId ? this.app.identity.orgs.get(o.organizationId)?.name ?? null : null
    const provider = KIND_LABEL[resolved.provider] ?? resolved.provider
    // 2026-12-01: the Details block names the transport and sender tested (never who asked: the address may be anyone's).
    const details = accountDetails(this.app.admin, { to: String(to[0]), server: this.app.config.publicUrl, account: null,
      more: [{ label: 'Transport', value: `${provider} (${resolved.level} settings)` }, { label: 'Sender', value: resolved.from }] })
    const msg = testEmail({ to: to as string[], project: project?.name ?? organization, provider, publicUrl: this.app.config.publicUrl, brand: resolved.scope === 'project' ? this.#withBrand(resolved.settings.branding, projectId) : undefined, organization: !project && !!organization, details })
    const now = this.now()
    const id = newId('eml')
    const pid = projectId
    const suppressed = pid ? this.store.suppressed(pid, (to as string[]).map((x) => x.toLowerCase())) : new Set<string>()
    const status: MessageStatus = suppressed.size ? 'suppressed' : 'queued'
    this.store.insertMessage({ id, projectId: pid, status, source: 'test', ref: access ? { by: access.author } : null, tag: 'test', idempotencyKey: null, from: resolved.from, replyTo: resolved.replyTo,
      to: to as string[], originalTo: null, subject: msg.subject, body: { text: msg.text, html: msg.html }, provider: resolved.provider, providerMessageId: null, attempts: 0,
      nextAttemptAt: status === 'queued' ? new Date(now).toISOString() : null, leaseUntil: now + LEASE_MS, error: suppressed.size ? { code: 'email_suppressed', message: `${[...suppressed].join(', ')} is on the suppression list`, hint: 'Remove it in Email → Suppressions to test with it' } : null,
      transcript: null, sensitive: false, createdAt: new Date(now).toISOString(), sentAt: null, level: resolved.level, organizationId: resolved.organizationId ?? o.organizationId ?? null })
    let row = this.store.message(id)!
    const progress: SendProgress = {}
    if (status === 'queued') {
      row = await this.deliver(row, { resolved, trace: true, progress })
      // A test is a one-off: a transient failure is reported now, not retried in the background.
      if (row.status === 'queued') {
        const error = row.error ? { ...row.error, hint: 'A test email is not retried: fix the settings, then send the test again' } : null
        this.store.updateMessage(id, { status: 'failed', nextAttemptAt: null, leaseUntil: null, error })
        row = this.store.message(id)!
      }
    }
    if (projectId && access) this.app.activity.record({ action: 'email.test_sent', projectId, actor: access, target: { type: 'email', id }, details: { provider: resolved.provider, status: row.status } })
    const ok = row.status === 'sent' || row.status === 'captured'
    return { ok, message: this.messageView(row), transcript: row.transcript ?? [], error: row.error, steps: testSteps(resolved, row, ok, progress) }
  }

  /**
   * TES-692: the project's connection check (Check connection, and PATCH …/email with verify: true): its own
   * transport, or the draft's (`draft`: unsaved settings in the PATCH shape). Connects and logs in or makes the
   * provider's one read-only call, like the server's check (src/email/instance.ts), and never sends. A project on
   * "inherit" has nothing of its own to check. Throws 422 invalid_email_settings or email_transport_invalid with the steps.
   */
  async verify(projectId: string, draft?: unknown): Promise<VerifyResult> {
    const c = this.config(projectId)
    let settings = c.settings, secrets = c.secrets
    const plain: Record<string, string> = {}
    if (draft !== undefined) {
      const r = applyPatch(c.settings, draft, this.now())
      settings = r.settings
      for (const [k, v] of Object.entries(r.secrets)) if (typeof v === 'string') plain[k] = v
      secrets = Object.fromEntries(Object.entries(c.secrets).filter(([k]) => r.secrets[k] !== null))
    }
    if (settings.provider === 'inherit') {
      const i = this.inheritance(projectId)
      return { ok: true, kind: 'inherit', status: 'ok', summary: `This project inherits ${i.label}.`, transcript: [], details: { level: i.level },
        steps: [{ id: 'inherit', title: 'Inherited transport', status: 'skipped', message: `This project sends through ${i.label}; that transport is checked where it is configured.` }] }
    }
    if (settings.provider === 'capture' || settings.provider === 'log') return verifyLocal(settings.provider)
    for (const k of SECRET_KEYS) { if (plain[k] === undefined) { const v = this.#plain(secrets, k); if (v) plain[k] = v } }
    const missing = [...missingFor(settings, plain), ...(settings.provider !== 'smtp' && !settings.from ? ['from'] : [])]
    if (missing.length) throw new SepareError(422, 'invalid_email_settings', `The ${KIND_LABEL[settings.provider] ?? settings.provider} settings are incomplete: ${missing.join(', ')}`, { details: { field: missing[0], missing }, hint: `Set ${missing.join(', ')}` })
    const r = this.resolve(projectId, { settings, secrets: {}, plain })
    if (r.problem || !r.transport) {
      const p = r.problem ?? new EmailSendError('No email transport', { code: 'email_not_configured' })
      const blocked = p.code === 'email_host_blocked'
      throw new SepareError(422, blocked ? 'email_transport_invalid' : 'invalid_email_settings', p.message, { hint: p.hint, details: { kind: settings.provider, stage: blocked ? 'connect' : 'settings', cause: blocked ? 'private_address' : 'other', response: p.message, transcript: [],
        steps: [{ id: blocked ? 'connect' : 'settings', title: blocked ? 'Connection' : 'Settings', status: 'fail', message: p.message, ...(p.hint ? { hint: p.hint } : {}) }] } })
    }
    if (r.transport instanceof SmtpTransport) return verifySmtp(r.transport.options, smtpSecurity(r.transport.options), settings.from)
    // An API provider: the project's settings in the server's shape (the same provider fields and credential names).
    const s: InstanceEmailSettings = { ...defaultSettings(settings.provider as InstanceKind), fromAddress: bareAddress(settings.from), postmark: settings.postmark,
      ses: { region: settings.ses.region, accessKeyId: settings.ses.accessKeyId, configurationSet: settings.ses.configurationSet }, mailgun: settings.mailgun }
    return verifyProvider(s, plain, (d) => senderProvenAt(this.app.admin.db, { level: 'project', projectId }, s.kind, d))
  }

  /**
   * PATCH /v1/projects/:pid/email. TES-692: `verify` checks the resulting transport first (a failed check saves
   * nothing); `dryRun` validates and checks without saving, like the server's and the organization's settings.
   */
  async saveSettings(projectId: string, body: unknown, access: Access, o: { dryRun: boolean; verify: boolean }) {
    if (o.dryRun) {
      const { settings } = applyPatch(this.config(projectId).settings, body, this.now())
      const verify = o.verify ? await this.verify(projectId, body) : null
      return { ...this.settingsView(projectId), dryRun: true as const, preview: { settings }, verify }
    }
    const verify = o.verify ? await this.verify(projectId, body) : null
    return { ...this.putSettings(projectId, body, access, { verified: !!verify }), verify }
  }

  async resend(projectId: string, id: string, access: Access): Promise<SendOutcome> {
    const row = this.store.message(id)
    if (!row || row.projectId !== projectId) throw new SepareError(404, 'not_found', 'Email not found', { hint: 'list_email_messages (GET …/email/messages) lists the log; rows expire after log.retentionDays' })
    if (row.sensitive) throw new SepareError(409, 'email_not_resendable', 'Account emails cannot be resent from the log', { hint: 'Send a new invitation or password reset instead' })
    if (row.status === 'queued') throw new SepareError(409, 'email_not_resendable', 'The message is still queued', { hint: 'Wait for the next attempt, or check its error in the log' })
    if (!row.body) throw new SepareError(409, 'email_body_not_stored', 'The body of this message was not kept, so it cannot be resent', { hint: 'Turn on log.storeBodies in Settings › Email › Delivery to keep bodies (or use the dev inbox), or trigger the original action again' })
    const original = row.originalTo ?? row.to
    if (original.some((a) => a.includes('***'))) throw new SepareError(409, 'email_not_resendable', 'The recipients of this message are masked', { hint: 'log.maskRecipients is on; resend from the original action' })
    const r = await this.send({ projectId, source: 'resend', ref: { messageId: row.id, source: row.source, ...(row.ref ?? {}) }, message: { to: original, subject: row.subject.replace(/^\[Sandbox\] /, ''), text: unsandboxText(row.body.text, !!row.originalTo), ...(row.body.html ? { html: unsandboxHtml(row.body.html, !!row.originalTo) } : {}), ...(row.tag ? { tag: row.tag } : {}), ...(row.replyTo ? { replyTo: row.replyTo } : {}), ...(row.body.headers ? { headers: row.body.headers } : {}) } })
    this.app.activity.record({ action: 'email.resent', projectId, actor: access, target: { type: 'email', id: row.id }, details: { newId: r.id, status: r.status } })
    return r
  }

  /**
   * 0.19 (WS-Q): send a failed account email again (Server admin › Email). Instance mail only; the body of a failed instance
   * email is kept for a day. It goes to the original recipients through the current instance transport.
   */
  async resendInstance(id: string): Promise<SendOutcome> {
    const row = this.store.message(id)
    if (!row || row.projectId !== null) throw new SepareError(404, 'not_found', 'Email not found', { hint: 'GET /v1/instance/email/messages lists the account emails; project emails are resent under /v1/projects/:pid/email/messages/:id/resend' })
    if (row.status !== 'failed') throw new SepareError(409, 'email_not_resendable', `Only failed emails can be sent again; this one is ${row.status}`, { hint: 'Filter the log by status=failed' })
    if (!row.body) throw new SepareError(409, 'email_body_not_stored', 'The body of this email is no longer kept, so it cannot be sent again', { hint: 'Bodies of failed account emails are kept for a day. Trigger the original action again (a new invitation or password reset)' })
    return this.send({ projectId: null, source: row.source === 'test' ? 'test' : 'resend', ref: { source: row.source, ...(row.ref ?? {}), messageId: row.id }, sensitive: row.sensitive,
      message: { to: row.to, subject: row.subject, text: row.body.text, ...(row.body.html ? { html: row.body.html } : {}), ...(row.tag ? { tag: row.tag } : {}), ...(row.replyTo ? { replyTo: row.replyTo } : {}), ...(row.body.headers ? { headers: row.body.headers } : {}) } })
  }

  /** `use.provider`: the provider whose records to expect, when the mail goes through another transport than the level's own (an organization's). */
  async domainCheck(projectId: string | null, o: { domain?: unknown; selector?: unknown }, use: { provider?: string } = {}): Promise<DomainCheck> {
    const s = projectId ? this.config(projectId).settings : withDefaults(null)
    const r = this.resolve(projectId)
    const domain = typeof o.domain === 'string' && o.domain ? o.domain : domainOf(r.from)
    if (!domain) throw new SepareError(422, 'invalid_domain', 'No sender domain to check', { hint: 'Set the From address in Settings › Email › Delivery, or pass { "domain": "example.com" }' })
    const selector = typeof o.selector === 'string' && o.selector ? o.selector : s.domain.dkimSelector
    return checkDomain(domain, { provider: use.provider ?? r.provider, selector })
  }

  // ================================================================ log
  messageView(r: MessageRow) {
    return {
      id: r.id, projectId: r.projectId, status: r.status, source: r.source, ref: r.ref, tag: r.tag, from: r.from, replyTo: r.replyTo, to: r.to, originalTo: r.originalTo,
      subject: r.subject, provider: r.provider, providerMessageId: r.providerMessageId, attempts: r.attempts, nextAttemptAt: r.status === 'queued' ? r.nextAttemptAt : null,
      error: r.error, hasBody: !!r.body, hasTranscript: !!r.transcript?.length, sensitive: r.sensitive, createdAt: r.createdAt, updatedAt: r.updatedAt, sentAt: r.sentAt,
      level: r.level, organizationId: r.organizationId,
    }
  }
  list(f: MessageFilter) {
    if (f.offset !== undefined) return { messages: this.store.listMessages(f).map((r) => this.messageView(r)), total: this.store.countMessages(f), nextCursor: null } // TES-364: page mode
    const rows = this.store.listMessages({ ...f, limit: (f.limit ?? 50) + 1 })
    const more = rows.length > (f.limit ?? 50)
    const page = rows.slice(0, f.limit ?? 50)
    const last = page.at(-1)
    return { messages: page.map((r) => this.messageView(r)), nextCursor: more && last ? Buffer.from(`${last.createdAt}|${last.id}`).toString('base64url') : null }
  }

  // ================================================================ suppressions
  addSuppression(projectId: string, address: unknown, detail: unknown, access: Access) {
    if (!isEmail(address)) throw new SepareError(422, 'invalid_email', 'address must be an email address', { hint: '{ "address": "someone@example.com" }' })
    const a = address.trim().toLowerCase()
    const created = this.store.addSuppression({ projectId, address: a, reason: 'manual', detail: typeof detail === 'string' ? detail.slice(0, 300) : null, messageId: null, createdBy: access.author })
    this.app.activity.record({ action: 'email.suppression_added', projectId, actor: access, target: { type: 'email', id: 'suppressions' }, details: { reason: 'manual' } })
    return { address: a, created }
  }
  removeSuppression(projectId: string, address: string, access: Access) {
    const removed = this.store.removeSuppression(projectId, address.trim().toLowerCase())
    if (!removed) throw new SepareError(404, 'not_found', 'This address is not on the suppression list', { hint: 'Nothing to do: the project already sends to it (GET /v1/projects/<project>/email/suppressions lists them; MCP call_api)' })
    this.app.activity.record({ action: 'email.suppression_removed', projectId, actor: access, target: { type: 'email', id: 'suppressions' } })
    return { ok: true }
  }

  // ================================================================ delivery events
  async ingest(projectId: string, provider: string, req: EventRequest, fetchText?: (url: string) => Promise<string>) {
    if (!this.app.admin.project(projectId)) throw denied()
    const c = this.config(projectId)
    const parsed = await parseProviderEvents(provider, req, {
      secret: (k) => { try { return this.#plain(c.secrets, k) } catch { return undefined } },
      sendgridPublicKey: c.settings.sendgrid.webhookPublicKey,
      sesTopicArn: c.settings.ses.topicArn ?? null,
      tokenOk: (t) => !!t && !!c.eventsTokenHash && sha256(t) === c.eventsTokenHash,
      now: this.now(),
      fetchText,
    })
    let applied = 0, duplicates = 0, unmatched = 0
    const rank: Record<string, number> = { queued: 0, sent: 1, captured: 1, delivered: 2, failed: 3, suppressed: 3, bounced: 4, complained: 5 }
    for (const e of parsed.events) {
      const msg = e.providerMessageId ? this.store.messageByProviderId(projectId, e.providerMessageId) : undefined
      if (!this.store.insertEvent({ id: newId('eev'), projectId, messageId: msg?.id ?? null, provider, type: e.type, recipient: e.recipient, detail: e.detail, dedupeKey: `${provider}:${e.dedupeKey}`, occurredAt: e.occurredAt })) { duplicates++; continue }
      if (!msg) unmatched++
      const next: MessageStatus | null = e.type === 'delivered' ? 'delivered' : e.type === 'bounced' ? 'bounced' : e.type === 'complained' ? 'complained' : e.type === 'failed' ? 'failed' : null
      if (msg && next && (rank[next] ?? 0) > (rank[msg.status] ?? 0)) {
        this.store.updateMessage(msg.id, { status: next, ...(next === 'failed' || next === 'bounced' ? { error: { code: next === 'bounced' ? 'email_bounced' : 'email_rejected', message: e.detail ?? `The provider reported ${e.type}`, permanent: true } } : {}) })
      }
      if (e.recipient && ((e.type === 'bounced' && e.permanent) || e.type === 'complained' || e.type === 'suppressed')) {
        this.store.addSuppression({ projectId, address: e.recipient, reason: e.type === 'complained' ? 'complaint' : 'bounce', detail: e.type === 'suppressed' ? `Suppressed by ${provider}${e.detail ? `: ${e.detail}` : ''}` : e.detail, messageId: msg?.id ?? null, createdBy: `provider:${provider}` })
      }
      applied++
    }
    return { received: parsed.events.length, applied, duplicates, unmatched, ...(parsed.confirmed ? { confirmed: true } : {}) }
  }
}

// ---------------------------------------------------------------- sandbox
/**
 * TES-450: what a queued row keeps of a message: the text, the HTML and the extra headers of send(). The X-Separe-*
 * headers are not kept: delivery sets them from the row (its id, the sandbox's original recipients).
 */
function storedBody(m: EmailMessage): NonNullable<MessageRow['body']> {
  const headers = Object.fromEntries(Object.entries(m.headers ?? {}).filter(([k]) => !/^x-separe-/i.test(k)))
  return { text: m.text, ...(m.html ? { html: m.html } : {}), ...(Object.keys(headers).length ? { headers } : {}) }
}

// ------------------------------------------------------------------------------------------------ TES-692: test-email steps
const bareAddress = (a: string | null): string | null => (a ? /<([^<>]+)>\s*$/.exec(a)?.[1] ?? a.trim() : null)
/** The security an SMTP transport's options amount to (the steps' words). */
const smtpSecurity = (o: SmtpTransport['options']): SmtpSecurity => (o.secure ? 'tls' : o.requireTls === false || o.starttls === false ? 'none' : 'starttls')

/** The steps of a test email from what its transport saw (src/email/check.ts); one step when it never reached one. */
function testSteps(resolved: Resolved, row: MessageRow, ok: boolean, progress: SendProgress): CheckStep[] {
  const t = resolved.transport
  const reached = !!progress.smtp || progress.status !== undefined || progress.error !== undefined
  if (row.status === 'suppressed' || !t || (!ok && !reached)) return [notSentStep(row.error ?? { message: 'The test email was not sent' })]
  if (t instanceof SmtpTransport) {
    const o = t.options
    return smtpSteps({ host: o.host, port: o.port ?? (o.secure ? 465 : 587), security: smtpSecurity(o), user: o.user ?? null, from: row.from, to: row.to, send: true,
      progress: progress.smtp ?? newSmtpProgress(), ...(ok ? {} : { error: progress.error ?? new Error(row.error?.message ?? 'The test email was not sent') }) }).steps
  }
  if (!reached) return localSteps(t.name, 'send')
  const ctx = { from: row.from, ...(t instanceof MailgunTransport ? { mailgun: { domain: t.domain, region: /\.eu\./.test(t.baseUrl) ? 'eu' as const : 'us' as const } } : {}), ...(t instanceof SesTransport ? { ses: { region: t.o.region } } : {}) }
  return providerSendSteps(t.name, { ok, status: progress.status, response: progress.response, id: row.providerMessageId,
    ...(progress.status === undefined && progress.error !== undefined ? { error: String((progress.error as Error)?.message ?? progress.error) } : {}),
    ...(row.error ? { message: row.error.message, ...(row.error.hint ? { hint: row.error.hint } : {}) } : {}) }, ctx)
}

const SANDBOX_TEXT = (to: string[]) =>`[Sandbox] This email was meant for: ${to.join(', ')}\n\n`
/**
 * The sandbox sends to the test addresses instead. TES-530: without the recipients' unsubscribe links (headers and
 * footer): a tester's mail app must not turn off a real person's emails.
 */
export function sandboxed(m: EmailMessage, original: string[], to: string[]): EmailMessage {
  const banner = `<div style="background:#fef3c7;color:#78350f;border:1px solid #fcd34d;border-radius:6px;padding:8px 12px;margin:0 0 16px;font:13px/1.4 -apple-system,Segoe UI,Roboto,sans-serif" data-separe-sandbox>Sandbox: this email was meant for ${escapeHtml(original.join(', '))}</div>`
  const plain = m.html ? redactUnsubscribeLinks(m.html) : undefined
  const html = plain ? (/<body[^>]*>/i.test(plain) ? plain.replace(/(<body[^>]*>)/i, `$1${banner}`) : banner + plain) : undefined
  const headers = Object.fromEntries(Object.entries(m.headers ?? {}).filter(([k]) => !/^list-unsubscribe/i.test(k)))
  return { ...m, to, subject: `[Sandbox] ${m.subject}`, text: SANDBOX_TEXT(original) + redactUnsubscribeLinks(m.text), ...(html ? { html } : {}), headers: { ...headers, 'X-Separe-Original-To': original.join(', ') } }
}
const unsandboxText = (t: string, was: boolean) => (was ? t.replace(/^\[Sandbox\] This email was meant for: [^\n]*\n\n/, '') : t)
const unsandboxHtml = (h: string, was: boolean) => (was ? h.replace(/<div [^>]*data-separe-sandbox>[\s\S]*?<\/div>/, '') : h)

// ---------------------------------------------------------------- singleton per app
const services = new WeakMap<App, EmailService>()
export function emailService(app: App): EmailService {
  let s = services.get(app)
  if (!s) { s = new EmailService(app); services.set(app, s) }
  return s
}

/** An address in a domain reserved for documentation and tests (RFC 2606, RFC 6761): no mailbox can exist there. */
export function reservedAddress(address: string): boolean {
  const domain = address.slice(address.lastIndexOf('@') + 1).trim().toLowerCase().replace(/\.$/, '')
  return /(^|\.)example\.(com|net|org)$/.test(domain) || /(^|\.)(test|example|invalid|localhost)$/.test(domain)
}

const senderAddress = (from: string) => (/<([^>]+)>\s*$/.exec(from)?.[1] ?? from).trim()
