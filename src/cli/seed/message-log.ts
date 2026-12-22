// TES-941: a week of messages of several projects and both organizations for Server admin › Message log
// (docs/getting-started/demo/what-the-demo-shows.md, checked by test/demo-showcase.test.ts and
// e2e/tests/message-log.spec.ts): order confirmations of the shop, some refused by the mail server, applications of the
// careers site, invitations and notices of the organizations, and the channel messages of the Acme website, one failed.
// History only: the rows are written as finished, so no worker picks them up and nothing is sent. The addresses are
// example.com.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import { emailService } from '../../email/service.ts'
import { notifications } from '../../notifications/service.ts'
import type { Message } from '../../channels/types.ts'
import { secretKeyMaterial } from '../../lib/secrets.ts'
import { newId } from '../../lib/ids.ts'

const HOUR = 3_600_000
const REFUSED = { code: 'email_rejected', message: 'The mail server refused the message: 550 5.7.1 Sender address is not verified', hint: 'Verify the sending domain with your provider, then send the email again' }
const TIMEOUT = { code: 'email_timeout', message: 'The mail server did not answer in 20 seconds', hint: 'Check the host and the port in Settings › Email' }

export interface MessageLogSeed {
  shop?: string
  careers?: string
  acme?: { organizationId: string; projectId: string }
  demoOrganizationId?: string
  owner: User
  now?: number
}
type Mail = { hoursAgo: number; projectId?: string; organizationId?: string; source: string; tag: string; to: string; subject: string; text?: string; sensitive?: boolean; error?: typeof REFUSED; bounced?: boolean }

export function seedMessageLog(app: App, o: MessageLogSeed): { emails: number; deliveries: number } {
  const now = o.now ?? Date.now()
  const at = (hoursAgo: number) => new Date(now - hoursAgo * HOUR).toISOString()
  const mail: Mail[] = []
  if (o.shop) {
    const people = ['nora', 'emil', 'ada', 'jonas', 'lucia', 'marek', 'sofia', 'pavel', 'greta', 'theo', 'ines', 'oskar']
    people.forEach((who, i) => mail.push({ hoursAgo: 5 + i * 12, projectId: o.shop, source: 'form', tag: 'order-confirmation', to: `${who}@example.com`, subject: `Your order #${2041 - i}`,
      text: `Thank you for your order #${2041 - i}. We will write again when it ships.`, error: i % 3 === 0 ? REFUSED : undefined }))
    mail.push({ hoursAgo: 30, projectId: o.shop, source: 'automation', tag: 'low-stock', to: 'warehouse@example.com', subject: 'Low stock: two products', text: 'Two products have fewer than five pieces left.' })
  }
  if (o.careers) {
    ;['Editor', 'Support engineer', 'Designer', 'Office manager'].forEach((job, i) => mail.push({ hoursAgo: 9 + i * 31, projectId: o.careers, source: 'form', tag: 'application-received', to: `applicant${i + 1}@example.com`,
      subject: `We have your application: ${job}`, text: 'Thank you. We read every application and answer within two weeks.', bounced: i === 2 }))
  }
  if (o.acme) {
    mail.push({ hoursAgo: 14, organizationId: o.acme.organizationId, source: 'invite', tag: 'invite', to: 'new.colleague@example.com', subject: 'Join Acme Agency', sensitive: true })
    mail.push({ hoursAgo: 52, organizationId: o.acme.organizationId, source: 'system', tag: 'organizations.quota', to: 'acme@example.com', subject: 'Acme Agency is close to its project limit', text: 'Two of three projects are in use.' })
    mail.push({ hoursAgo: 75, projectId: o.acme.projectId, source: 'form', tag: 'contact', to: 'office@example.com', subject: 'New message from the website', text: 'Somebody asked for a call.', error: TIMEOUT })
  }
  if (o.demoOrganizationId) mail.push({ hoursAgo: 80, organizationId: o.demoOrganizationId, source: 'system', tag: 'organizations.backups', to: o.owner.email, subject: 'Backups need attention', text: 'One project has no backup yet.' })
  mail.push({ hoursAgo: 26, source: 'account', tag: 'security-notice', to: o.owner.email, subject: 'New sign-in to your account', text: 'Somebody signed in from a new device.' })
  mail.push({ hoursAgo: 58, source: 'account', tag: 'reset', to: 'mira@example.com', subject: 'Reset your password', sensitive: true })

  const email = emailService(app)
  for (const m of mail) {
    const id = newId('eml'), when = at(m.hoursAgo)
    const error = m.error ?? (m.bounced ? { code: 'email_bounced', message: 'The mailbox does not exist', hint: 'Check the address with the person' } : null)
    email.store.insertMessage({
      id, projectId: m.projectId ?? null, status: m.error ? 'failed' : m.bounced ? 'bounced' : 'sent', source: m.source, ref: null, tag: m.tag, idempotencyKey: null, from: 'Separe <no-reply@example.com>', replyTo: null, to: [m.to], originalTo: null,
      subject: m.subject, body: null, provider: 'smtp', providerMessageId: null, attempts: m.error ? 5 : 1, nextAttemptAt: null, leaseUntil: null, error, transcript: null,
      sensitive: !!m.sensitive, createdAt: when, sentAt: m.error ? null : when, level: 'server', organizationId: m.organizationId ?? null,
    })
    if (m.bounced) email.store.insertEvent({ id: newId('eev'), projectId: m.projectId!, messageId: id, provider: 'smtp', type: 'bounced', recipient: m.to, detail: '550 5.1.1 No such user', dedupeKey: id, occurredAt: at(m.hoursAgo - 0.1) })
  }
  return { emails: mail.length, deliveries: o.acme ? seedDeliveries(app, o.acme.projectId, o.owner, at) : 0 }
}

