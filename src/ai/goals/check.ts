// TES-773: the deterministic checks of standing goals. A check finds the documents that miss a goal, in code, with the
// agent's own access (the documents it could fix, never more), over the current content (drafts over published). No
// model is called and nothing is written: what the agent would do about them is the plan of the report (./service.ts).
//
//   query          a GROQ-lite filter, true for each document that misses the goal ("!defined(description)")
//                  (TES-935: or rules picked from the schema, which compile to one, ./rules.ts)
//   validation     documents with validation errors (the stored result of the schema's rules)
//   references     documents that reference a document or asset that does not exist (weak references skipped)
//   translations   translation groups with an outdated or missing translation
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Doc } from '../../query/index.ts'
import { ASSET_TYPES } from '../../schema/builtins.ts'
import { documentTitle } from '../../schema/title.ts'
import { isTemplate } from '../../content/templates.ts'
import { translationsReport } from '../../content/i18n.ts'
import { baseOf } from '../../lib/names.ts'
import { isObj } from '../../lib/json.ts'
import type { GoalSpec, ReportDocument } from './store.ts'
import { filterParams } from './rules.ts'

export const GOAL_CHECK_KINDS = ['query', 'validation', 'references', 'translations'] as const
export type GoalCheckKind = (typeof GOAL_CHECK_KINDS)[number]

export interface CheckResult {
  /** Documents (translations: translation groups) the check looked at. */
  examined: number
  /** How many miss the goal. */
  missing: number
  /** The first `max` of them. */
  documents: ReportDocument[]
}

/** The documents a check reads: its types, else every content document (no assets, no templates), as the agent sees them. */
function candidates(app: App, ctx: Ctx, types: string[] | undefined): Doc[] {
  const view = app.content.viewFor(ctx, 'drafts')
  const docs = types?.length ? types.flatMap((t) => view.byType(t)) : view.all().filter((d) => !ASSET_TYPES.has(d._type))
  return docs.filter((d) => !isTemplate(d) && app.content.canRead(ctx, d))
}

/** The documents a value references strongly (`_ref`, weak references skipped), as base ids. */
function refsOf(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 40 || v === null || typeof v !== 'object') return out
  if (Array.isArray(v)) { for (const x of v) refsOf(x, out, depth + 1); return out }
  const o = v as Record<string, unknown>
  if (typeof o._ref === 'string' && o._ref && o._weak !== true) out.push(baseOf(o._ref))
  for (const x of Object.values(o)) if (isObj(x) || Array.isArray(x)) refsOf(x, out, depth + 1)
  return out
}

/** Run a goal's check in `ctx` (the agent's access in the goal's dataset). Throws a query error for a broken filter. */
export function runCheck(app: App, ctx: Ctx, spec: GoalSpec, max: number): CheckResult {
  const schema = app.schemas.get(ctx.project.id)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const titleOf = (d: Doc) => documentTitle(schema.get(String(d._type)), d, locale, { max: 120 }) || 'Untitled'
  const found: ReportDocument[] = []
  let missing = 0
  const add = (d: ReportDocument) => { missing++; if (found.length < max) found.push(d) }
  if (spec.kind === 'translations') {
    const r = translationsReport(app.content, ctx, undefined)
    let examined = 0
    for (const t of r.types) {
      if (spec.types?.length && !spec.types.includes(t.type)) continue
      for (const g of t.groups) {
        examined++
        if (!g.outdated.length && !g.missing.length) continue
        const why = [g.outdated.length ? `outdated: ${g.outdated.join(', ')}` : '', g.missing.length ? `missing: ${g.missing.join(', ')}` : ''].filter(Boolean).join('; ')
        add({ id: g.id, type: g.type, title: g.title || 'Untitled', why })
      }
    }
    return { examined, missing, documents: found }
  }
  const docs = candidates(app, ctx, spec.types)
  if (spec.kind === 'query') {
    const hits = app.content.evaluateEach(ctx, 'drafts', spec.filter, filterParams(spec.filter, Date.now()), docs)
    docs.forEach((d, i) => { if (hits[i] === true) add({ id: baseOf(d._id), type: String(d._type), title: titleOf(d) }) })
  } else if (spec.kind === 'validation') {
    const byId = new Map(docs.map((d) => [baseOf(d._id), d]))
    const seen = new Set<string>()
    for (const r of app.content.issues(ctx).documents) {
      const id = baseOf(r.id)
      const d = byId.get(id)
      if (!d || seen.has(id)) continue
      seen.add(id)
      const first = (Array.isArray(r.issues) ? r.issues : []).find((x: { level?: string }) => x?.level === 'error') as { path?: string; message?: string } | undefined
      add({ id, type: String(d._type), title: titleOf(d), ...(first?.message ? { why: `${first.path ? `${first.path}: ` : ''}${first.message}`.slice(0, 200) } : {}) })
    }
  } else {
    const raw = app.store.load(ctx.ds)
    for (const d of docs) {
      const gone = [...new Set(refsOf(d))].filter((id) => !raw.has(id) && !raw.has(`drafts.${id}`))
      if (gone.length) add({ id: baseOf(d._id), type: String(d._type), title: titleOf(d), why: `references ${gone.length === 1 ? 'a missing document' : `${gone.length} missing documents`}: ${gone.slice(0, 3).join(', ')}` })
    }
  }
  return { examined: docs.length, missing, documents: found }
}
