// WS-N: the email API for the Studio (Operate → Email): settings, the email log (also the dev inbox), test emails,
// suppressions, delivery-event webhooks and the domain check (the last three and the API providers are the email
// module). HTTP only (src/server/routes/email.ts).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import type { Tone } from '@/lib/tone'

export type EmailProvider = 'inherit' | 'capture' | 'log' | 'smtp' | 'resend' | 'postmark' | 'ses' | 'mailgun' | 'sendgrid' | 'brevo'
export type EmailStatus = 'queued' | 'sent' | 'captured' | 'failed' | 'suppressed' | 'delivered' | 'bounced' | 'complained'

export interface EmailSettings {
  provider: EmailProvider
  from: string | null
  replyTo: string | null
  smtp: { host: string | null; port: number | null; secure: boolean; user: string | null; requireTls: boolean | null; authMethod: 'PLAIN' | 'LOGIN' | null }
  postmark: { stream: string }
  ses: { region: string; accessKeyId: string | null; configurationSet: string | null; topicArn?: string | null }
  mailgun: { domain: string | null; region: 'us' | 'eu' }
  sendgrid: { webhookPublicKey: string | null }
  sandbox: { enabled: boolean; to: string[] }
  debug: { until: string | null; active?: boolean }
  log: { storeBodies: boolean; bodyDays: number; retentionDays: number; maskRecipients: boolean }
  rateLimitPerHour: number
  branding: { name: string | null; logoUrl: string | null; accentColor: string | null; footer: string | null }
  domain: { dkimSelector: string | null }
}
export interface SecretState { set: boolean; hint: string | null; updatedAt: string | null }
export interface EmailSettingsView {
  settings: EmailSettings
  secrets: Record<string, SecretState>
  ready: boolean
  missing: string[]
  problem: { code: string; message: string; hint?: string } | null
  effective: { provider: string; from: string; replyTo: string | null; delivers: boolean; inherited: boolean; /** 0.22: whose transport sends: the project's own, its organization's or the server's */ level?: TransportLevel }
  /** 0.22 (TES-333): what "Inherit" sends through: the organization's transport when it has one, else the server's. */
  inherits?: { level: 'organization' | 'server'; organization: { id: string; name: string } | null; transport: string; host: string | null; label: string; from: string; delivers: boolean; problem: { code: string; message: string; hint: string | null } | null }
  instance: { transport: string; from: string; delivers: boolean; /** 0.19: stored (Server admin › Email) or default */ source?: 'stored' | 'default' }
  /** TES-298: delivery status from the settings and the email log (the last email that reached a transport). */
  status?: { mode: string; ok: boolean; message: string; hint: string | null; failed24h: number; last: { id: string; status: EmailStatus; at: string; error: EmailError | null } | null }
  /** Delivery-event webhooks: the URL each provider posts to. */
  events: { tokenSet: boolean; urls: Record<string, string>; auth: Record<string, string> }
  updatedAt: string | null
  /** TES-692: a PATCH with dryRun (nothing saved) and verify (the connection check of the project's own transport). */
  dryRun?: boolean
  verify?: VerifyResult | null
}
export interface EmailError { code: string; message: string; hint?: string; permanent?: boolean }
export interface EmailMessage {
  id: string; projectId: string | null; status: EmailStatus; source: string; ref: Record<string, unknown> | null; tag: string | null
  from: string; replyTo: string | null; to: string[]; originalTo: string[] | null; subject: string; provider: string; providerMessageId: string | null
  attempts: number; nextAttemptAt: string | null; error: EmailError | null; hasBody: boolean; hasTranscript: boolean; sensitive: boolean
  createdAt: string; updatedAt: string; sentAt: string | null
  /** 0.22 (TES-333): which level's transport sent it (null before 0.22), and the organization whose transport it was. */
  level?: TransportLevel | null; organizationId?: string | null
}
export type TransportLevel = 'project' | 'organization' | 'server'
export const LEVEL_LABEL: Record<TransportLevel, string> = { project: 'Project transport', organization: 'Organization transport', server: 'Server transport' }
export interface EmailEvent { id: string; type: string; provider: string; recipient: string | null; detail: string | null; occurredAt: string }
export interface EmailDetail { message: EmailMessage; events: EmailEvent[]; transcript: string[]; body: { text: string; html?: string } | null; bodyHidden?: string; bodyNotStored?: boolean }
/** `masked` (TES-604): the address is shown as j***@example.com (to everyone but project admins). */
export interface EmailSuppression { address: string; reason: 'bounce' | 'complaint' | 'manual'; detail: string | null; messageId: string | null; createdBy: string | null; createdAt: string; masked?: boolean }
/**
 * TES-692: one named step of a connection check or a test email (SMTP: connect, greeting, tls, auth, sender, recipients,
 * message; a provider: key, access, sender, message; the dev inbox and the server log: local). Skipped steps were not run.
 */