/** The Acme website's channel: a signed webhook on a server that can seal secrets, else an email channel. */
function seedDeliveries(app: App, projectId: string, user: User, at: (hoursAgo: number) => string): number {
  const svc = notifications(app)
  const owner = { level: 'project' as const, organizationId: null, projectId }
  if (svc.channels(owner).length) return 0
  const actor = { kind: 'user' as const, user }
  const channel = svc.upsertChannel(owner, null, secretKeyMaterial() ? { name: 'Studio chat (sample)', kind: 'webhook', url: 'https://hooks.example.com/separe-acme' }
    : { name: 'Studio inbox (sample)', kind: 'email', addresses: ['studio@example.com'] }, actor).channel.id
  const rule = svc.upsertRule(owner, null, { name: 'Published pages', enabled: false, channels: [channel], filters: { action: ['document.published'] }, batchSeconds: 60 }, actor).rule.id
  const rows: [hoursAgo: number, title: string, failed?: boolean][] = [[3, 'Published: Autumn offer', true], [28, 'Published: Our team'], [49, 'Published: Services'], [97, 'Published: Welcome to Acme']]
  for (const [hoursAgo, title, failed] of rows) {
    const message: Message = { title, text: `Acme Admin published “${title.slice(11)}”.`, url: null, lines: [], more: 0 }
    const id = svc.store.insertDelivery({ channelId: channel, ruleId: rule, status: failed ? 'failed' : 'sent', batchKey: null, events: [], eventCount: 1, message, nextAttemptAt: null })
    svc.store.finish(id, failed ? { status: 'failed', nextAttemptAt: null, httpStatus: 503, error: 'The channel answered 503: service unavailable' } : { status: 'sent', nextAttemptAt: null, httpStatus: 200, response: 'ok' })
    app.admin.db.prepare('UPDATE notification_deliveries SET created_at = ?, completed_at = ?, attempts = ? WHERE id = ?').run(at(hoursAgo), at(hoursAgo - (failed ? 2 : 0.01)), failed ? 6 : 1, id)
  }
  return rows.length
}
