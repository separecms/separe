// WS-T (TES-246): the translation workflow. Jobs ("translate everything" for a type, locales or documents), glossary
// checks and the review step. Every content write goes through
// ContentService actions (translate / edit / publish / discard), so validation, history, webhooks and permissions
// apply as for any other write. Results are drafts: they wait in the review queue (this module's items, mirrored into
// the agent review queue) until an editor accepts them (they stay drafts) or rejects (reverts or discards) them.
// Publishing is a decision of its own (TES-936).
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Doc } from '../../query/index.ts'
import type { AgentTag, PreparedWrite, Project } from '../../store/types.ts'
import type { FieldDef, TypeDef } from '../../schema/types.ts'
import { can, inDatasetScope, type Access } from '../../auth/permissions.ts'
import { SepareError, forbidden, notFound } from '../../lib/errors.ts'
import { isObj, stableStringify, type Obj } from '../../lib/json.ts'
import { isDocI18n, isSiteScoped } from '../../schema/i18n.ts'
import { localesOfSite, translationStatus } from '../../content/i18n.ts'
import { assertTranslationInScope } from '../../content/write-scope.ts' // TES-583
import { writableLocales } from '../../auth/write-scope.ts'
import { agents } from '../../agent/index.ts'
import { isPerson } from '../../ai/provenance.ts'
import { TranslationStore, type Job, type JobItem, type JobCounts, type IssueOut, type GlossaryEntry } from './store.ts'
import { unitsOf, unitMissing, translateUnit, applyUnits, revertLocalized, type Mode, type Segment, type Unit } from './segments.ts'
import { termsFor, checkSegment, glossaryPrompt, type GlossaryTerm } from './glossary.ts'
import { estimateCost, tokensOf } from '../../ai/estimate.ts' // TES-589: the cost of a job's dry run
import { agentProvider, llmProvider, type TranslationProvider } from './providers.ts'
import { compile, singleShot } from '../../ai/compiler.ts' // TES-551
import { translationPlatform } from '../../ai/platform.ts'
import { aiAccessContext, aiProvider, aiStatus } from '../../ai/access.ts' // 0.37 (TES-372)
import { publicErrorCode } from '../../ai/provider-errors.ts'
import { moduleEnabled } from '../../modules.ts' // 0.54: the AI module
import type { Actor } from '../../activity/log.ts'
import { documentTitle } from '../../schema/title.ts'
import { baseOf, isDraftId } from '../../lib/names.ts'
import type { ActivityAction } from '../../activity/actions.ts'


/** 0.121: an unknown or unreadable job, with where the ids are. */
const jobNotFound = (id: unknown) => new SepareError(404, 'not_found', `Translation job ${String(id)} not found`, { hint: 'list_translation_jobs (GET /v1/projects/<project>/translation/jobs) lists the jobs of the dataset; pass dataset when the job is in another one' })
export type Scope = 'missing' | 'outdated' | 'all'
export type ReviewDecision = 'accept' | 'publish' | 'reject'
export const REVIEW_DECISIONS: ReviewDecision[] = ['accept', 'publish', 'reject']
const OUTCOME: Record<ReviewDecision, string> = { accept: 'accepted', publish: 'published', reject: 'rejected' }
export const SCOPES: Scope[] = ['missing', 'outdated', 'all']
const MAX_ITEMS = 5000

export interface Selection { type?: string; ids?: string[]; sourceLocale?: string; targetLocales?: string[]; scope?: Scope }
export interface Skipped { id: string; reason: string; locale?: string }
export interface PlanItem { documentId: string; type: string; title: string; targetLocale: string; targetId: string | null; mode: Mode }
interface Prepared { mode: Mode; type: TypeDef; source: Doc; target: Doc | null; units: Unit[] }

const bad = (code: string, message: string, hint: string, details?: unknown) => new SepareError(422, code, message, { hint, details })

export interface JobView extends Omit<Job, 'createdByLabel'> { createdByLabel: string | null; counts: JobCounts; progress: { done: number; total: number; percent: number } }