export interface CheckStep { id: string; title: string; status: 'ok' | 'warn' | 'fail' | 'skipped'; message: string; hint?: string }
export interface TestResult { ok: boolean; message: EmailMessage; transcript: string[]; error: EmailError | null; /** TES-692 */ steps?: CheckStep[] }
export interface DomainCheck { domain: string; status: 'pass' | 'warn' | 'fail'; checks: { id: string; status: 'pass' | 'warn' | 'fail'; summary: string; records: string[]; hint?: string; selector?: string }[]; checkedAt: string }
export interface LogPage { messages: EmailMessage[]; counts: Record<string, number>; /** TES-364: the paging fields */ total?: number; page?: number; pages?: number; pageSize?: number
  /** TES-799: the templates (tags) of the log's emails with their counts, for the Template filter. */
  templates?: { template: string; count: number }[] }

/** TES-799: the log's Template filter (`template=a,b`, the email's tag) and, for admins, the address filter (`to`, a part of an address). */
export const TEMPLATE_DIM = { id: 'template', label: 'Template', hint: 'Which email it is: a notice, an invitation, a form’s confirmation', mono: true }
export const ADDRESS_DIM = { id: 'to', label: 'Recipient', hint: 'An address or a part of one', single: true, mono: true }
export const templateFacets = (page: LogPage | undefined) => page?.templates?.map((t) => ({ value: t.template, label: t.template, count: t.count }))

/** `api` providers send over the provider's HTTP API and report delivery events. */
export const PROVIDERS: { id: EmailProvider; label: string; description: string; api?: boolean }[] = [
  { id: 'inherit', label: 'Inherit', description: 'The organization\'s transport when it has one (Organization settings › Email), else the server\'s (Server admin › Email).' },
  { id: 'capture', label: 'Dev inbox', description: 'Keep every email here in the Studio; nothing is delivered. For local development.' },
  { id: 'smtp', label: 'SMTP', description: 'Any mail server or relay: Mailpit, Gmail, Microsoft 365, your host.' },
  { id: 'resend', label: 'Resend', description: 'Resend API with an API key; delivery events through signed webhooks.', api: true },
  { id: 'postmark', label: 'Postmark', description: 'Postmark server token and message stream.', api: true },
  { id: 'ses', label: 'Amazon SES', description: 'SES v2 API with an IAM access key.', api: true },
  { id: 'mailgun', label: 'Mailgun', description: 'Mailgun API key and sending domain (US or EU).', api: true },
  { id: 'sendgrid', label: 'SendGrid', description: 'SendGrid API key.', api: true },
  { id: 'brevo', label: 'Brevo', description: 'Brevo (Sendinblue) API key.', api: true },
  { id: 'log', label: 'Server log only', description: 'Write the envelope to the server log; nothing is delivered and no text is printed.' },
]
export const providerLabel = (id: string) => PROVIDERS.find((p) => p.id === id)?.label ?? (id === 'memory' ? 'Memory (tests)' : id)

