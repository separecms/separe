// TES-518 (milestone 4): what the built-in widgets of the three scopes share: the period setting, the document types
// setting, a rows setting, and the project context of a widget.
import type { Permission } from '../../store/types.ts'
import type { Ctx } from '../../content/service.ts'
import type { DashboardWidgetDef, JsonSchema, WidgetContext } from '../types.ts'

export const enc = encodeURIComponent

/** The periods a widget's `period` setting offers (the activity log's and analytics' ranges). */
export const PERIODS = ['24h', '7d', '30d', '90d'] as const
export const period = (def: (typeof PERIODS)[number]): JsonSchema => ({ type: 'string', enum: [...PERIODS], default: def, title: 'Period', description: 'How far back the widget looks' })
/** `x-options: "types"`: the Studio offers the project's document types the viewer can read. */
export const typesSetting: JsonSchema = { type: 'array', items: { type: 'string' }, maxItems: 50, title: 'Document types', description: 'Only these types. Leave it empty for every type you can read', 'x-options': 'types' }
/** How many rows a list widget shows. */
export const rows = (def: number, min = 3, max = 20): JsonSchema => ({ type: 'integer', minimum: min, maximum: max, default: def, title: 'Rows', description: 'How many items to list' })
/** A settings schema of these properties (nothing else is accepted). */
export const settingsOf = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: 'object', additionalProperties: false, properties })

/** The content context of a project widget: the project, the dataset and the viewer's access. */
export const pctx = (ctx: WidgetContext): Ctx => ({ project: ctx.project!, ds: ctx.dataset!, access: ctx.projectAccess! })
export const pid = (ctx: WidgetContext) => enc(ctx.project!.id)
export const projectCan = (perm: Permission) => (a: { can(p: string): boolean }) => a.can(perm)
export const limitOf = (s: Record<string, unknown>, def: number) => (typeof s.limit === 'number' && Number.isInteger(s.limit) ? s.limit : def)

/** TES-819: a Studio link of the widget's project and dataset (digest sections link back to the Studio). */
export const studioLink = (ctx: WidgetContext, path = '') =>
  `${ctx.app.config.publicUrl.replace(/\/$/, '')}/admin/p/${enc(ctx.project!.id)}/${enc(ctx.dataset!.name)}${path ? `/${path}` : ''}`
/** TES-819: a Studio link of the widget's organization. */
export const organizationLink = (ctx: WidgetContext, path = '') => `${ctx.app.config.publicUrl.replace(/\/$/, '')}/admin/organizations/${enc(ctx.id!)}${path ? `/${path}` : ''}`
/** TES-819: the widget period preset closest to a digest period (widgets whose routes take a preset range). */
export function nearestPeriod(ms: number): (typeof PERIODS)[number] {
  return ms <= 1.5 * 864e5 ? '24h' : ms <= 10 * 864e5 ? '7d' : ms <= 45 * 864e5 ? '30d' : '90d'
}

/** The Text widget (TES-725): a Markdown note an admin places, on a project dashboard and (TES-817 K3) an organization's. */
export const textWidget = (scope: 'project' | 'organization'): DashboardWidgetDef => ({
  id: 'text', scope, title: 'Text', category: 'editorial', width: 6, repeatable: true, inDefault: false,
  description: 'A note for everyone who opens the dashboard: Markdown text (headings, lists, links, bold), such as the team\'s house rules or this week\'s focus.',
  settings: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', minLength: 1, maxLength: 4000, title: 'Text', description: 'Markdown: # headings, - lists, **bold**, [links](https://…)', 'x-widget': 'markdown' } } },
  data: (_ctx, s) => ({ text: String(s.text ?? '') }),
  // TES-819: in a digest, the admin's paragraph as written; it never counts as news (a digest of text only is empty).
  digest: (_ctx, s) => ({ empty: false, note: true, blocks: [{ kind: 'text', markdown: String(s.text ?? '') }] }),
})
