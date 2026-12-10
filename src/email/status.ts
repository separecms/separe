// TES-298: one answer to "do this project's emails arrive?", from the project's email settings (WS-N) and the email
// log, not only the instance transport. Used by the Getting started checklist, `separe doctor` / GET
// /v1/instance/doctor (check `project_email`), the analytics alert settings and the email settings view.
// Pure: callers pass the stored settings, the names of the stored credentials and the last logged outcome, so the
// doctor can compute it from raw rows (CLI, either database) and the server from the EmailService.
import { missingFor, withDefaults } from './settings.ts'
import { deliversVia } from './mailer.ts'

type EmailMode = 'delivers' | 'sandbox' | 'failing' | 'not_configured' | 'dev_inbox' | 'log' | 'memory'

interface EmailOutcome {
  id: string
  status: string
  source: string
  provider: string
  at: string
  error: { code?: string; message: string; hint?: string } | null
}

export interface EmailDeliveryStatus {
  /** delivers: real email to the real recipients; the other modes say what stands in the way. */
  mode: EmailMode
  /** mode === 'delivers' (the checklist item is done). */
  ok: boolean
  /** The effective provider hands messages to a real mail service (the sandbox may still redirect them). */
  delivers: boolean
  /** Effective provider: the project's own, or the instance transport when it inherits. */
  provider: string
  inherited: boolean
  from: string
  /** Sandbox addresses when the sandbox redirects every message, else null. */
  sandbox: string[] | null
  /** Settings the provider cannot send without. */
  missing: string[]
  /** The last message of the project's log that reached a transport (account emails and suppressed ones excluded). */
  last: EmailOutcome | null
  /** Messages that failed in the last 24 hours. */
  failed24h: number
  /** The instance transport (invitations and password resets always use it). */
  instance: { transport: string; delivers: boolean }
  /** One sentence for people and agents. */
  message: string
  /** The next step, when there is one. */
  hint: string | null
}

const LABEL: Record<string, string> = {
  smtp: 'SMTP', resend: 'Resend', postmark: 'Postmark', ses: 'Amazon SES', mailgun: 'Mailgun', sendgrid: 'SendGrid', brevo: 'Brevo',
  capture: 'the dev inbox', log: 'the server log', memory: 'memory',
}
export const providerName = (p: string) => LABEL[p] ?? p

/**
 * TES-758: where emails go while the transport delivers nothing, in plain words (never the transport's internal name,
 * such as "capture"). `log`: where the dev inbox is shown (a project's Email log, or Server admin › Email).
 */
export function undeliveredText(provider: string, log = 'the Email log'): string {
  return provider === 'capture' ? `Emails go to the dev inbox (${log}); nobody receives them`
    : provider === 'log' ? 'Emails are written to the server log; nobody receives them'
      : provider === 'memory' ? 'Emails are kept in memory (test transport); nobody receives them'
        : 'Emails stay on the server; nobody receives them'
}

/** SQL (both databases) for the last outcome: `?` = project id. */
export const LAST_OUTCOME_SQL = `SELECT id, status, source, provider, error, created_at FROM email_messages
  WHERE project_id = ? AND sensitive = 0 AND status <> 'suppressed' AND NOT (status = 'queued' AND error IS NULL)
  ORDER BY created_at DESC, id DESC LIMIT 1`
/** SQL for failures since a time: `?` = project id, ISO time. */
export const FAILED_SINCE_SQL = `SELECT COUNT(*) AS n FROM email_messages WHERE project_id = ? AND status = 'failed' AND created_at >= ?`

/** A row of LAST_OUTCOME_SQL as an outcome. */
export function outcomeFromRow(r: Record<string, unknown> | undefined): EmailOutcome | null {
  if (!r) return null
  let error: EmailOutcome['error'] = null
  if (typeof r.error === 'string' && r.error) { try { error = JSON.parse(r.error) } catch { error = { message: r.error } } } else if (r.error && typeof r.error === 'object') error = r.error as EmailOutcome['error']
  return { id: String(r.id), status: String(r.status), source: String(r.source), provider: String(r.provider), at: String(r.created_at), error }
}