export class TranslationService {
  app: App
  store: TranslationStore
  /** Running jobs: cancel flag and the principal that started (or resumed) the job. */
  #running = new Map<string, { cancel: boolean; access: Access }>()
  #pending = new Set<Promise<unknown>>()
  constructor(app: App) {
    this.app = app
    this.store = new TranslationStore(app.admin.db)
    // Jobs that were running when the server stopped wait for a resume (their principal is not known any more).
    for (const j of this.store.unfinishedJobs()) this.store.setJob(j.id, { status: 'failed', error: 'Interrupted by a server restart: resume the job to continue' })
    app.content.listen({ name: 'translation', drafts: true, inTransaction: false, run: (ctx, w) => { try { this.#onCommit(ctx, w) } catch (e) { console.error('[translation] commit listener failed:', e) } } })
  }

  /** Wait until running jobs settle (tests, shutdown). */
  async idle(): Promise<void> { while (this.#pending.size) await Promise.allSettled([...this.#pending]) }

  // ------------------------------------------------------------------------------------------------ providers & settings

  /** TES-520: AI (the server LLM, the "translation" purpose of Server admin › AI) and Agent (MCP). */
  providers(project: Project): TranslationProvider[] {
    const llm = llmProvider({ // 0.37 (TES-372): the project's AI (settings.ai), as the caller
      ready: (pid, access) => {
        if (access) { const st = aiStatus(this.app, access, 'translate'); return st.canUse ? true : st.message ?? 'AI is not available' }
        const ai = aiAccessContext(this.app, pid)
        if (!moduleEnabled(this.app, 'ai', pid)) return 'The AI module is off (Server admin › Modules & plugins)' // 0.54
        return !ai.provider ? 'No LLM is configured (Server admin › AI, or Organization settings › AI)' : ai.enabled ? true : 'This project is not allowed to use the server\'s models (Server admin › AI › Projects)'
      },
      provider: (req) => {
        if (!req.access) throw new SepareError(400, 'mt_not_configured', 'The llm provider needs the caller of the job', { hint: 'Start the job through the API or MCP' })
        return aiProvider(this.app, req.access, 'translate', { details: { sourceLocale: req.sourceLocale, targetLocale: req.targetLocale, segments: req.segments.length } })
      },
      // TES-551: Separe's translator rules with the glossary terms, then the instructions for surface translation.
      system: (req) => this.translationPrompt(project, req.sourceLocale, req.targetLocale, glossaryPrompt(req.glossary), req.dataset ?? null),
    })
    return [llm, agentProvider]
  }

  /** TES-551: the compiled system prompt of the translation surface for one language pair. */
  translationSystem(project: Project, sourceLocale: string, targetLocale: string, glossary: string, dataset: string | null): string {
    return this.translationPrompt(project, sourceLocale, targetLocale, glossary, dataset).system
  }
  translationPrompt(project: Project, sourceLocale: string, targetLocale: string, glossary: string, dataset: string | null) {
    return singleShot(compile({ app: this.app, project, surface: 'translation', dataset, platform: { text: translationPlatform({ sourceLocale, targetLocale, glossary }) }, task: { locale: targetLocale } }))
  }

  provider(project: Project, name: string): TranslationProvider {
    const p = this.providers(project).find((x) => x.name === name)
    if (!p) throw new SepareError(404, 'unknown_provider', `Unknown translation provider "${name}"`, { hint: `Providers: ${this.providers(project).map((x) => x.name).join(', ')}` })
    return p
  }

  /**
   * The project's choice, else AI when the project can use it (an LLM in Server admin › AI, the AI module and the project's AI
   * on; with `access`: when this caller may use AI), else the agent.
   */
  defaultProvider(project: Project, access?: Access): string {
    const s = this.store.settings(project.id)
    const list = this.providers(project)
    if (s.defaultProvider && list.some((p) => p.name === s.defaultProvider)) return s.defaultProvider
    return list.find((p) => p.name === 'llm')?.ready(project.id, access) === true ? 'llm' : 'agent'
  }

  /** The workflow overview (GET …/translation and MCP get_translation_status without arguments). */
  overview(ctx: Ctx) {
    return {
      settings: this.settingsView(ctx.project), types: this.translatableTypes(ctx), glossary: { entries: this.store.glossary(ctx.project.id).length },
      jobs: this.jobs(ctx, { limit: 10 }), review: this.review(ctx, { limit: 500 }).length,
    }
  }

  /** Settings as clients see them: the default provider and whether each provider is ready. */
  settingsView(project: Project) {
    const s = this.store.settings(project.id)
    return {
      defaultProvider: this.defaultProvider(project),
      providers: this.providers(project).map((p) => {
        const ready = p.ready(project.id)
        return { name: p.name, title: p.title, description: p.description, deferred: !!p.deferred, ready: ready === true, ...(ready === true ? {} : { reason: ready }) }
      }),
      updatedAt: s.updatedAt,
    }
  }

  /** `defaultProvider`: a provider name, or null for the automatic choice (AI when the project can use it, else the agent). */
  saveSettings(project: Project, body: { defaultProvider?: string | null }, dryRun = false, actor?: Actor) {
    if (body.defaultProvider != null) this.provider(project, String(body.defaultProvider))
    if (!dryRun && body.defaultProvider !== undefined) {
      this.store.saveSettings(project.id, { defaultProvider: body.defaultProvider })
      this.#record(project, actor, 'translation.settings_updated', { type: 'translation', id: 'settings' }, { fields: ['defaultProvider'], defaultProvider: body.defaultProvider })
    }
    return { ...this.settingsView(project), ...(dryRun ? { dryRun: true } : {}) }
  }

  // ------------------------------------------------------------------------------------------------ selection

  #locales(project: Project) { return project.settings.i18n.languages.map((l) => l.id) }

  /** One activity event of the translation workflow, for a caller that names who acts (HTTP and MCP alike; the seed and internal calls record nothing). */
  #record(project: Project, actor: Actor, action: ActivityAction, target: { type: string; id?: string | null; label?: string | null }, details?: Record<string, unknown>, dataset?: string) {
    if (actor) this.app.activity.record({ action, projectId: project.id, dataset, actor, target, details })
  }

  #checkLocale(project: Project, l: unknown, what: string): string {
    const locales = this.#locales(project)
    const s = typeof l === 'string' ? l : ''
    const hit = locales.find((x) => x === s) ?? locales.find((x) => x.toLowerCase().replace(/_/g, '-') === s.toLowerCase().replace(/_/g, '-'))
    if (!hit) throw new SepareError(422, 'unknown_locale', `${what} "${s}" is not a project locale`, { hint: `Locales: ${locales.join(', ')}` })
    return hit
  }

  #modes = new WeakMap<object, Map<string, Mode | null>>()
  /** Is this type translatable by the workflow, and how (document-level i18n, or localized fields somewhere inside)? */
  modeOf(ctx: Ctx, type: TypeDef): Mode | null {
    if (isDocI18n(type)) return 'document'
    const schema = this.app.schemas.get(ctx.project.id)
    let cache = this.#modes.get(schema)
    if (!cache) this.#modes.set(schema, (cache = new Map()))
    if (cache.has(type.name)) return cache.get(type.name)!
    const seen = new Set<string>()
    const named = (t: string) => { if (seen.has(t)) return undefined; seen.add(t); const n = schema.get(t); return n?.type === 'object' ? n.fields : undefined }
    const has = (fields: FieldDef[] | undefined, depth: number): boolean => !!fields && depth < 10 && fields.some((f) =>
      f.localized || has(f.fields, depth + 1) || has(named(f.type), depth + 1) || (f.of ?? []).some((m) => has(m.fields ?? named(m.type), depth + 1)))
    const mode = has(type.fields, 0) ? 'field' : null
    cache.set(type.name, mode)
    return mode
  }

  /** Document types a principal can translate in this dataset. */
  translatableTypes(ctx: Ctx): { name: string; title: string; mode: Mode }[] {
    const schema = this.app.schemas.get(ctx.project.id)
    return schema.documentTypes().flatMap((t) => {
      const mode = this.modeOf(ctx, t)
      return mode && this.app.content.canReadType(ctx, t.name) ? [{ name: t.name, title: t.title ?? t.name, mode }] : []
    })
  }

  /** Expected locales of a document-level group (its sites' locales, or all). */
  #expected(project: Project, type: TypeDef, root: Doc): string[] {
    const all = this.#locales(project)
    const sites = isSiteScoped(type) && Array.isArray(root._sites) ? (root._sites as string[]) : []
    if (!sites.length || !sites.every((s) => project.settings.sites?.find((x) => x.id === s)?.i18n?.languages?.length)) return all
    return all.filter((l) => sites.some((s) => localesOfSite(project.settings, s).includes(l)))
  }

  /** Resolve a selection into items (one per document and target locale), as visible to the principal. */
  plan(ctx: Ctx, sel: Selection, opts: { write?: boolean } = {}): { sourceLocale: string; targetLocales: string[]; scope: Scope; items: PlanItem[]; skipped: Skipped[] } {
    const project = ctx.project
    const schema = this.app.schemas.get(project.id)
    const sourceLocale = this.#checkLocale(project, sel.sourceLocale ?? project.settings.i18n.defaultLanguage, 'Source locale')
    const scope: Scope = sel.scope ?? 'missing'
    if (!SCOPES.includes(scope)) throw new SepareError(400, 'bad_request', `scope must be one of ${SCOPES.join(', ')}`)
    const targets = (sel.targetLocales?.length ? sel.targetLocales.map((l) => this.#checkLocale(project, l, 'Target locale')) : this.#locales(project)).filter((l) => l !== sourceLocale)
    if (!targets.length) throw bad('no_target_locales', 'There is no target locale to translate into', 'Add a language under Settings › Languages & URLs, or pick target locales other than the source')
    if (!sel.type && !sel.ids?.length) throw new SepareError(400, 'bad_request', 'Select documents with type or ids', { hint: 'e.g. { "type": "post", "targetLocales": ["sk"] } or { "ids": ["hello-world"] }' })
    const view = this.app.content.viewFor(ctx, 'drafts')
    const skipped: Skipped[] = []
    let docs: Doc[]
    if (sel.type) {
      const t = schema.get(sel.type)
      if (!t || t.type !== 'document' || !this.app.content.canReadType(ctx, sel.type)) throw notFound(`Type ${sel.type}`)
      docs = view.byType(sel.type)
      if (sel.ids?.length) { const want = new Set(sel.ids.map(baseOf)); docs = docs.filter((d) => want.has(String(d._id))) }
    } else {
      docs = []
      for (const id of new Set(sel.ids!.map(baseOf))) {
        const d = view.byId(id)
        if (!d) skipped.push({ id, reason: 'not_found' })
        else docs.push(d)
      }
    }
    const items: PlanItem[] = []
    const add = (item: PlanItem, source: Doc, paths: string[]) => { // a limit on changes leaves out what the job could not write
      if (opts.write && !this.#mayWrite(ctx, source, item, paths)) skipped.push({ id: item.documentId, reason: 'out_of_scope', locale: item.targetLocale })
      else items.push(item)
    }
    const seen = new Set<string>()
    const statusCache = new Map<string, ReturnType<typeof translationStatus>>()
    for (const d of docs) {
      const type = schema.get(d._type)
      const mode = type ? this.modeOf(ctx, type) : null
      if (!type || !mode) { skipped.push({ id: String(d._id), reason: 'not_translatable' }); continue }
      if (opts.write && !can(ctx.access, 'content:write', ctx.ds.name, type.name)) throw forbidden(`content:write on ${type.name}`)
      if (mode === 'document') {
        const rootId = typeof d._translationOf === 'string' && view.byId(d._translationOf) ? d._translationOf : String(d._id)
        if (seen.has(rootId)) continue
        seen.add(rootId)
        const root = view.byId(rootId)!
        if (String(root._lang ?? project.settings.i18n.defaultLanguage) !== sourceLocale) { skipped.push({ id: rootId, reason: 'source_locale_mismatch' }); continue }
        let st = statusCache.get(type.name)
        if (!st) statusCache.set(type.name, (st = translationStatus({ store: this.app.store, ds: ctx.ds, type, settings: project.settings, overlay: view.byType(type.name), raw: this.app.store.load(ctx.ds) })))
        const group = st.groups.find((g) => g.id === rootId)
        const expected = this.#expected(project, type, root)
        for (const l of targets) {
          if (!expected.includes(l)) continue
          const cell = group?.translations[l] ?? null
          if (cell && scope === 'missing') continue
          if (cell && scope === 'outdated' && cell.state !== 'outdated') continue
          add({ documentId: rootId, type: type.name, title: documentTitle(type, root, sourceLocale), targetLocale: l, targetId: cell?.id ?? null, mode }, root, [])
        }
      } else {
        const id = String(d._id)
        if (seen.has(id)) continue
        seen.add(id)
        for (const l of targets) {
          const units = unitsOf({ doc: d, type, schema, mode, sourceLocale, targetLocale: l })
          if (!units.length || (scope !== 'all' && !units.some(unitMissing))) continue
          add({ documentId: id, type: type.name, title: documentTitle(type, d, sourceLocale), targetLocale: l, targetId: id, mode }, d, (scope === 'all' ? units : units.filter(unitMissing)).map((u) => u.id))
        }
      }
      if (items.length > MAX_ITEMS) throw bad('too_many_items', `The selection has more than ${MAX_ITEMS} document translations`, 'Narrow it down: one type, fewer target locales, or a list of ids')
    }
    return { sourceLocale, targetLocales: targets, scope, items, skipped }
  }

  /** May the caller write this translation, under a limit on changes? */
  #mayWrite(ctx: Ctx, source: Doc, item: { targetLocale: string; targetId: string | null }, paths: string[]): boolean {
    try { assertTranslationInScope(this.app.content, ctx, { source, lang: item.targetLocale, target: item.targetId, paths }); return true } catch (e) { if (e instanceof SepareError && e.status === 403) return false; throw e }
  }

  /** Current source, target and units of one item (fresh read; units filtered by the scope). */
  #prepare(ctx: Ctx, item: { documentId: string; targetLocale: string }, sourceLocale: string, scope: Scope): Prepared | { skip: string } {
    const schema = this.app.schemas.get(ctx.project.id)
    const view = this.app.content.viewFor(ctx, 'drafts')
    const source = view.byId(item.documentId)
    if (!source) return { skip: 'not_found' }
    const type = schema.get(source._type)
    const mode = type ? this.modeOf(ctx, type) : null
    if (!type || !mode) return { skip: 'not_translatable' }
    let target: Doc | null = null
    if (mode === 'document') {
      target = view.byType(type.name).find((d) => d._translationOf === item.documentId && d._lang === item.targetLocale) ?? null
      if (target && scope === 'missing') return { skip: 'exists' }
    }
    let units = unitsOf({ doc: source, type, schema, mode, sourceLocale, targetLocale: item.targetLocale, targetDoc: target })
    if (mode === 'field' && scope !== 'all') units = units.filter(unitMissing)
    if (!units.length) return { skip: 'nothing_to_translate' }
    return { mode, type, source, target, units }
  }

  // ------------------------------------------------------------------------------------------------ glossary

  glossaryTerms(project: Project, source: string, target: string): GlossaryTerm[] {
    return termsFor(this.store.glossary(project.id, source), source, target)
  }

  glossaryInput(project: Project, body: Obj, prev?: GlossaryEntry): Omit<GlossaryEntry, 'id' | 'createdAt' | 'updatedAt'> {
    const term = typeof body.term === 'string' ? body.term.trim() : prev?.term
    if (!term || term.length > 200) throw new SepareError(400, 'bad_request', 'term is required (max 200 characters)', { hint: '{ "term": "Separe", "doNotTranslate": true } or { "term": "headless CMS", "translations": { "sk": "headless CMS" } }' })
    const sourceLocale = this.#checkLocale(project, body.sourceLocale ?? prev?.sourceLocale ?? project.settings.i18n.defaultLanguage, 'Source locale')
    const translations: Record<string, string> = {}
    const t = body.translations === undefined ? prev?.translations ?? {} : body.translations
    if (!isObj(t)) throw new SepareError(400, 'bad_request', 'translations must map locales to terms, e.g. { "sk": "obsah" }')
    for (const [k, v] of Object.entries(t)) {
      if (v === null || v === '') continue
      if (typeof v !== 'string' || v.length > 200) throw new SepareError(400, 'bad_request', `translations.${k} must be a string (max 200 characters)`)
      translations[this.#checkLocale(project, k, 'Glossary locale')] = v.trim()
    }
    const dnt = body.doNotTranslate === undefined ? prev?.doNotTranslate ?? false : !!body.doNotTranslate
    if (!dnt && !Object.keys(translations).length) throw bad('glossary_empty', `"${term}" needs a translation or doNotTranslate: true`, 'Add translations per locale, or mark the term as "do not translate"')
    const note = body.note === undefined ? prev?.note ?? null : typeof body.note === 'string' ? body.note.slice(0, 500) : null
    return { sourceLocale, term, translations, doNotTranslate: dnt, caseSensitive: body.caseSensitive === undefined ? prev?.caseSensitive ?? false : !!body.caseSensitive, note }
  }

  glossaryUpsert(project: Project, body: Obj, id?: string, dryRun = false, actor?: Actor): GlossaryEntry {
    const prev = id ? this.store.glossaryGet(project.id, id) : undefined
    if (id && !prev) throw notFound(`Glossary entry ${id}`)
    const input = this.glossaryInput(project, body, prev)
    const clash = this.store.glossaryByTerm(project.id, input.sourceLocale, input.term)
    if (clash && clash.id !== id) throw new SepareError(409, 'glossary_term_exists', `"${input.term}" is already in the glossary`, { hint: `Update entry ${clash.id} instead`, details: { id: clash.id } })
    if (dryRun) return { ...input, id: id ?? '(new)', createdAt: prev?.createdAt ?? '', updatedAt: '' }
    const entry = this.store.glossaryPut(project.id, { ...input, id })
    this.#record(project, actor, id ? 'translation.glossary_updated' : 'translation.glossary_created', { type: 'glossary', id: entry.id, label: entry.term })
    return entry
  }

  /** Delete a glossary term (false: no such entry). */
  glossaryDelete(project: Project, id: string, actor?: Actor): boolean {
    const prev = this.store.glossaryGet(project.id, id)
    if (!this.store.glossaryDelete(project.id, id)) return false
    this.#record(project, actor, 'translation.glossary_deleted', { type: 'glossary', id, label: prev?.term ?? null })
    return true
  }

  // ------------------------------------------------------------------------------------------------ jobs

  /**
   * TES-450: may the caller see this item of a job (its title, segments and review)? Its type must be readable, and
   * for a reader without the type's private content (per-document visibility, private pages) the source document too.
   */
  #sees(ctx: Ctx, i: Pick<JobItem, 'type' | 'documentId'>): boolean {
    if (!this.app.content.canReadType(ctx, i.type)) return false
    if (this.app.content.canReadType(ctx, i.type, 'private')) return true
    const raw = this.app.store.load(ctx.ds)
    const doc = raw.get(i.documentId) ?? raw.get(`drafts.${i.documentId}`)
    return !!doc && this.app.content.canRead(ctx, doc)
  }

  /** TES-450: a person's email (the stored label of someone without a name) is shown to people and admin tokens only, as in the activity log. */
  #by(ctx: Ctx, label: string | null): string | null {
    return label?.includes('@') && ctx.access.principal.kind === 'token' && !can(ctx.access, 'admin') ? null : label
  }

  /** TES-450: a job of a type the caller may not read is not theirs to see; its selected ids are listed only where readable. */
  #visible(ctx: Ctx, j: Job): boolean {
    const type = j.selection.type
    return !type || this.app.content.canReadType({ ...ctx, ds: this.app.dataset(ctx.project, j.dataset) }, type)
  }

  #view(ctx: Ctx, j: Job): JobView {
    const counts = this.store.counts(j.id)
    const open = counts.pending + counts.waiting
    const done = Math.max(0, j.total - open)
    const sel = j.selection
    if (Array.isArray(sel.ids)) {
      const jctx = { ...ctx, ds: this.app.dataset(ctx.project, j.dataset) }
      const raw = this.app.store.load(jctx.ds)
      const ids = sel.ids.filter((id) => { const d = raw.get(id) ?? raw.get(`drafts.${id}`); return !!d && this.#sees(jctx, { type: String(d._type), documentId: id }) })
      if (ids.length !== sel.ids.length) j = { ...j, selection: { ...j.selection, ids } }
    }
    return { ...j, createdByLabel: this.#by(ctx, j.createdByLabel), counts, progress: { done, total: j.total, percent: j.total ? Math.round((done / j.total) * 100) : 100 } }
  }

  job(ctx: Ctx, id: string, withItems = true) {
    const j = this.store.job(ctx.project.id, id)
    if (!j || (ctx.access.datasets && !ctx.access.datasets.includes(j.dataset)) || !this.#visible(ctx, j)) throw jobNotFound(id)
    const jctx = { ...ctx, ds: this.app.dataset(ctx.project, j.dataset) }
    const items = withItems ? this.store.items(j.id).filter((i) => this.#sees(jctx, i)) : undefined
    const raw = items?.length ? this.app.store.load(jctx.ds) : null
    return { ...this.#view(ctx, j), ...(items ? { items: items.map(({ work, ...rest }) => ({ ...rest, hasWork: !!work, draft: !!rest.targetId && raw!.has(`drafts.${rest.targetId}`) })) } : {}) }
  }

  jobs(ctx: Ctx, opts: { all?: boolean; status?: string; limit?: number } = {}) {
    const list = this.store.jobs(ctx.project.id, { datasetId: opts.all ? undefined : ctx.ds.id, status: opts.status, limit: opts.limit })
    return list.filter((j) => inDatasetScope(ctx.access, j.dataset) && this.#visible(ctx, j)).map((j) => this.#view(ctx, j))
  }

  /** Start a bulk translation job (or plan one with dryRun). */
  startJob(ctx: Ctx, input: Selection & { provider?: string }, opts: { dryRun?: boolean } = {}) {
    const project = ctx.project
    const providerName = input.provider ?? this.defaultProvider(project, ctx.access)
    const provider = this.provider(project, providerName)
    const ready = provider.ready(project.id, ctx.access)
    if (ready !== true) throw new SepareError(400, 'mt_not_configured', `Provider "${provider.name}" is not ready: ${ready}`, { hint: provider.name === 'llm' ? 'An instance admin sets the models in Server admin › AI and allows the project to use them (Server admin › AI › Projects); or choose the agent provider' : 'Choose another provider' })
    const plan = this.plan(ctx, input, { write: true })
    if (opts.dryRun) {
      // Estimate: segments and characters per item.
      let segments = 0, characters = 0
      const sample = plan.items.slice(0, 200)
      for (const it of sample) {
        const p = this.#prepare(ctx, it, plan.sourceLocale, plan.scope)
        if ('skip' in p) continue
        for (const s of p.units.flatMap((u) => u.segments)) { segments++; characters += s.text.length }
      }
      // TES-589: the cost from the price of the translation model (the llm provider; others bill elsewhere): every
      // item sends its segments with the translator's prompt and gets about as much text back. A sample scales up.
      const scale = sample.length ? plan.items.length / sample.length : 0
      const cost = provider.name === 'llm' && sample.length
        ? estimateCost(this.app, project.id, { inputChars: Math.round((characters + sample.length * 2500) * scale), outputTokens: tokensOf(characters * scale) * 1.1, maxOutputTokens: tokensOf(characters * scale) * 2, purpose: 'translation',
          basis: `${plan.items.length} item${plan.items.length === 1 ? '' : 's'}, ${characters} characters in the ${sample.length} sampled, the same again as the answer` })
        : null
      return {
        dryRun: true, provider: provider.name, sourceLocale: plan.sourceLocale, targetLocales: plan.targetLocales, scope: plan.scope, items: plan.items.length,
        estimate: { sampled: sample.length, segments, characters, ...(cost ? { model: cost.model, inputTokens: cost.inputTokens, outputTokens: cost.outputTokens, usd: cost.usd, maxUsd: cost.maxUsd, priced: cost.priced } : {}) },
        preview: plan.items.slice(0, 50), skipped: plan.skipped,
      }
    }
    if (!plan.items.length) throw bad('nothing_to_translate', 'Nothing to translate in this selection', plan.skipped.some((s) => s.reason === 'out_of_scope') ? 'You may change only some languages, fields or documents: `skipped` names what is outside of them (out_of_scope)' : 'Every selected document already has these translations; use scope "outdated" or "all" to translate again', { skipped: plan.skipped })
    const job = this.store.createJob({
      projectId: project.id, datasetId: ctx.ds.id, dataset: ctx.ds.name, status: 'queued', provider: provider.name,
      sourceLocale: plan.sourceLocale, targetLocales: plan.targetLocales, selection: { type: input.type, ids: input.ids, scope: plan.scope },
      options: {}, createdBy: ctx.access.author, createdByLabel: this.#label(ctx),
    }, plan.items.map((it) => ({ documentId: it.documentId, type: it.type, title: it.title, targetLocale: it.targetLocale, targetId: it.targetId, status: 'pending' as const })))
    this.#start(job.id, ctx.access)
    this.#record(project, ctx.access, 'translation.job_created', { type: 'translation_job', id: job.id }, { provider: provider.name, targetLocales: plan.targetLocales, type: input.type ?? null, ids: input.ids?.length, items: plan.items.length }, ctx.ds.name)
    return { ...this.#view(ctx, this.store.jobById(job.id)!), skipped: plan.skipped }
  }

  #label(ctx: Ctx): string {
    const tag = ctx.access.agent
    if (tag?.label) return tag.label
    const p = ctx.access.principal
    if (p.kind === 'user') return p.user.name || p.user.email
    return ctx.access.author
  }

  #start(jobId: string, access: Access) {
    if (this.#running.has(jobId)) return
    const state = { cancel: false, access }
    this.#running.set(jobId, state)
    const run = this.#run(jobId, state).catch((e) => {
      this.store.setJob(jobId, { status: 'failed', error: e instanceof Error ? e.message : String(e), finished: true })
    }).finally(() => this.#running.delete(jobId))
    this.#pending.add(run)
    run.finally(() => this.#pending.delete(run))
  }

  async #run(jobId: string, state: { cancel: boolean; access: Access }) {
    await new Promise((r) => setImmediate(r))
    const job = this.store.jobById(jobId)
    if (!job || state.cancel) return
    this.store.setJob(jobId, { status: 'running', error: null, finished: false })
    const project = this.app.project(job.projectId)
    const ds = this.app.admin.datasets(project.id).find((d) => d.id === job.datasetId)
    if (!ds) throw new Error('The dataset was deleted')
    const ctx: Ctx = { project, ds, access: state.access }
    const provider = this.provider(project, job.provider)
    for (let item = this.store.nextPending(jobId); item && !state.cancel; item = this.store.nextPending(jobId)) {
      try {
        await this.#process(ctx, job, item, provider, state)
      } catch (e) {
        if (state.cancel) break
        const err = e instanceof SepareError ? `${publicErrorCode(e)}: ${e.message}` : e instanceof Error ? e.message : String(e)
        this.store.setItem(jobId, item.documentId, item.targetLocale, { status: 'failed', error: err.slice(0, 1000) })
        // AI that is off, not allowed or over its budget fails every item: stop early.
        if (e instanceof SepareError && ['mt_not_configured', 'llm_not_configured', 'ai_disabled', 'ai_forbidden', 'ai_budget_exceeded', 'module_disabled'].includes(e.code)) {
          this.store.cancelItems(jobId)
          this.store.setJob(jobId, { status: 'failed', error: err, finished: true })
          return
        }
      }
      await new Promise((r) => setImmediate(r))
    }
    this.#refresh(jobId, state.cancel)
  }

  /** Recompute a job's status from its items. */
  #refresh(jobId: string, cancelled = false) {
    const j = this.store.jobById(jobId)
    if (!j) return
    if (cancelled || j.status === 'cancelled') { this.store.setJob(jobId, { status: 'cancelled', finished: true }); return }
    const c = this.store.counts(jobId)
    if (c.pending && this.#running.has(jobId)) return
    const status = c.pending ? 'queued' : c.waiting ? 'waiting' : c.translated ? 'review' : (c.failed || c.cancelled) && !c.accepted && !c.rejected && !c.skipped ? 'failed' : 'done'
    this.store.setJob(jobId, { status, finished: status === 'done' || status === 'failed', error: status === 'failed' ? j.error ?? `${c.failed} item(s) failed` : j.error })
  }

  async #process(ctx: Ctx, job: Job, item: JobItem, provider: TranslationProvider, state: { cancel: boolean }) {
    const p = this.#prepare(ctx, item, job.sourceLocale, (job.selection.scope as Scope) ?? 'missing')
    if ('skip' in p) { this.store.setItem(job.id, item.documentId, item.targetLocale, { status: 'skipped', error: p.skip }); return }
    assertTranslationInScope(this.app.content, ctx, { source: p.source, lang: item.targetLocale, target: p.target?._id ?? null, paths: p.units.map((u) => u.id) }) // the document may have changed since the job was planned
    const segs = p.units.flatMap((u) => u.segments)
    const texts = [...new Set(segs.map((s) => s.text))]
    const characters = texts.reduce((n, t) => n + t.length, 0)
    const glossary = this.glossaryTerms(ctx.project, job.sourceLocale, item.targetLocale)
    const formatOf = new Map(segs.map((s) => [s.text, s.format]))
    if (provider.deferred) {
      const work = { segments: segs.map((s) => ({ id: s.id, text: s.text, format: s.format })), glossary }
      this.store.setItem(job.id, item.documentId, item.targetLocale, { status: 'waiting', work, segments: segs.length, characters, title: documentTitle(this.app.schemas.get(ctx.project.id).get(String(p.source._type)), p.source, job.sourceLocale) })
      return
    }
    const translated = new Map<string, string>()
    const r = await provider.translate!({ sourceLocale: job.sourceLocale, targetLocale: item.targetLocale, segments: texts.map((t) => ({ text: t, format: formatOf.get(t) ?? 'text' })), glossary, project: { id: ctx.project.id, name: ctx.project.name }, access: ctx.access, dataset: ctx.ds.name })
    if (state.cancel) return
    texts.forEach((t, i) => { if (typeof r.translations[i] === 'string' && r.translations[i].trim()) translated.set(t, r.translations[i]) })
    this.#write(ctx, job, item, (s) => translated.get(s.text), { provider: provider.name, characters })
  }

  /**
   * Write one item's translation as a draft (fresh read, then one actions call), check the glossary, and put the draft
   * in the review queue.
   */
  #write(ctx: Ctx, job: Job, item: Pick<JobItem, 'documentId' | 'targetLocale'>, lookup: (s: Segment) => string | undefined,
    meta: { provider: string; characters?: number; tag?: AgentTag }) {
    const p = this.#prepare(ctx, item, job.sourceLocale, (job.selection.scope as Scope) ?? 'missing')
    if ('skip' in p) { this.store.setItem(job.id, item.documentId, item.targetLocale, { status: 'skipped', error: p.skip, work: null }); return null }
    const values: { unit: Unit; value: unknown }[] = []
    const incomplete: string[] = []
    for (const u of p.units) {
      const v = translateUnit(u, lookup)
      if (v === undefined) incomplete.push(u.id)
      else values.push({ unit: u, value: v })
    }
    if (!values.length) throw bad('translation_incomplete', 'No field could be translated completely', 'Every segment of a field needs a translation', { incomplete })
    const issues: IssueOut[] = incomplete.map((u) => ({ code: 'incomplete_field', segment: u, message: `${u} was left untranslated (some segments had no translation)` }))
    const glossary = this.glossaryTerms(ctx.project, job.sourceLocale, item.targetLocale)
    let characters = 0
    for (const { unit } of values) for (const s of unit.segments) {
      issues.push(...checkSegment(s.text, lookup(s)!, glossary, s.id))
      characters += s.text.length
    }
    const base = p.mode === 'document' ? p.target : p.source
    const fields = applyUnits((base ?? {}) as Obj, values, p.mode, item.targetLocale)
    const raw = this.app.store.load(ctx.ds)
    const tag: AgentTag = meta.tag ?? { kind: 'llm', action: 'translate', provider: meta.provider, label: `Translation job ${job.id}` }
    const writeOpts = { strict: false, agent: tag }
    let targetId: string
    let revert: { fields?: Obj; localized?: { path: string; value: unknown }[] } | null = null
    let createdDraft: boolean
    let before: Doc | null
    if (p.mode === 'document' && !p.target) {
      const r = this.app.content.actions(ctx, [{ actionType: 'translate', id: item.documentId, lang: item.targetLocale, attributes: fields }], writeOpts)
      before = null
      targetId = baseOf(r.results.find((x) => x.operation === 'create')?.id ?? `${item.documentId}--${item.targetLocale}`)
      createdDraft = true
    } else {
      targetId = String((p.mode === 'document' ? p.target! : p.source)._id)
      const current = (p.mode === 'document' ? p.target! : p.source) as Obj
      createdDraft = !raw.has(`drafts.${targetId}`)
      before = raw.get(`drafts.${targetId}`) ?? raw.get(targetId) ?? null
      revert = p.mode === 'document'
        ? { fields: Object.fromEntries(Object.keys(fields).map((k) => [k, current[k] === undefined ? null : current[k]])) }
        : { localized: values.map(({ unit }) => ({ path: unit.id, value: unit.target === undefined ? null : unit.target })) }
      this.app.content.actions(ctx, [{ actionType: 'edit', id: targetId, patch: { set: fields } }], writeOpts)
    }
    const segments = values.reduce((n, v) => n + v.unit.segments.length, 0)
    this.store.setItem(job.id, item.documentId, item.targetLocale, {
      status: 'translated', targetId, segments, characters: meta.characters ?? characters, issues: issues.slice(0, 100), error: null, work: { revert, createdDraft }, title: documentTitle(this.app.schemas.get(ctx.project.id).get(String(p.source._type)), p.source, job.sourceLocale),
    })
    // Mirror into the agent review queue (Agents → Review). Token writes are queued by the agent service already.
    if (!tag.tokenId) {
      try {
        const after = this.app.store.load(ctx.ds).get(`drafts.${targetId}`)
        if (after) agents(this.app).propose(ctx, { before, after, tag, actor: ctx.access.author, actorLabel: tag.label ?? 'Translation', transactionId: job.id })
      } catch { /* the review queue is a convenience mirror */ }
    }
    return { targetId, issues }
  }

  cancel(ctx: Ctx, id: string) {
    const j = this.store.job(ctx.project.id, id)
    if (!j || (ctx.access.datasets && !ctx.access.datasets.includes(j.dataset)) || !this.#visible(ctx, j)) throw jobNotFound(id)
    if (['done', 'cancelled', 'failed', 'review'].includes(j.status) && !this.store.counts(id).pending && !this.store.counts(id).waiting) {
      throw new SepareError(409, 'job_finished', `Job ${id} is ${j.status}`, { hint: 'Only queued, running or waiting jobs can be cancelled; reject its results in the review queue instead' })
    }
    const r = this.#running.get(id)
    if (r) r.cancel = true
    const cancelled = this.store.cancelItems(id)
    this.store.setJob(id, { status: 'cancelled', finished: true })
    this.#record(ctx.project, ctx.access, 'translation.job_cancelled', { type: 'translation_job', id }, { cancelledItems: cancelled }, j.dataset)
    return { ...this.job(ctx, id, false), cancelledItems: cancelled }
  }

  /** Resume a failed, cancelled or interrupted job (pending, failed and cancelled items run again) as the caller. */
  resume(ctx: Ctx, id: string) {
    const j = this.store.job(ctx.project.id, id)
    if (!j || (ctx.access.datasets && !ctx.access.datasets.includes(j.dataset)) || !this.#visible(ctx, j)) throw jobNotFound(id)
    if (this.#running.has(id)) throw new SepareError(409, 'job_running', `Job ${id} is running`)
    const jctx = { ...ctx, ds: this.app.dataset(ctx.project, j.dataset) }
    for (const t of new Set(this.store.items(id).map((i) => i.type))) if (!can(ctx.access, 'content:write', j.dataset, t)) throw forbidden(`content:write on ${t}`)
    this.provider(ctx.project, j.provider)
    const n = Number(this.app.admin.db.prepare("UPDATE translation_job_items SET status = 'pending', error = NULL WHERE job_id = ? AND status IN ('failed', 'cancelled')").run(id).changes)
    this.store.setJob(id, { status: 'queued', error: null, finished: false })
    this.#start(id, jctx.access)
    this.#record(ctx.project, ctx.access, 'translation.job_resumed', { type: 'translation_job', id }, { requeued: n }, j.dataset)
    return { ...this.job(ctx, id, false), requeued: n }
  }

  // ------------------------------------------------------------------------------------------------ agent provider (deferred work)

  pendingWork(ctx: Ctx, opts: { jobId?: string; limit?: number } = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 5, 1), 50)
    const mine = writableLocales(ctx.access.writeScopes) // TES-583: work whose result would be refused is not handed out
    const list = this.store.waitingItems(ctx.project.id, ctx.ds.id, 500)
      .filter((i) => (!opts.jobId || i.jobId === opts.jobId) && this.#sees(ctx, i) && can(ctx.access, 'content:write', ctx.ds.name, i.type) && (!mine || mine.includes(i.targetLocale)))
      .slice(0, limit)
    return {
      items: list.map((i) => {
        const w = (i.work ?? {}) as { segments?: unknown[]; glossary?: GlossaryTerm[] }
        return {
          jobId: i.jobId, documentId: i.documentId, type: i.type, title: i.title, sourceLocale: i.job.sourceLocale, targetLocale: i.targetLocale,
          segments: w.segments ?? [], glossary: w.glossary ?? [], instructions: this.translationSystem(ctx.project, i.job.sourceLocale, i.targetLocale, glossaryPrompt(w.glossary ?? []), ctx.ds.name), // TES-551
        }
      }),
      remaining: this.store.waitingItems(ctx.project.id, ctx.ds.id, 5000).length,
    }
  }

  submit(ctx: Ctx, input: { jobId: string; documentId: string; locale: string; translations: Record<string, string> | { id: string; text: string }[] }, opts: { dryRun?: boolean } = {}) {
    const job = this.store.job(ctx.project.id, input.jobId)
    if (!job || job.datasetId !== ctx.ds.id) throw jobNotFound(input.jobId)
    const item = this.store.item(job.id, input.documentId, input.locale)
    if (!item || !this.#sees(ctx, item)) throw new SepareError(404, 'not_found', `Item ${input.documentId} (${input.locale}) of job ${job.id} not found`, { hint: 'get_translation_work (GET …/translation/work) lists the items that wait, with documentId and targetLocale' })
    if (!can(ctx.access, 'content:write', ctx.ds.name, item.type)) throw forbidden(`content:write on ${item.type}`)
    if (item.status !== 'waiting') throw new SepareError(409, 'item_not_waiting', `This item is ${item.status}`, { hint: 'Call get_translation_work for items that wait for a translation' })
    const map = new Map<string, string>(Array.isArray(input.translations)
      ? input.translations.filter((x) => isObj(x) && typeof x.id === 'string' && typeof x.text === 'string').map((x) => [x.id, x.text])
      : Object.entries(input.translations ?? {}).filter(([, v]) => typeof v === 'string') as [string, string][])
    const work = (item.work ?? {}) as { segments?: { id: string; text: string }[] }
    const byText = new Map<string, string>()
    for (const s of work.segments ?? []) { const t = map.get(s.id); if (t !== undefined) byText.set(s.text, t) }
    const missing = (work.segments ?? []).filter((s) => !map.has(s.id)).map((s) => s.id)
    if (missing.length) throw bad('translation_incomplete', `${missing.length} segment(s) have no translation`, 'Send a translation for every segment id from get_translation_work', { missing: missing.slice(0, 50) })
    const lookup = (s: Segment) => map.get(s.id) ?? byText.get(s.text)
    if (opts.dryRun) {
      const p = this.#prepare(ctx, item, job.sourceLocale, (job.selection.scope as Scope) ?? 'missing')
      if ('skip' in p) return { dryRun: true, skipped: p.skip }
      const glossary = this.glossaryTerms(ctx.project, job.sourceLocale, item.targetLocale)
      const issues = p.units.flatMap((u) => u.segments.flatMap((s) => { const t = lookup(s); return t === undefined ? [{ code: 'incomplete_field', segment: s.id, message: `${s.id} has no translation` }] : checkSegment(s.text, t, glossary, s.id) }))
      return { dryRun: true, issues }
    }
    const tag: AgentTag = ctx.access.agent ? { ...ctx.access.agent, action: 'translate', provider: 'agent' } : { kind: 'llm', action: 'translate', provider: 'agent', label: `Translation job ${job.id}` }
    const r = this.#write(ctx, job, item, lookup, { provider: 'agent', tag })
    this.#refresh(job.id)
    return { ...(r ?? { skipped: true }), job: this.#view(ctx, this.store.jobById(job.id)!) }
  }

  // ------------------------------------------------------------------------------------------------ review

  review(ctx: Ctx, opts: { jobId?: string; limit?: number } = {}) {
    return this.store.reviewItems(ctx.project.id, ctx.ds.id, opts.limit ?? 200)
      .filter((i) => (!opts.jobId || i.jobId === opts.jobId) && this.#sees(ctx, i))
      .map(({ work, ...rest }) => ({ ...rest, job: { ...rest.job, createdByLabel: this.#by(ctx, rest.job.createdByLabel) } }))
  }

  #refs(ctx: Ctx, refs: { jobId: string; documentId?: string; locale?: string }[]): JobItem[] {
    const out: JobItem[] = []
    for (const r of refs) {
      const job = this.store.job(ctx.project.id, String(r.jobId))
      if (!job || job.datasetId !== ctx.ds.id) throw jobNotFound(r.jobId)
      const items = r.documentId
        ? [this.store.item(job.id, r.documentId, String(r.locale ?? ''))].filter((x): x is JobItem => !!x)
        : this.store.items(job.id, { status: ['translated'] })
      if (r.documentId && !items.length) throw notFound(`Item ${r.documentId} (${r.locale}) of job ${job.id}`)
      for (const i of items) if (this.#sees(ctx, i)) out.push(i)
    }
    return out
  }

  /**
   * TES-936: accept (the translation stays in the draft), publish (the whole draft goes live) or reject (revert or
   * discard) translated items. A named item that was accepted before can still be published.
   */
  decide(ctx: Ctx, decision: ReviewDecision, refs: { jobId: string; documentId?: string; locale?: string }[], opts: { dryRun?: boolean } = {}) {
    if (!Array.isArray(refs) || !refs.length) throw new SepareError(400, 'bad_request', 'items must list { jobId, documentId?, locale? }', { hint: 'Omit documentId to decide every item of a job that waits for review' })
    // As for agents' drafts (TES-931): people who write may accept; a token needs the right to publish, so an agent does not accept its own work.
    const perm = decision === 'publish' || (decision === 'accept' && !isPerson(ctx.access)) ? 'content:publish' : 'content:write'
    if (!can(ctx.access, perm, ctx.ds.name)) throw forbidden(perm)
    const items = this.#refs(ctx, refs)
    for (const i of items) if (!can(ctx.access, perm, ctx.ds.name, i.type)) throw forbidden(`${perm} on ${i.type}`)
    const results: { jobId: string; documentId: string; locale: string; targetId: string | null; outcome: string; error?: { code: string; message: string } }[] = []
    const touched = new Set<string>()
    const published = new Set<string>() // several languages of one document share a draft
    for (const i of items) {
      const res = { jobId: i.jobId, documentId: i.documentId, locale: i.targetLocale, targetId: i.targetId }
      const hasDraft = !!i.targetId && this.app.store.load(ctx.ds).has(`drafts.${i.targetId}`)
      const open = i.status === 'translated' || (decision === 'publish' && i.status === 'accepted' && (hasDraft || published.has(i.targetId ?? '')))
      if (!open || !i.targetId) {
        results.push({ ...res, outcome: 'skipped', error: { code: 'item_not_in_review', message: decision === 'publish' && i.status === 'accepted' ? 'The translation has no unpublished draft' : `The item is ${i.status}` } })
        continue
      }
      try {
        if (decision === 'publish') {
          if (hasDraft && !published.has(i.targetId)) this.app.content.actions(ctx, [{ actionType: 'publish', id: i.targetId }], { dryRun: opts.dryRun })
          published.add(i.targetId)
        } else if (decision === 'reject' && hasDraft) this.#reject(ctx, i, !!opts.dryRun)
        if (!opts.dryRun) {
          this.store.setItem(i.jobId, i.documentId, i.targetLocale, { status: decision === 'reject' ? 'rejected' : 'accepted', work: null })
          // The Inbox holds one review per draft: it closes with the last language that waits in it.
          if (!this.store.itemsByTarget(ctx.ds.id, i.targetId).length) {
            try {
              if (decision === 'accept') agents(this.app).keepDraft(ctx, i.targetId)
              else agents(this.app).store.resolveProposal(ctx.ds.id, i.targetId)
            } catch { /* mirror only */ }
          }
        }
        results.push({ ...res, outcome: opts.dryRun ? `would_${decision}` : OUTCOME[decision] })
        touched.add(i.jobId)
      } catch (e) {
        const first = e instanceof SepareError && Array.isArray(e.details) ? (e.details as { path?: string; message?: string }[])[0] : undefined
        const err = e instanceof SepareError ? { code: e.code, message: first?.message ? `${e.message}: ${first.path ? `${first.path}: ` : ''}${first.message}` : e.message } : { code: 'error', message: String(e) }
        results.push({ ...res, outcome: 'failed', error: err })
      }
    }
    if (!opts.dryRun) for (const j of touched) this.#refresh(j)
    return { dryRun: !!opts.dryRun, decision, results, summary: { total: results.length, ok: results.filter((r) => !r.error).length, failed: results.filter((r) => r.outcome === 'failed').length } }
  }

  /**
   * Undo one item: a translation document the job created is discarded; otherwise the values it wrote are restored
   * (only its locale, for localized fields), and a draft that then equals the published document is discarded.
   */
  #reject(ctx: Ctx, i: JobItem, dryRun: boolean) {
    const id = i.targetId!
    const w = (i.work ?? {}) as { revert?: { fields?: Obj; localized?: { path: string; value: unknown }[] } | null; createdDraft?: boolean }
    if (!w.revert) { this.app.content.actions(ctx, [{ actionType: 'discard', id }], { dryRun }); return }
    const raw = this.app.store.load(ctx.ds)
    const current = (raw.get(`drafts.${id}`) ?? raw.get(id)) as Obj | undefined
    if (!current) return
    const set: Obj = {}, unset: string[] = []
    if (w.revert.fields) for (const [k, v] of Object.entries(w.revert.fields)) { if (v === null) unset.push(k); else set[k] = v }
    if (w.revert.localized) Object.assign(set, revertLocalized(current, w.revert.localized, i.targetLocale))
    this.app.content.actions(ctx, [{ actionType: 'edit', id, patch: { ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } }], { dryRun, strict: false })
    if (dryRun || !w.createdDraft) return
    const after = this.app.store.load(ctx.ds)
    const strip = (d: Obj | undefined) => d && stableStringify(Object.fromEntries(Object.entries(d).filter(([k]) => !['_id', '_rev', '_createdAt', '_updatedAt', '_originalId'].includes(k))))
    if (after.has(id) && strip(after.get(`drafts.${id}`)) === strip(after.get(id))) this.app.content.actions(ctx, [{ actionType: 'discard', id }], {})
  }

  // ------------------------------------------------------------------------------------------------ commit listener

  /** Review bookkeeping for drafts published, discarded or reviewed elsewhere. */
  #onCommit(ctx: Ctx, w: PreparedWrite) {
    const touched = new Set<string>()
    for (const id of w.deletes) {
      if (!isDraftId(id)) continue
      for (const i of this.store.itemsByTarget(ctx.ds.id, baseOf(id))) {
        const kind = w.kinds.get(id)
        this.store.setItem(i.jobId, i.documentId, i.targetLocale, { status: kind === 'publish' ? 'accepted' : 'rejected', work: null })
        touched.add(i.jobId)
      }
    }
    // TES-936: a person looked at the draft (Approve in the Inbox, Mark as reviewed in the editor): accepted.
    for (const d of w.upserts) {
      if (!isDraftId(d._id) || w.kinds.get(d._id) !== 'review') continue
      for (const i of this.store.itemsByTarget(ctx.ds.id, baseOf(d._id))) {
        this.store.setItem(i.jobId, i.documentId, i.targetLocale, { status: 'accepted', work: null })
        touched.add(i.jobId)
      }
    }
    for (const j of touched) this.#refresh(j)
  }
}