export const STATUS_META: Record<EmailStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'info' }, sent: { label: 'Sent', tone: 'ok' }, captured: { label: 'Dev inbox', tone: 'violet' }, delivered: { label: 'Delivered', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' }, bounced: { label: 'Bounced', tone: 'bad' }, complained: { label: 'Spam complaint', tone: 'bad' }, suppressed: { label: 'Suppressed', tone: 'warn' },
}
/** TES-820: a message's status as people read it: a kept message says where it was kept (the dev inbox or the server log). */
export const statusLabel = (m: { status: EmailStatus; provider?: string }) => (m.status === 'captured' && m.provider === 'log' ? 'Server log' : STATUS_META[m.status]?.label ?? m.status)
/** The emails of the last 24 hours by status, as one line: `3 delivered · 1 failed`. */
export const logSummary = (log: Record<string, number> | undefined) => Object.entries(log ?? {}).map(([k, n]) => `${n} ${STATUS_META[k as EmailStatus]?.label.toLowerCase() ?? k}`).join(' · ') || 'No emails'
export const SOURCE_LABEL: Record<string, string> = {
  automation: 'Automation', form: 'Form', alert: 'Automation alert', analytics: 'Analytics alert', invite: 'Invitation', account: 'Account', test: 'Test', plugin: 'Plugin', resend: 'Resent', system: 'Server notice', notification: 'Notification', // TES-530
}

/** What a logged email is, by its tag (account emails and server, organization and person notices), else its source. */
const MAIL_KIND: Record<string, string> = {
  invite: 'Invitation', reset: 'Password reset', 'email-change': 'Email change', 'email-change-notice': 'Email change notice', 'security-notice': 'Security notice', test: 'Test',
  'backups.failed': 'Backup failed', 'server.disk': 'Disk almost full', 'tokens.expiring': 'Token expiring', 'organizations.quota': 'Quota near limit', 'organizations.backups': 'Backups need attention', // TES-530: server and organization notices
  'notifications.digest': 'Daily digest', 'server.security': 'Security release', 'server.updates': 'Server update', 'server.certificate': 'Certificate expiring', 'server.domain': 'Site address moved', // TES-530 (0.77)
}
export const mailKindOf = (m: Pick<EmailMessage, 'tag' | 'source'>) => (m.tag && MAIL_KIND[m.tag]) || SOURCE_LABEL[m.source] || m.source

export const emailKeys = {
  all: (pid: string) => ['email', pid] as const,
  settings: (pid: string) => ['email', pid, 'settings'] as const,
  log: (pid: string, scope: string, filter: Record<string, string>) => ['email', pid, 'log', scope, filter] as const,
  message: (pid: string, scope: string, id: string) => ['email', pid, 'message', scope, id] as const,
  suppressions: (pid: string) => ['email', pid, 'suppressions'] as const,
}

export function emailApi(pid: string) {
  const base = `/v1/projects/${pid}/email`
  return {
    settings: () => api<EmailSettingsView>(base),
    save: (patch: unknown) => api<EmailSettingsView>(base, { method: 'PATCH', body: patch }),
    /** TES-692: Check connection: the saved own transport, connected and logged in; nothing is sent or saved. */
    check: () => api<EmailSettingsView>(base, { method: 'PATCH', body: { dryRun: true, verify: true } }).then((r) => r.verify ?? null),
    test: (to: string, settings?: unknown) => api<TestResult>(`${base}/test`, { body: { to, ...(settings ? { settings } : {}) } }),
    /** scope "instance" lists account emails (instance admins). */
    log: (scope: 'project' | 'instance', filter: Record<string, string | undefined>) => api<LogPage>(scope === 'instance' ? '/v1/instance/email/messages' : `${base}/messages`, { query: filter }),
    message: (scope: 'project' | 'instance', id: string) => api<EmailDetail>(scope === 'instance' ? `/v1/instance/email/messages/${encodeURIComponent(id)}` : `${base}/messages/${encodeURIComponent(id)}`),
    resend: (id: string) => api<{ message: EmailMessage }>(`${base}/messages/${encodeURIComponent(id)}/resend`, { method: 'POST' }),
    /** The newest 200 suppressed addresses, or those containing `q`. */
    suppressions: (q?: string) => api<{ suppressions: EmailSuppression[] }>(`${base}/suppressions${q ? `?q=${encodeURIComponent(q)}` : ''}`).then((r) => r.suppressions),
    suppress: (address: string, detail?: string) => api<{ address: string; created: boolean }>(`${base}/suppressions`, { body: { address, ...(detail ? { detail } : {}) } }),
    unsuppress: (address: string) => api(`${base}/suppressions/${encodeURIComponent(address)}`, { method: 'DELETE' }),
    rotateToken: () => api<{ token: string; urls: Record<string, string> }>(`${base}/events-token`, { method: 'POST' }),
    domainCheck: (domain?: string, selector?: string) => api<DomainCheck>(`${base}/domain-check`, { body: { ...(domain ? { domain } : {}), ...(selector ? { selector } : {}) } }),
  }
}

