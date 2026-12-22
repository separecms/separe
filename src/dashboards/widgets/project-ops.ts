// TES-819: the core's project widget made for digests first: email delivery. It reads the HTTP route the Studio screen
// reads, as the viewer (ctx.call), so the route's checks apply: a section never tells a recipient more than they could
// open themselves. The modules' widgets of this kind are in ./ai.ts, ./automations.ts and ./comments.ts.
//
//   email-delivery     emails that failed, bounced or were complained about in the period (email:read)
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { SCAN, enc, inPeriod, limitOf, nothing, period, pid, rows, settingsOf, span, studioLink } from './shared.ts'

// ------------------------------------------------------------------------------------------------ email

const UNDELIVERED = ['failed', 'bounced', 'complained']
async function emailDelivery(ctx: WidgetContext, s: Record<string, unknown>, p: { from: string; to: string }) {
  const r = await ctx.call<{ messages?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/email/messages`, query: { status: UNDELIVERED.join(','), page: '1', pageSize: String(SCAN), sort: 'time', order: 'desc' } })
  const bad = (r.messages ?? []).filter((m) => inPeriod(m.createdAt, p))
  // Every message of the period, by status (the log's own counts; recipients stay masked as the route masks them).
  const counts = ctx.app.email.store.counts(ctx.project!.id, p.from)
  const sent = (counts.sent ?? 0) + (counts.delivered ?? 0)
  const by = (st: string) => bad.filter((m) => m.status === st).length
  return {
    sent, failed: by('failed'), bounced: by('bounced'), complained: by('complained'), queued: counts.queued ?? 0,
    messages: bad.slice(0, limitOf(s, 5)).map((m) => ({ id: m.id, status: m.status, subject: String(m.subject ?? ''), to: Array.isArray(m.to) ? m.to.join(', ') : String(m.to ?? ''), error: m.error ? String(m.error.message ?? m.error).slice(0, 200) : null, createdAt: m.createdAt })),
  }
}

// ------------------------------------------------------------------------------------------------ the widgets

export const OPS_WIDGETS: DashboardWidgetDef[] = [
  {
    id: 'email-delivery', scope: 'project', title: 'Email delivery', category: 'technical', width: 6, inDefault: false,
    description: 'The project\'s emails in the period: how many went out, and the ones that failed, bounced or drew a complaint, newest first with the error (recipients masked as in the email log).',
    settings: settingsOf({ period: period('7d'), limit: rows(5, 3, 10) }),
    visible: (a) => a.can('email:read'),
    data: async (ctx, s) => ({ period: s.period ?? '7d', ...(await emailDelivery(ctx, s, span(s))) }),
    digest: async (ctx, s, p) => {
      const d = await emailDelivery(ctx, s, p)
      const bad = d.failed + d.bounced + d.complained
      if (!bad) return nothing()
      return {
        empty: false,
        blocks: [
          { kind: 'counts', counts: [{ label: 'Sent', value: d.sent }, { label: 'Failed', value: d.failed }, { label: 'Bounced', value: d.bounced }, ...(d.complained ? [{ label: 'Complaints', value: d.complained }] : [])] },
          { kind: 'list', items: d.messages.map((m) => ({ label: `${m.status} · ${m.to}`, text: `${m.subject || '(no subject)'}${m.error ? `: ${m.error}` : ''}`, url: studioLink(ctx, `email/log/${enc(m.id)}`) })), more: Math.max(0, bad - d.messages.length) },
        ],
        link: { label: 'Open the email log', url: studioLink(ctx, 'email') },
      }
    },
  },
]
