// Typed-in addresses, through the email pipeline of the channel's place (its transport, suppressions, limits and log).
import { isEmail } from '../../email/mailer.ts'
import { channelNotificationEmail } from '../../email/templates.ts'
import { emailEach, SUPPRESSED } from '../email.ts'
import { invalidChannel, type ChannelKindDefinition } from '../kind.ts'

export const MAX_EMAILS = 20

export const email: ChannelKindDefinition = {
  kind: 'email', title: 'Email', settings: ['addresses'],
  needs: `addresses: 1 to ${MAX_EMAILS} email addresses`,
  secrets: () => ({ required: [] }),
  check: (d) => {
    const v = d.keep('addresses')
    const addresses = Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? '').trim().toLowerCase()).filter(Boolean))] : []
    if (!addresses.length || addresses.length > MAX_EMAILS) throw invalidChannel(`addresses is a list of 1 to ${MAX_EMAILS} email addresses`, 'Type the addresses that get these messages, e.g. ["web-team@example.org"]')
    const wrong = addresses.find((x) => !isEmail(x))
    if (wrong) throw invalidChannel(`Not an email address: ${wrong}`, 'Fix or remove that address')
    return { addresses }
  },
  target: (c) => (c.addresses ?? []).join(', '),
  render: (m) => ({ subject: m.title, text: m.text }),
  send: async (ctx, c, o) => {
    const m = o.message
    const brand = c.projectId ? ctx.app.email.brand(c.projectId) : undefined
    const all = await emailEach(ctx.app.email, c.config.addresses ?? [], {
      projectId: c.projectId, organizationId: c.projectId ? null : c.organizationId, source: 'channel', ref: { channelId: c.id, deliveryId: o.id, ...(o.rule ? { ruleId: o.rule.id } : {}) },
      key: (to) => `notification:${o.id}:${to}`,
      message: (to) => channelNotificationEmail({ to, title: m.title, text: m.text, url: m.url, more: m.more, list: m.lines.map((l, i) => ({ label: `${i + 1}`, text: l.text, url: l.url })),
        subtitle: m.subtitle ?? null, facts: m.facts ?? [], rule: o.rule?.name ?? 'Send a test', where: ctx.where, manageUrl: ctx.manageUrl, brand, footer: m.footer ?? null }),
    })
    const failed = all.filter((r) => !r.ok && r.error !== SUPPRESSED)
    const sent = all.length - failed.length
    if (failed.length) return { ok: false, error: failed.map((r) => `${r.to}: ${r.error}`).join('; ').slice(0, 500), response: sent ? `${sent} sent` : null }
    return { ok: true, response: `${sent} email${sent === 1 ? '' : 's'} handed to the email pipeline (see the email log)` }
  },
}
