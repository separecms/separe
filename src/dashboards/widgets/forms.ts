// TES-894: the forms module's dashboard widget (src/dashboards/registry.ts).
import { formSummaries } from '../../forms/submissions.ts'
import type { DashboardWidgetDef } from '../types.ts'
import { enc, nothing, pctx, studioLink, withDigest } from './shared.ts'

export const FORM_WIDGETS: DashboardWidgetDef[] = [
  withDigest({
    id: 'submissions', before: 'quick-links', scope: 'project', title: 'Submissions', category: 'editorial', width: 6,
    description: 'Form submissions at a glance: how many are new and the forms with the most new ones.',
    visible: (a) => a.can('content:read') && a.moduleOn('forms'),
    data: (ctx) => {
      const forms = formSummaries(ctx.app, pctx(ctx))
      return { dataset: ctx.dataset!.name, unread: forms.reduce((n, f) => n + (f.unread ?? 0), 0), forms }
    },
  }, async (ctx, s, _p, data) => {
    // New submissions (the first status of each form) wait for someone; never a field value (personal data stays in the Studio).
    const d = await data(s)
    const forms = (d.forms as Record<string, any>[]).filter((f) => f.unread > 0)
    if (!forms.length) return nothing()
    return {
      empty: false,
      blocks: [{ kind: 'counts', counts: forms.slice(0, 6).map((f) => ({ label: `New in ${f.title}`, value: f.unread })) }],
      link: { label: 'Open Submissions', url: studioLink(ctx, `submissions/${enc(forms[0].type)}`) },
    }
  }),
]