export const useEmailSettings = (pid: string) => useQuery({ queryKey: emailKeys.settings(pid), queryFn: () => emailApi(pid).settings(), staleTime: 15_000 })

// ------------------------------------------------------------------------------------------------ 0.19 (WS-Q): Server admin › Email
// The server's transport (GET|PATCH|DELETE /v1/instance/email) and the account-email log (/v1/instance/email/messages).
export type InstanceKind = 'smtp' | 'capture' | 'log' | 'resend' | 'postmark' | 'ses' | 'mailgun' | 'sendgrid' | 'brevo'
export type SmtpSecurity = 'starttls' | 'tls' | 'none'
export interface InstanceEmailSettings {
  kind: InstanceKind
  fromName: string | null
  fromAddress: string | null
  replyTo: string | null
  smtp: { host: string | null; port: number | null; security: SmtpSecurity; username: string | null; timeoutSeconds: number; authMethod: 'PLAIN' | 'LOGIN' | null }
  postmark: { stream: string }
  ses: { region: string; accessKeyId: string | null; configurationSet: string | null }
  mailgun: { domain: string | null; region: 'us' | 'eu' }
}
/** TES-692: `status` is the verdict of `steps` (warn: the connection works with a limit). */
export interface VerifyResult { ok: true; kind: string; status?: 'ok' | 'warn'; summary: string; steps?: CheckStep[]; transcript: string[]; details: Record<string, unknown> }
export interface InstanceEmailView {
  source: 'stored' | 'default'
  settings: InstanceEmailSettings
  secrets: Record<string, SecretState>
  effective: { transport: string; configured: string; from: string; replyTo: string | null; delivers: boolean }
  problem: { code: string; message: string; hint: string | null } | null
  defaultKind: InstanceKind
  kinds: { id: InstanceKind; label: string; api: boolean }[]
  updatedAt: string | null
  /** TES-655: organizations may send through their own transport (false: every organization uses this one). */
  organizations: boolean
  updatedBy: string | null
  log?: Record<string, number>
  dryRun?: boolean
  verify?: VerifyResult | null
  test?: TestResult | null
}

export const KIND_INFO: Record<InstanceKind, { label: string; description: string }> = {
  smtp: { label: 'SMTP', description: 'Any mail server or relay: Gmail and Google Workspace, Microsoft 365, Mailgun, your host, a local relay.' },
  capture: { label: 'Dev inbox', description: 'Keep every email in the log below; nothing is delivered. For development.' },
  log: { label: 'Server log', description: 'Print emails to the server log; nothing is delivered.' },
  resend: { label: 'Resend', description: 'Resend API key.' },
  postmark: { label: 'Postmark', description: 'Postmark server token and message stream.' },
  ses: { label: 'Amazon SES', description: 'SES v2 API with an IAM access key.' },
  mailgun: { label: 'Mailgun', description: 'Mailgun API key and sending domain (US or EU).' },
  sendgrid: { label: 'SendGrid', description: 'SendGrid API key.' },
  brevo: { label: 'Brevo', description: 'Brevo (Sendinblue) API key.' },
}

export const instanceEmailKeys = {
  settings: ['instance-email'] as const,
  log: (filter: Record<string, string>) => ['instance-email', 'log', filter] as const,
  message: (id: string) => ['instance-email', 'message', id] as const,
}