interface EmailStatusInput {
  /** Stored settings JSON (null = no row: the project inherits the instance transport). */
  settings: unknown
  /** Names of the stored credentials ("resend.apiKey" …). */
  secretKeys: string[]
  /** When the settings were last saved: a failure logged before that does not count (the settings changed since). */
  settingsUpdatedAt?: string | null
  instance: { transport: string; from: string }
  last: EmailOutcome | null
  failed24h?: number
  /** A problem found while building the transport (an undecryptable credential, a blocked SMTP host). */
  problem?: { message: string; hint?: string } | null
  /** 0.22 (TES-333): what "inherit" sends through when it is not the server's transport (the organization's). */
  inheritsFrom?: { transport: string; from: string; label: string }
}

export function emailDeliveryStatus(i: EmailStatusInput): EmailDeliveryStatus {
  const s = withDefaults(i.settings)
  const inherited = s.provider === 'inherit'
  const parent = i.inheritsFrom ?? { ...i.instance, label: 'server default' }
  const provider = inherited ? parent.transport : s.provider
  const from = s.from ?? parent.from
  const local = ['inherit', 'capture', 'log'].includes(s.provider)
  const missing = local ? [] : [...missingFor(s, Object.fromEntries(i.secretKeys.map((k) => [k, 'set']))), ...(s.provider !== 'smtp' && !s.from ? ['from'] : [])]
  const sandbox = s.sandbox.enabled && s.sandbox.to.length ? s.sandbox.to : null
  const delivers = deliversVia(provider)
  const base = { delivers, provider, inherited, from, sandbox, missing, last: i.last, failed24h: i.failed24h ?? 0, instance: { transport: i.instance.transport, delivers: deliversVia(i.instance.transport) } }
  const settingsHint = 'Choose and test a provider in Settings › Email › Delivery (update_settings section email, or PATCH /v1/projects/:pid/email)'
  const out = (mode: EmailMode, message: string, hint: string | null): EmailDeliveryStatus => ({ mode, ok: mode === 'delivers', ...base, message, hint })

  if (missing.length) return out('not_configured', `The ${providerName(provider)} settings are incomplete: ${missing.join(', ')} missing`, `Fill in ${missing.join(', ')} in Settings › Email › Delivery`)
  if (i.problem) return out('not_configured', i.problem.message, i.problem.hint ?? settingsHint)
  if (!delivers) {
    const where = undeliveredText(provider)
    return out(provider === 'capture' ? 'dev_inbox' : provider === 'log' ? 'log' : 'memory', `${where}${inherited ? ` (${parent.label})` : ''}`,
      inherited ? `${settingsHint}, or configure the server transport (Server admin › Email)` : settingsHint)
  }
  const via = `Sending through ${providerName(provider)}${inherited ? ` (${parent.label})` : ''}`
  const last = i.last
  const fresh = last && (!i.settingsUpdatedAt || last.at >= i.settingsUpdatedAt)
  if (last && fresh && (last.status === 'failed' || (last.status === 'queued' && last.error))) {
    const what = last.status === 'failed' ? 'failed' : 'is being retried'
    return out('failing', `${via}, but the last email ${what}: ${last.error?.message ?? 'unknown error'}`,
      last.error?.hint ?? 'Check the credentials in Settings › Email › Delivery and send a test email')
  }
  if (sandbox) return out('sandbox', `${via} in sandbox mode: every email goes to ${sandbox.join(', ')}`, 'Turn the sandbox off in Settings › Email › Delivery when the site goes live')
  const lastNote = !last ? '; nothing sent yet' : last.status === 'delivered' ? '; the last email was delivered' : last.status === 'bounced' ? '; the last email bounced (the recipient address)' : last.status === 'complained' ? '; the last email was marked as spam' : '; the last email was accepted'
  return out('delivers', `${via} from ${from}${lastNote}`, null)
}