export const instanceEmailApi = {
  get: () => api<InstanceEmailView>('/v1/instance/email'),
  put: (body: Record<string, unknown>) => api<InstanceEmailView>('/v1/instance/email', { method: 'PATCH', body }),
  reset: (proof: { currentPassword?: string; code?: string } = {}) => api<InstanceEmailView>('/v1/instance/email', { method: 'DELETE', body: proof }),
  /** A test email through the saved transport; nothing is saved. */
  test: (to: string) => api<TestResult>('/v1/instance/email/test', { method: 'POST', body: { to } }),
  log: (filter: Record<string, string | undefined>) => api<LogPage>('/v1/instance/email/messages', { query: filter }),
  message: (id: string) => api<EmailDetail>(`/v1/instance/email/messages/${encodeURIComponent(id)}`),
  resend: (id: string) => api<{ message: EmailMessage }>(`/v1/instance/email/messages/${encodeURIComponent(id)}/resend`, { method: 'POST' }),
}
export const useInstanceEmail = () => useQuery({ queryKey: instanceEmailKeys.settings, queryFn: instanceEmailApi.get, staleTime: 10_000 })

// ------------------------------------------------------------------------------------------------ 0.22 (TES-333): organization email
// GET|PATCH|DELETE /v1/organizations/:oid/email (organization administrators). Same settings shape as Server admin › Email.
export type OrgEmailKind = Exclude<InstanceKind, 'capture' | 'log'>
export interface OrgEmailProject { id: string; name: string; provider: string; uses: 'organization' | 'project' | 'server' }
export interface OrgEmailView {
  source: 'stored' | 'none'
  locked: boolean
  /** An instance admin turned organization transports off (Server admin › Email, TES-655). */
  lock: { reason: 'off' } | null
  settings: InstanceEmailSettings
  secrets: Record<string, SecretState>
  effective: { level: 'organization' | 'server'; transport: string; label: string; from: string; replyTo: string | null; delivers: boolean; ready: boolean }
  problem: { code: string; message: string; hint: string | null } | null
  server: { transport: string; label: string; from: string; delivers: boolean; source: 'stored' | 'default' }
  invitations: { level: 'organization' | 'server' }
  kinds: { id: OrgEmailKind; label: string; api: boolean }[]
  privateNetwork: boolean
  projects: OrgEmailProject[]
  log: Record<string, number>
  suspended: boolean
  updatedAt: string | null
  updatedBy: string | null
  dryRun?: boolean
  verify?: VerifyResult | null
  test?: TestResult | null
}
export const orgEmailKeys = {
  settings: (oid: string) => ['organization', oid, 'email'] as const,
  // TES-530 (0.77): the organization's own mail (GET /v1/organizations/:oid/email/messages[/:id]).
  log: (oid: string, filter: Record<string, string>) => ['organization', oid, 'email', 'log', filter] as const,
  message: (oid: string, id: string) => ['organization', oid, 'email', 'message', id] as const,
}
export const orgEmailApi = (oid: string) => {
  const path = `/v1/organizations/${encodeURIComponent(oid)}/email`
  return {
    get: () => api<OrgEmailView>(path),
    put: (body: Record<string, unknown>) => api<OrgEmailView>(path, { method: 'PATCH', body }),
    reset: () => api<OrgEmailView>(path, { method: 'DELETE' }),
    /** A test email through the transport in use (the organization's, or the server's while it has none). */
    test: (to: string) => api<TestResult & { through: 'organization' | 'server' }>(`${path}/test`, { method: 'POST', body: { to } }),
    log: (filter: Record<string, string | undefined>) => api<LogPage>(`${path}/messages`, { query: filter }),
    message: (id: string) => api<EmailDetail>(`${path}/messages/${encodeURIComponent(id)}`),
  }
}
export const useOrgEmail = (oid: string) => useQuery({ queryKey: orgEmailKeys.settings(oid), queryFn: () => orgEmailApi(oid).get(), staleTime: 10_000 })
