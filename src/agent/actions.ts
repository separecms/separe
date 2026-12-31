// Agent actions (TES-050): generate, transform, translate, altText, summarize, seo,
// points (TES-573: points on an image field with options.points, from the image), describeImage (TES-837: a title and a
// description for an image asset, from the image; a suggestion only, like altText on an asset).
// Pipeline: resolve target fields → JSON Schema from the content model → LLM (structured output) → convert →
// dry-run edit through the normal write pipeline (schema engine validation) → one retry with the validation errors →
// apply as `create`/`edit` actions. Results only ever land in drafts; dryRun returns the proposed patch.
import { assertFieldsInScope, assertInWriteScope, assertWholeDocument, startValues } from '../content/write-scope.ts' // TES-583
import { writableLocales } from '../auth/write-scope.ts'
import { isDocI18n } from '../schema/i18n.ts'
import { randomUUID } from 'node:crypto'
import { runApprovedBy, isPerson } from '../ai/provenance.ts' // TES-560
import sharp from 'sharp'
import type { App } from '../server/context.ts'
import type { Ctx, Action, WriteResult } from '../content/service.ts'
import type { AgentTag } from '../store/types.ts'
import type { FieldDef, TypeDef, ValidationIssue } from '../schema/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { fieldTitle, primitiveJsType } from '../schema/builtins.ts'
import { documentTitle } from '../schema/title.ts'
import { rangeBounds } from '../schema/fields/types/number.ts'
import { describeField } from '../schema/digest.ts'
import { parsePath, getPath } from '../content/paths.ts'
import { blocksToMarkdown } from '../content/markdown.ts'
import { SepareError, notFound, documentNotFound } from '../lib/errors.ts'
import { isObj, clone, own, UNSAFE_KEYS, type Obj } from '../lib/json.ts'
import { contentSlug } from '../lib/text.ts' // TES-750
import type { LlmProvider, LlmImage, LlmUsage } from '../ai/provider.ts'
import { principalKey, scopeWrites, reportedTypes } from '../auth/permissions.ts'
import { aiProvider, type AiFeature } from '../ai/access.ts' // 0.37 (TES-372)
import { hotspot } from '../media/fields.ts'
import { aiTagSettings } from '../media/settings.ts'
import { assertMediaMaySend } from '../ai/media-privacy.ts'
import { moduleEnabled } from '../modules.ts'
import { TranslationStore } from '../i18n/translation/store.ts' // TES-517: the glossary of the translation module
import { glossaryPrompt, termsFor } from '../i18n/translation/glossary.ts'
import { keptFields, proposalStore, type StoredProposal } from '../ai/proposals.ts' // TES-551: the one proposal store
import { compile, singleShot } from '../ai/compiler.ts' // TES-551: one compiler for every surface
import { promptUser } from '../ai/memory.ts' // TES-551 (M4): the person's preferences
import { actionPlatform } from '../ai/platform.ts'
import { assertAgentEnabled, builtinAgent } from '../ai/agents.ts'
import type { Instruction } from '../ai/instructions/model.ts'
import { baseOf } from '../lib/names.ts'
import { imagePointsOptions, imagePointLabel, pointCoord, type ImagePointsOptions } from '../schema/fields/shared/points.ts' // TES-573
import { search, readSearchInput } from '../search/service.ts'

export const AGENT_ACTIONS = ['generate', 'transform', 'translate', 'altText', 'summarize', 'seo', 'points', 'describeImage'] as const
/** TES-837, TES-892: the asset fields describeImage proposes; `paths` picks them (default: title and description). */
export const DESCRIBE_IMAGE_FIELDS = ['title', 'description', 'tags', 'hotspot'] as const
export type AgentActionName = (typeof AGENT_ACTIONS)[number]

export interface AgentActionRequest {
  action: AgentActionName
  /** generate: create a new draft of this type */
  type?: string
  documentId?: string
  instruction?: string
  /** Field paths, e.g. "title", "seo.metaDescription", "title.en". Localized fields without a locale use `locale`. */
  paths?: string[]
  locale?: string
  /** translate */
  from?: string
  to?: string[]
  protectedPhrases?: string[]
  /**
   * altText: an image asset id (suggestion only) or `path` to an image field of documentId; points: `path` to an image
   * field with options.points; describeImage: an image asset id (suggestion only, `paths` "title", "description", "tags", "hotspot")
   */
  assetId?: string
  path?: string
  /** summarize: maximum length in characters */
  maxLength?: number
  /**
   * 0.20 (TES-328): reference material for the model (the field values a saved action resolved; src/ai/saved-actions.ts).
   * It goes into a <context> block that the system prompt marks as data, never as rules. At most 24,000 characters.
   * TES-551: instructions (brand voice, glossary) are not data: they come from the compiler (src/ai/compiler.ts).
   */
  context?: string
  dryRun?: boolean
}

export interface FieldChange { documentId: string; path: string; label: string; before: unknown; after: unknown }
export interface AgentActionResult {
  action: AgentActionName
  dryRun: boolean
  documentId: string | null
  documents: { id: string; type: string; created: boolean; patch: { set: Obj }; attributes?: Obj }[]
  changes: FieldChange[]
  /** Studio flow: apply this exact proposal later without calling the model again */
  proposalId?: string
  /** altText on an asset without a document field, and describeImage: a suggestion for the asset, nothing is written */
  suggestion?: { assetId: string; altText?: string; title?: string; description?: string; /** new tags, without those the image has */ tags?: string[]; hotspot?: Hotspot }
  validation: { valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }
  result?: WriteResult
  /** TES-815: after an apply of some fields (`paths`), the ones written. */
  appliedPaths?: string[]
  provider: string
  model: string
  usage: LlmUsage
}

/** The focal point of an image: the centre and size of the area to keep, fractions of the image. */
export interface Hotspot { x: number; y: number; width: number; height: number }

interface Target {
  key: string; path: string; field: FieldDef; label: string; source?: unknown; locale?: string
  /** TES-573: the points target: the field's settings and the points the image has (the suggestion adds to them). */
  points?: { options: ImagePointsOptions; existing: Obj[]; titles: Map<string, string> }
  /** TES-892: an image's tags or focal point: what the model returns and how it becomes the value (undefined: not usable). */
  output?: { schema: Obj; value: (v: unknown) => unknown }
}
interface Plan { docId: string; type: TypeDef; created: boolean; attributes?: Obj; targets: Target[]; current: Obj | null; system: string; input: string; images?: LlmImage[]; assetId?: string; locale?: string; logDetails?: Record<string, unknown> }

const SUMMARY_FIELDS = ['excerpt', 'summary', 'description', 'abstract', 'intro', 'teaser', 'lead']
const SEO_TITLE = /^(meta|seo|og)?_?title$|^metaTitle$|^seoTitle$|^ogTitle$/i
const SEO_DESC = /^(meta|seo|og)?_?description$|^metaDescription$|^seoDescription$|^ogDescription$/i
const ALT_FIELDS = ['alt', 'altText', 'alternativeText', 'alternative']
const MAX_DOC_CHARS = 24_000
const MAX_CONTEXT_CHARS = 24_000

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).filter((k) => !k.startsWith('_')).length === 0)

export class AgentActions {
  app: App
  provider: () => LlmProvider | null
  /** Called after every model call (activity feed + usage accounting). */
  onUsage?: (ctx: Ctx, info: { action: string; documents: string[]; usage: LlmUsage; model: string; provider: string; dryRun: boolean; tag: AgentTag }) => void

  constructor(app: App, provider: () => LlmProvider | null) {
    this.app = app
    this.provider = provider
  }

  // ------------------------------------------------------------------ entry points
  /**
   * `providerOverride` (0.20, plugin API `ctx.llm.action`): run the same pipeline with another model adapter (a plugin's
   * own, e.g. a mock in tests). Everything else (permissions, validation, drafts) is unchanged.
   */
  async run(ctx: Ctx, req: AgentActionRequest, tagBase?: Partial<AgentTag>, providerOverride?: LlmProvider | null, ai: { feature?: AiFeature; plugin?: string; /** TES-551: instructions a saved action names ({{instruction:<slug>}}) */ named?: Instruction[] } = {}): Promise<AgentActionResult> {
    if (!req || !AGENT_ACTIONS.includes(req.action)) throw new SepareError(400, 'bad_request', `action must be one of ${AGENT_ACTIONS.join(', ')}`, { hint: 'Send { "action": "summarize", "documentId": "…", "dryRun": true }; saved actions run with POST …/ai/actions/<id>/run' })
    // An asset suggestion writes nothing: the job that tags uploads runs it as an uploader without content:write.
    const mayAsk = ctx.access.perms.has('content:write') || (req.action === 'describeImage' && ctx.access.perms.has('assets:write'))
    if (!mayAsk || (ctx.access.datasets && !ctx.access.datasets.includes(ctx.ds.name))) throw new SepareError(403, 'forbidden', 'Missing permission: content:write', { details: { required: 'content:write' } })
    assertAgentEnabled(this.app, ctx.project.id, 'actions') // TES-551: the actions agent's kill switch, before any model call
    // 0.37 (TES-372): the project's model under its AI governance (ai:use, budget, the AI log); a plugin's own adapter
    // (ctx.llm.action { provider }) spends nothing of the server's and is not governed.
    const provider = providerOverride ?? aiProvider(this.app, ctx.access, ai.feature ?? 'action', {
      plugin: ai.plugin ?? null, dataset: ctx.ds.name, details: { action: req.action, ...(req.documentId ? { documentId: baseOf(req.documentId) } : {}), ...(req.type ? { type: req.type } : {}), dryRun: !!req.dryRun },
    })
    const tag: AgentTag = {
      ...(ctx.access.agent ?? {}), ...tagBase, kind: 'llm', action: req.action, provider: provider.name, model: provider.model,
      ...(ctx.access.principal.kind === 'user' ? { userId: ctx.access.principal.user.id, via: tagBase?.via ?? 'studio' } : {}),
    }
    const plans = await this.#plan(ctx, req)
    for (const plan of plans) Object.assign(plan, this.#system(ctx, plan, ai.named ?? []))
    // 0.20: reference material (the resolved placeholders of saved actions), marked as data.
    const extra = typeof req.context === 'string' && req.context.trim() ? truncate(neutralizeTags(req.context.trim()), MAX_CONTEXT_CHARS) : ''
    if (extra) for (const plan of plans) plan.input = `<context>\n${extra}\n</context>\n${plan.input}`
    // Fail before spending tokens when the principal may not write the target type.
    for (const plan of plans) {
      if (aiExcluded(plan.type as { options?: Record<string, unknown> })) throw new SepareError(422, 'ai_excluded', `AI is turned off for ${plan.type.name} documents (options.aiAssist.exclude)`, { hint: 'Remove options.aiAssist.exclude from the type' })
      if (plan.type.name !== 'separe.imageAsset' && !scopeWrites(ctx.access, plan.type.name)) {
        throw new SepareError(403, 'type_not_allowed', `This token may not write "${plan.type.name}" documents`, { details: { type: plan.type.name, types: reportedTypes(ctx.access) } })
      }
    }
    for (const plan of plans) this.#assertWritable(ctx, plan) // TES-583
    const usage: LlmUsage = { inputTokens: 0, outputTokens: 0 }
    let model = provider.model
    let answeredBy = provider.name
    const documents: AgentActionResult['documents'] = []
    const changes: FieldChange[] = []
    const actions: Action[] = []
    let suggestion: AgentActionResult['suggestion']
    let validation: AgentActionResult['validation'] = { valid: true, errors: [], warnings: [] }

    for (const plan of plans) {
      let feedback = ''
      for (let attempt = 0; ; attempt++) {
        const out = await provider.complete({ system: plan.system, logDetails: plan.logDetails, input: plan.input + feedback, jsonSchema: outputSchema(plan.targets, this.#schema(ctx)), images: plan.images })
        usage.inputTokens! += out.usage?.inputTokens ?? 0
        usage.outputTokens! += out.usage?.outputTokens ?? 0
        if (typeof out.usage?.costUsd === 'number') usage.costUsd = Math.round(((usage.costUsd ?? 0) + out.usage.costUsd) * 1e6) / 1e6 // 0.22
        if (out.model) model = out.model
        if (out.provider) answeredBy = out.provider // 0.22: a fallback may answer
        const set = this.#toPatch(plan, out.output, ctx)
        // A target without a path is a suggestion for the asset (altText on an asset, describeImage): nothing is written.
        if (plan.targets.every((t) => !t.path)) {
          const assetId = plan.assetId ?? req.assetId ?? ''
          if (req.action === 'altText') { suggestion = { altText: String(set.__alt ?? ''), assetId }; break }
          const values = Object.fromEntries(DESCRIBE_IMAGE_FIELDS.flatMap((f) => {
            const v = typeof set[`__${f}`] === 'string' ? (set[`__${f}`] as string).trim() : set[`__${f}`]
            return v ? [[f, v]] : []
          }))
          if (!Object.keys(values).length) throw new SepareError(502, 'agent_output_invalid', 'The model returned no usable values', { details: out.output, hint: 'Run the action again, or try another model in Server admin › AI' })
          suggestion = { assetId, ...values }
          break
        }
        if (!Object.keys(set).length) throw new SepareError(502, 'agent_output_invalid', 'The model returned no usable values', { details: out.output })
        const action: Action = plan.created
          ? { actionType: 'create', type: plan.type.name, id: plan.docId, attributes: mergeAttributes(plan.attributes ?? {}, set) }
          : { actionType: 'edit', id: plan.docId, patch: { set } }
        const dry = this.app.content.actions(ctx, [action], { dryRun: true, strict: false, agent: tag })
        const v = dry.validation.find((x) => baseOf(x.id) === plan.docId) ?? { valid: true, errors: [], warnings: [] }
        const relevant = (v.errors as ValidationIssue[]).filter((e) => plan.targets.some((t) => e.path === t.path || e.path.startsWith(t.path + '.') || e.path.startsWith(t.path + '[')))
        if (relevant.length && attempt === 0) {
          feedback = `\n\n<validation_feedback>\nYour previous answer was rejected by the schema validator:\n${relevant.map((e) => `- ${e.path}: ${e.message}${e.hint ? ` (${e.hint})` : ''}`).join('\n')}\nReturn corrected values for all fields.\n</validation_feedback>`
          continue
        }
        if (relevant.length) {
          throw new SepareError(422, 'agent_output_invalid', `The generated values do not pass validation (${relevant.length} issue${relevant.length === 1 ? '' : 's'})`, {
            details: relevant, hint: 'Adjust the instruction (e.g. length limits) or edit the fields manually',
          })
        }
        validation = { valid: v.valid, errors: v.errors as ValidationIssue[], warnings: v.warnings as ValidationIssue[] }
        actions.push(action)
        documents.push({ id: plan.docId, type: plan.type.name, created: plan.created, patch: { set }, ...(plan.created ? { attributes: (action as any).attributes } : {}) })
        for (const t of plan.targets) {
          if (!(t.path in set)) continue
          const before = plan.current ? getPath(plan.current, parsePath(t.path)) : undefined
          changes.push({ documentId: plan.docId, path: t.path, label: t.label,
            before: t.points ? pointsDisplay(before, t.points.titles, plan.locale) : displayValue(t.field, before, this.#schema(ctx)),
            after: t.points ? pointsDisplay(set[t.path], t.points.titles, plan.locale) : displayValue(t.field, set[t.path], this.#schema(ctx)) })
        }
        break
      }
    }

    const result: AgentActionResult = {
      action: req.action, dryRun: !!req.dryRun, documentId: documents[0]?.id ?? (req.documentId ? baseOf(req.documentId) : null),
      documents, changes, validation, provider: answeredBy, model, usage, ...(suggestion ? { suggestion } : {}),
    }
    this.onUsage?.(ctx, { action: req.action, documents: documents.map((d) => d.id), usage, model, provider: answeredBy, dryRun: !!req.dryRun || !actions.length, tag })
    if (!actions.length) return { ...result, dryRun: true }
    if (req.dryRun) return { ...result, proposalId: this.propose(ctx, actions, result, tag) }
    result.result = this.app.content.actions(ctx, actions, { strict: false, agent: tag })
    return result
  }

  /**
   * Apply a dry-run proposal exactly as previewed (re-validated, no new model call). Only the principal that previewed
   * it, in the same project and dataset, before it expires, and once (TES-551: stored in ai_proposals, so a restart or
   * another server process keeps it).
   */
  apply(ctx: Ctx, proposalId: string, paths?: unknown): AgentActionResult {
    const p = this.#mine(ctx, proposalId)
    const store = proposalStore(this.app.admin.db)
    if (p.status !== 'pending') throw new SepareError(409, 'proposal_decided', `This suggestion was already ${p.status}`, { hint: 'Run the AI action again for another suggestion' })
    if (store.statusOf(p) === 'expired') { store.transition(p.id, 'pending', 'expired'); throw new SepareError(410, 'proposal_expired', 'This suggestion expired (suggestions can be applied for 30 minutes)', { hint: 'Run the AI action again' }) }
    // TES-815: the person keeps some of the suggested fields (the editor's review dialog); the others are not written.
    const prev = p.result as AgentActionResult
    const keep = keptPaths(prev, paths)
    const actions = keep ? keptFields(p.actions, keep) : p.actions
    // Claimed before the write, so a second Apply (another tab, a retry) gets 409; a failed write releases it.
    if (!store.transition(p.id, 'pending', 'applied', proposer(ctx))) throw new SepareError(409, 'proposal_decided', 'This suggestion was already decided', { hint: 'Run the AI action again for another suggestion' })
    let result: WriteResult
    // TES-560: a person who applies a suggestion they previewed approved that AI change (its content was in the preview).
    const write = () => this.app.content.actions(ctx, actions, { strict: false, agent: p.tag })
    try { result = isPerson(ctx.access) && ctx.access.principal.kind === 'user' ? runApprovedBy({ userId: ctx.access.principal.user.id, tag: p.tag, heldAt: p.createdAt }, write) : write() }
    catch (e) { store.transition(p.id, 'applied', 'pending'); throw e }
    return { ...prev, ...(keep ? { changes: prev.changes.filter((c) => keep.has(c.path)), appliedPaths: [...keep] } : {}), dryRun: false, proposalId: undefined, result }
  }

  /**
   * TES-517 (C5): keep a change computed outside run() (a saved action that adds an array item) as a proposal, so it is
   * applied or discarded like any other suggestion (only by the principal that previewed it).
   */
  propose(ctx: Ctx, actions: Action[], result: AgentActionResult, tag: AgentTag): string {
    const docId = (actions[0] as { id?: string; publishedId?: string } | undefined)?.id ?? result.documentId ?? ''
    return proposalStore(this.app.admin.db).add({ source: 'action', projectId: ctx.project.id, dataset: ctx.ds.name, owner: proposer(ctx),
      userId: ctx.access.principal.kind === 'user' ? ctx.access.principal.user.id : null, documentId: baseOf(String(docId)), actions, tag, result, summary: `${result.action} (${result.changes.length} change${result.changes.length === 1 ? '' : 's'})` }).id
  }

  /** TES-217: like apply, only the principal that previewed the suggestion can discard it. */
  discard(ctx: Ctx, proposalId: string) {
    const p = proposalStore(this.app.admin.db).get(proposalId)
    if (p && p.source === 'action' && p.owner === proposer(ctx) && p.projectId === ctx.project.id && p.dataset === ctx.ds.name) proposalStore(this.app.admin.db).transition(p.id, 'pending', 'discarded', proposer(ctx))
  }

  /** The caller's own action proposal in this project and dataset, or 404 (whether it exists or not). */
  #mine(ctx: Ctx, id: string): StoredProposal {
    const p = proposalStore(this.app.admin.db).get(String(id))
    if (!p || p.source !== 'action' || p.owner !== proposer(ctx) || p.projectId !== ctx.project.id || p.dataset !== ctx.ds.name) {
      throw new SepareError(404, 'proposal_not_found', 'This suggestion expired or belongs to someone else', { hint: 'Run the agent action again' })
    }
    return p
  }

  #schema(ctx: Ctx): SchemaIndex { return this.app.schemas.get(ctx.project.id) }

  // ------------------------------------------------------------------ planning
  async #plan(ctx: Ctx, req: AgentActionRequest): Promise<Plan[]> {
    const schema = this.#schema(ctx)
    const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
    const defLocale = ctx.project.settings.i18n.defaultLanguage
    // TES-583: whoever writes only some languages gets one of theirs when the request names none.
    const mine = writableLocales(ctx.access.writeScopes)?.filter((l) => locales.includes(l))
    const locale = req.locale ?? (mine?.length && !mine.includes(defLocale) ? mine[0] : defLocale)
    if (!locales.includes(locale)) throw new SepareError(400, 'bad_request', `Unknown locale ${locale}`, { hint: `Locales: ${locales.join(', ')}` })
    const loadDoc = (id: string) => {
      const raw = this.app.store.load(ctx.ds)
      const base = baseOf(id)
      const doc = raw.get(`drafts.${base}`) ?? raw.get(base)
      if (!doc || !this.app.content.canRead(ctx, doc)) throw documentNotFound(base) // WS-B: read scope
      const type = schema.get(doc._type)
      if (!type || type.type !== 'document') throw new SepareError(422, 'unknown_type', `Document ${base} has no schema type`)
      return { base, doc: doc as Obj, type }
    }
    const instruction = neutralizeTags((req.instruction ?? '').slice(0, 4000))

    switch (req.action) {
      case 'generate': {
        if (req.documentId) {
          const { base, doc, type } = loadDoc(req.documentId)
          const targets = req.paths?.length ? this.#targets(ctx, type, req.paths, locale) : this.#autoTargets(ctx, type, locale, doc, true)
          if (!targets.length) throw new SepareError(422, 'nothing_to_generate', 'All generatable fields already have values', { hint: 'Pass paths to regenerate specific fields, or use transform' })
          return [this.#build(ctx, { docId: base, type, created: false, current: doc, targets }, `Fill in the listed fields of this document.${instruction ? ` Instruction: ${instruction}` : ' Base them on the existing content.'}`, locale)]
        }
        if (!req.type) throw new SepareError(400, 'bad_request', 'generate needs type (new document) or documentId')
        const type = schema.get(req.type)
        if (!type || type.type !== 'document') throw new SepareError(422, 'unknown_type', `"${req.type}" is not a document type`, { hint: `Document types: ${schema.documentTypes().map((t) => t.name).join(', ')}` })
        if (!instruction) throw new SepareError(400, 'bad_request', 'generate of a new document needs an instruction')
        const id = type.singleton ? type.name : randomUUID()
        const targets = req.paths?.length ? this.#targets(ctx, type, req.paths, locale) : this.#autoTargets(ctx, type, locale, null, false)
        if (!targets.length) throw new SepareError(422, 'nothing_to_generate', `Type ${type.name} has no fields an agent can write`)
        return [this.#build(ctx, { docId: id, type, created: true, current: null, targets, attributes: { ...startValues(ctx.access.writeScopes, type), ...(isDocI18n(type) ? { _lang: locale } : {}) } }, `Write a new ${type.title ?? type.name}. Instruction: ${instruction}`, locale)]
      }
      case 'transform': {
        if (!req.documentId || !req.paths?.length || !instruction) throw new SepareError(400, 'bad_request', 'transform needs documentId, paths and instruction')
        const { base, doc, type } = loadDoc(req.documentId)
        const targets = this.#targets(ctx, type, req.paths, locale)
        return [this.#build(ctx, { docId: base, type, created: false, current: doc, targets }, `Rewrite the listed fields. Keep the meaning and facts unless the instruction says otherwise. Instruction: ${instruction}`, locale)]
      }
      case 'summarize': {
        if (!req.documentId) throw new SepareError(400, 'bad_request', 'summarize needs documentId')
        const { base, doc, type } = loadDoc(req.documentId)
        let paths = req.paths
        if (!paths?.length) {
          const f = SUMMARY_FIELDS.map((n) => type.fields.find((x) => x.name === n && ['text', 'string'].includes(x.type))).find(Boolean)
          if (!f) throw new SepareError(422, 'no_target_field', `Type ${type.name} has no summary field (${SUMMARY_FIELDS.join(', ')})`, { hint: 'Pass paths with the field to write the summary into' })
          paths = [f.name]
        }
        const targets = this.#targets(ctx, type, paths, locale)
        const max = req.maxLength ?? 300
        return [this.#build(ctx, { docId: base, type, created: false, current: doc, targets }, `Write a concise summary of the whole document (at most ${max} characters) into the listed field.${instruction ? ` ${instruction}` : ''}`, locale)]
      }
      case 'seo': {
        if (!req.documentId) throw new SepareError(400, 'bad_request', 'seo needs documentId')
        const { base, doc, type } = loadDoc(req.documentId)
        const targets = req.paths?.length ? this.#targets(ctx, type, req.paths, locale) : this.#seoTargets(ctx, type, locale)
        if (!targets.length) throw new SepareError(422, 'no_target_field', `Type ${type.name} has no SEO fields (e.g. seo.metaTitle, seo.metaDescription)`, { hint: 'Pass paths explicitly' })
        return [this.#build(ctx, { docId: base, type, created: false, current: doc, targets },
          `Write search-engine metadata for this document: a meta title of at most 60 characters and a meta description of 120–158 characters that summarizes the page and invites the click. No clickbait, no keyword stuffing.${instruction ? ` ${instruction}` : ''}`, locale)]
      }
      case 'translate': return this.#planTranslate(ctx, req, loadDoc)
      case 'altText': return this.#planAltText(ctx, req, loadDoc, locale)
      case 'points': return this.#planPoints(ctx, req, loadDoc, locale)
      case 'describeImage': return this.#planDescribeImage(ctx, req, locale)
    }
  }

  #planTranslate(ctx: Ctx, req: AgentActionRequest, loadDoc: (id: string) => { base: string; doc: Obj; type: TypeDef }): Plan[] {
    if (!req.documentId || !req.to?.length) throw new SepareError(400, 'bad_request', 'translate needs documentId and to (locales)')
    const locales = ctx.project.settings.i18n.languages
    const { base, doc, type } = loadDoc(req.documentId)
    const docLevel = (type as TypeDef & { i18n?: string }).i18n === 'document'
    const from = req.from ?? (docLevel && typeof doc._lang === 'string' ? doc._lang : ctx.project.settings.i18n.defaultLanguage)
    const unknown = [from, ...req.to].filter((l) => !locales.some((x) => x.id === l))
    if (unknown.length) throw new SepareError(400, 'bad_request', `Unknown locale(s): ${unknown.join(', ')}`, { hint: `Locales: ${locales.map((l) => l.id).join(', ')}` })
    const to = req.to.filter((l) => l !== from)
    if (!to.length) throw new SepareError(400, 'bad_request', 'to must contain a locale other than from')
    const title = (id: string) => locales.find((l) => l.id === id)?.title ?? id
    const phrases = req.protectedPhrases?.length ? ` Keep these phrases exactly as written: ${req.protectedPhrases.map((p) => JSON.stringify(p)).join(', ')}.` : ''
    const rules = `Preserve Markdown structure, links, numbers, product and brand names, and placeholders like {name}.${phrases}${this.#glossary(ctx, from, to)}${req.instruction ? ` ${req.instruction}` : ''}`

    if (docLevel) {
      // Document-level i18n (WS-C convention): each translation is its own document with _lang and _translationOf.
      const raw = this.app.store.load(ctx.ds)
      const sourceTargets = this.#autoTargets(ctx, type, from, doc, false).filter((t) => t.field.type !== 'slug' && !isEmpty(getPath(doc, parsePath(t.path))))
      return to.map((lang) => {
        let existing: Obj | undefined
        for (const d of raw.values()) if (d._translationOf === base && d._lang === lang && d._type === type.name) { existing = d as Obj; if (String(d._id).startsWith('drafts.')) break }
        const targets = sourceTargets.map((t) => ({ ...t, source: getPath(doc, parsePath(t.path)) }))
        const attributes: Obj = {}
        if (!existing) {
          for (const f of type.fields) if (!targets.some((t) => t.path === f.name) && f.type !== 'slug' && doc[f.name] !== undefined) attributes[f.name] = clone(doc[f.name])
          attributes._lang = lang
          attributes._translationOf = base
        }
        return this.#build(ctx, { docId: existing ? baseOf(String(existing._id)) : randomUUID(), type, created: !existing, current: existing ?? null, targets, attributes },
          `Translate the source values of the listed fields from ${title(from)} (${from}) into ${title(lang)} (${lang}). ${rules}`, lang, true)
      })
    }

    // 0.44 (TES-421): by default every localized field, also the per-language texts of a top-level object (`seo.metaTitle`).
    const nestedLocalized = (f: FieldDef) => (f.localized ? [] : (objectFields(f, this.#schema(ctx)) ?? []).filter((x) => x.localized && x.hidden !== true && x.readOnly !== true).map((x) => `${f.name}.${x.name}`))
    const wanted = req.paths?.length ? req.paths : type.fields.filter((f) => f.hidden !== true && f.readOnly !== true).flatMap((f) => (f.localized ? [f.name] : nestedLocalized(f)))
    const targets: Target[] = []
    for (const p of wanted) {
      const r = resolveField(this.#schema(ctx), type, p.replace(new RegExp(`\\.(${locales.map((l) => l.id).join('|')})$`), ''), locales.map((l) => l.id))
      if (!r.field.localized) throw new SepareError(422, 'not_localized', `${p} is not a localized field`, { hint: 'translate writes field.<locale>; for document-level translations the type needs i18n: "document"' })
      if (!fieldSchema(r.field, this.#schema(ctx))) continue
      const source = getPath(doc, parsePath(`${r.path}.${from}`))
      if (isEmpty(source)) continue
      for (const lang of to) targets.push({ key: keyOf(`${r.path}__${lang}`), path: `${r.path}.${lang}`, field: r.field, label: `${fieldTitle(r.field)} (${lang.toUpperCase()})`, source, locale: lang })
    }
    if (!targets.length) throw new SepareError(422, 'nothing_to_translate', `No localized field has a value in ${from}`)
    dedupeKeys(targets)
    return [this.#build(ctx, { docId: base, type, created: false, current: doc, targets },
      `Translate each listed field from ${title(from)} (${from}) into the locale named on the field (${to.map((l) => `${title(l)} = ${l}`).join(', ')}). ${rules}`, to[0], true)]
  }

  /**
   * TES-517: the project's glossary (translation module) as instructions for translating `from` into `to`: "do not
   * translate" terms and the preferred translation of each term. Empty while the module is off or the glossary has no
   * term for these languages.
   */
  #glossary(ctx: Ctx, from: string, to: string[]): string {
    if (!moduleEnabled(this.app, 'translation', ctx.project.id)) return ''
    const entries = new TranslationStore(this.app.admin.db).glossary(ctx.project.id, from)
    if (!entries.length) return ''
    const parts = to.map((l) => { const p = glossaryPrompt(termsFor(entries, from, l)); return p ? `Glossary${to.length > 1 ? ` for ${l}` : ''}: ${p}` : '' }).filter(Boolean)
    return parts.length ? ` ${parts.join(' ')}` : ''
  }

  async #imageOf(ctx: Ctx, assetId: string): Promise<LlmImage> {
    const asset = this.app.store.load(ctx.ds).get(assetId)
    if (!asset || asset._type !== 'separe.imageAsset' || !this.app.content.canRead(ctx, asset)) throw notFound(`Image asset ${assetId}`)
    assertMediaMaySend(this.app, ctx.project.id, ctx.ds, asset) // TES-549: private datasets only with settings.ai.privateMedia
    const file = this.app.blobs.path(this.app.blobKey(ctx.project.id, String(asset.path)))
    const buf = await sharp(file, { limitInputPixels: 100e6 }).rotate().resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()
    return { mediaType: 'image/jpeg', data: buf.toString('base64') }
  }

  // altText needs async image loading; #plan awaits the returned promise.
  async #planAltText(ctx: Ctx, req: AgentActionRequest, loadDoc: (id: string) => { base: string; doc: Obj; type: TypeDef }, locale: string): Promise<Plan[]> {
    const lang = ctx.project.settings.i18n.languages.find((l) => l.id === locale)?.title ?? locale
    const task = `Write alternative text for this image in ${lang}: one sentence, at most 125 characters, describing what matters for someone who cannot see it. Do not start with "Image of" or "Picture of".${req.instruction ? ` ${req.instruction}` : ''}`
    if (req.documentId && req.path) {
      const { base, doc, type } = loadDoc(req.documentId)
      const schema = this.#schema(ctx)
      const r = resolveField(schema, type, req.path, ctx.project.settings.i18n.languages.map((l) => l.id))
      if (r.field.type !== 'image') throw new SepareError(422, 'not_an_image', `${req.path} is not an image field`)
      const value = getPath(doc, parsePath(r.path)) as Obj | undefined
      const ref = isObj(value) && isObj(value.asset) ? String(value.asset._ref ?? '') : ''
      if (!ref) throw new SepareError(422, 'no_image', `${req.path} has no image yet`)
      const image = await this.#imageOf(ctx, ref)
      const altField = (r.field.fields ?? []).find((f) => ALT_FIELDS.includes(f.name))
      const plan: Plan = { docId: base, type, created: false, current: doc, targets: [], system: '', input: '', images: [image], assetId: ref }
      if (altField) {
        const path = `${r.path}.${altField.name}${altField.localized ? `.${locale}` : ''}`
        plan.targets = [{ key: 'alt', path, field: { ...altField, localized: false }, label: `${fieldTitle(r.field)} · ${fieldTitle(altField)}` }]
      } else plan.targets = [{ key: '__alt', path: '', field: { name: 'alt', type: 'string' }, label: 'Alt text' }]
      return [this.#build(ctx, plan, task, locale)]
    }
    if (!req.assetId) throw new SepareError(400, 'bad_request', 'altText needs assetId, or documentId and path of an image field')
    const image = await this.#imageOf(ctx, req.assetId)
    const type: TypeDef = { name: 'separe.imageAsset', type: 'document', fields: [{ name: 'altText', type: 'string' }] }
    return [this.#build(ctx, { docId: req.assetId, type, created: false, current: null, targets: [{ key: '__alt', path: '', field: { name: 'altText', type: 'string' }, label: 'Alt text' }], images: [image], assetId: req.assetId }, task, locale)]
  }

  /**
   * TES-837, TES-892: a title, a description, tags and the focal point for an image asset, from the image (the vision
   * path of altText). A suggestion only: the Studio shows it for review and Save writes it; agents write it with
   * update_assets; src/media/ai-tags.ts keeps the tags of new uploads.
   */
  async #planDescribeImage(ctx: Ctx, req: AgentActionRequest, locale: string): Promise<Plan[]> {
    if (!req.assetId) throw new SepareError(400, 'bad_request', 'describeImage needs assetId (an image asset)', { hint: 'Send { "action": "describeImage", "assetId": "image-…", "dryRun": true }' })
    const wanted = req.paths?.length ? req.paths : ['title', 'description']
    const unknown = wanted.filter((p) => !(DESCRIBE_IMAGE_FIELDS as readonly string[]).includes(p))
    if (unknown.length) throw new SepareError(400, 'bad_request', `describeImage fills ${DESCRIBE_IMAGE_FIELDS.join(', ')}, not ${unknown.join(', ')}`, { hint: 'Leave paths out for the title and the description, or send for example ["tags"]' })
    const stored = this.app.store.load(ctx.ds).get(req.assetId)
    const file = stored && this.app.content.canRead(ctx, stored) ? stored : undefined
    if (file && file._type !== 'separe.imageAsset') throw new SepareError(422, 'not_an_image', `${req.assetId} is not an image: describeImage reads images only`, { hint: 'Give the file its title and description with update_assets' })
    const image = await this.#imageOf(ctx, req.assetId)
    const lang = ctx.project.settings.i18n.languages.find((l) => l.id === locale)?.title ?? locale
    const has = ((file?.tags as string[] | undefined) ?? []).map(cleanTag).filter(Boolean)
    const max = aiTagSettings(ctx.project.settings.media).max
    const fields: Record<string, { field: FieldDef; label: string; text: string; output?: Target['output'] }> = {
      title: { field: { name: 'title', type: 'string' }, label: 'Title', text: 'a title: a short name for the image (at most 60 characters, no file extension, no ending full stop)' },
      description: { field: { name: 'description', type: 'text' }, label: 'Description', text: 'a description: one to three sentences on what the image shows and what it is good for (at most 300 characters)' },
      tags: { field: { name: 'tags', type: 'array', of: [{ type: 'string' }] } as FieldDef, label: 'Tags', text: `tags: up to ${max} tags of one to three lower-case words that help an editor find the image: the main subjects and objects, the setting, the scene or activity, dominant colours, the season or time of day, the style (photo, illustration, diagram) and broad concepts. Nothing about image quality${has.length ? `, and none the image has already (${has.join(', ')})` : ''}`,
        output: { schema: { type: 'array', items: { type: 'string' } }, value: (v) => newTags(v, has, max) } },
      hotspot: { field: { name: 'hotspot', type: 'object', fields: [] } as FieldDef, label: 'Focal point', text: 'the hotspot: the main subject as a tight box (a face, a person, the product) in fractions of the image, where x and y are the centre of the box from the left and top edge, and width and height its size',
        output: { schema: { type: 'object', additionalProperties: false, required: ['x', 'y', 'width', 'height'], properties: Object.fromEntries(['x', 'y', 'width', 'height'].map((k) => [k, { type: 'number', minimum: 0, maximum: 1 }])) }, value: focalPoint } },
    }
    const picked = DESCRIBE_IMAGE_FIELDS.filter((f) => wanted.includes(f))
    const task = `Describe this image for a media library, in ${lang}: ${picked.map((f) => fields[f].text).join('; and ')}. Name only what is visible; do not guess names of people, places or brands, and say nothing about a person\'s age, origin, gender, health, religion or mood.${req.instruction ? ` ${neutralizeTags(req.instruction.slice(0, 2000))}` : ''}`
    const type: TypeDef = { name: 'separe.imageAsset', type: 'document', fields: picked.map((f) => fields[f].field) }
    return [this.#build(ctx, { docId: req.assetId, type, created: false, current: null, images: [image], assetId: req.assetId,
      targets: picked.map((f) => ({ key: `__${f}`, path: '', field: fields[f].field, label: fields[f].label, ...(fields[f].output ? { output: fields[f].output } : {}) })) }, task, locale)]
  }

  /**
   * TES-573: points on an image field with options.points. The model sees the image and returns points with a label
   * and the words to look for; each is matched to a document of the field's allowed types by a keyword search (the
   * caller's own search, so nothing it may not read). The points are added to the ones the image has.
   */
  async #planPoints(ctx: Ctx, req: AgentActionRequest, loadDoc: (id: string) => { base: string; doc: Obj; type: TypeDef }, locale: string): Promise<Plan[]> {
    if (!req.documentId || !req.path) throw new SepareError(400, 'bad_request', 'points needs documentId and path (an image field with options.points)', { hint: 'Send { "action": "points", "documentId": "…", "path": "photo", "dryRun": true }' })
    const { base, doc, type } = loadDoc(req.documentId)
    const schema = this.#schema(ctx)
    const r = resolveField(schema, type, req.path, ctx.project.settings.i18n.languages.map((l) => l.id))
    if (r.field.type !== 'image') throw new SepareError(422, 'not_an_image', `${req.path} is not an image field`)
    if (aiExcluded(r.field)) throw new SepareError(422, 'ai_excluded', `${req.path} is excluded from AI (options.aiAssist.exclude)`, { hint: 'Remove options.aiAssist.exclude from the field to let AI write it' })
    const options = imagePointsOptions(r.field)
    if (!options) throw new SepareError(422, 'image_points_off', `${req.path} has no points (options.points is not set)`, { hint: 'Add options.points to the image field in the schema: true, or { "to": [{ "type": "product" }] }' })
    const value = getPath(doc, parsePath(r.path)) as Obj | undefined
    const ref = isObj(value) && isObj(value.asset) ? String(value.asset._ref ?? '') : ''
    if (!ref) throw new SepareError(422, 'no_image', `${req.path} has no image yet`, { hint: 'Upload or pick the image first' })
    const existing = (isObj(value) && Array.isArray(value.points) ? value.points : []).filter(isObj) as Obj[]
    if (options.max !== undefined && existing.length >= options.max) throw new SepareError(422, 'too_many_image_points', `${req.path} already has ${existing.length} points, the most it allows`, { hint: 'Remove points first, or raise options.points.max' })
    const image = await this.#imageOf(ctx, ref)
    const lang = ctx.project.settings.i18n.languages.find((l) => l.id === locale)?.title ?? locale
    const to = this.#pointTypes(ctx, options)
    const marked = existing.map((p) => `(${Math.round(Number(p.x) * 100)}%, ${Math.round(Number(p.y) * 100)}%) ${imagePointLabel(p, locale)}`).join('; ')
    const task = 'Mark the distinct items in this image that a visitor would want to open (products, garments, furniture, places, people\'s gear). ' +
      'For each one return x and y: the centre of the item as fractions of the image (0,0 is the top left, 1,1 the bottom right), ' +
      `a short label in ${lang} (at most 40 characters), and "search": two to five words that would find the matching ${to.map((t) => schema.get(t)?.title ?? t).join(' or ') || 'document'} in a catalogue (empty when none would fit).` +
      `${options.max !== undefined ? ` At most ${options.max - existing.length} points.` : ' At most 8 points.'}${marked ? ` These are marked already; do not repeat them: ${marked}.` : ''}${req.instruction ? ` ${neutralizeTags(req.instruction.slice(0, 2000))}` : ''}`
    const plan: Plan = { docId: base, type, created: false, current: doc, images: [image], assetId: ref, system: '', input: '',
      targets: [{ key: 'points', path: `${r.path}.points`, field: { name: 'points', type: 'array' }, label: `${fieldTitle(r.field)} · Points`, points: { options, existing, titles: new Map() } }] }
    return [this.#build(ctx, plan, task, locale)]
  }

  /** TES-573: the document types a point may link to (all the project's own when the field names none). */
  #pointTypes(ctx: Ctx, o: ImagePointsOptions): string[] {
    return o.to.length ? o.to.map((t) => t.type) : this.#schema(ctx).documentTypes().map((t) => t.name).filter((n) => !n.startsWith('separe.'))
  }

  /** TES-573: the model's points → stored points after the existing ones, each matched to a document by its search words. */
  #pointsValue(ctx: Ctx, t: Target, v: unknown): Obj[] | undefined {
    if (!Array.isArray(v) || !t.points) return undefined
    const { options, existing, titles } = t.points
    const room = options.max !== undefined ? Math.max(0, options.max - existing.length) : 8
    const types = this.#pointTypes(ctx, options)
    const out: Obj[] = []
    for (const p of v.slice(0, room)) {
      if (!isObj(p) || typeof p.x !== 'number' || typeof p.y !== 'number') continue
      const label = typeof p.label === 'string' ? p.label.trim().slice(0, 80) : ''
      const words = typeof p.search === 'string' ? p.search.trim().slice(0, 120) : ''
      let ref: string | undefined
      if (words && types.length) {
        try {
          const hit = search(this.app).search(ctx, readSearchInput({ q: words, types, perspective: 'drafts', pageSize: 1 })).hits[0]
          if (hit) { ref = baseOf(hit.id); titles.set(ref, hit.title) }
        } catch { /* no search here (a module off, an index being built): the point keeps its label only */ }
      }
      if (!ref && !label) continue
      out.push({ _type: 'imagePoint', _key: randomUUID().replace(/-/g, '').slice(0, 12), x: pointCoord(p.x), y: pointCoord(p.y),
        ...(ref ? { ref: { _type: 'reference', _ref: ref, ...(options.weak ? { _weak: true } : {}) } } : {}), ...(label ? { label } : {}) })
    }
    if (!out.length) return undefined
    for (const p of existing) { const id = isObj(p.ref) ? String(p.ref._ref ?? '') : ''; if (id && !titles.has(id)) titles.set(id, this.#titleOf(ctx, id)) }
    return [...existing.map((p) => clone(p)), ...out]
  }

  #titleOf(ctx: Ctx, id: string): string {
    const raw = this.app.store.load(ctx.ds)
    const d = (raw.get(`drafts.${id}`) ?? raw.get(id)) as Obj | undefined
    if (!d || !this.app.content.canRead(ctx, d as never)) return id
    return documentTitle(this.#schema(ctx).get(String(d._type)), d, ctx.project.settings.i18n.defaultLanguage) || id
  }

  /** Explicit paths → targets (localized fields get the locale appended). */
  #targets(ctx: Ctx, type: TypeDef, paths: string[], locale: string): Target[] {
    const schema = this.#schema(ctx)
    const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
    const out: Target[] = []
    for (const p of paths.slice(0, 40)) {
      const r = resolveField(schema, type, p, locales)
      if (aiExcluded(r.field)) throw new SepareError(422, 'ai_excluded', `${p} is excluded from AI (options.aiAssist.exclude)`, { hint: 'Remove options.aiAssist.exclude from the field to let AI write it' })
      if (!fieldSchema(r.field, schema)) throw new SepareError(422, 'unsupported_field', `${p} (${r.field.type}) cannot be written by agent actions`, { hint: 'Supported: text-like fields, numbers, booleans, dates, slugs, Portable Text, string arrays and objects of those' })
      // 0.44 (TES-421): a document-level i18n type is in one language: its localized fields (the seo texts) hold one value.
      const perLocale = r.field.localized && type.i18n !== 'document'
      const path = perLocale && !r.locale ? `${r.path}.${locale}` : r.path
      out.push({ key: keyOf(path), path, field: perLocale ? r.field : { ...r.field, localized: false }, label: fieldTitle(r.field) + (perLocale ? ` (${(r.locale ?? locale).toUpperCase()})` : '') })
    }
    dedupeKeys(out)
    return out
  }

  /** All writable top-level fields (optionally only empty ones). */
  #autoTargets(ctx: Ctx, type: TypeDef, locale: string, doc: Obj | null, onlyEmpty: boolean): Target[] {
    const schema = this.#schema(ctx)
    const out: Target[] = []
    for (const f of type.fields) {
      if (f.hidden === true || f.readOnly === true || f.deprecated || aiExcluded(f)) continue
      // 0.44 (TES-421): an object with per-language texts inside (the SEO fields) is filled text by text in this
      // language; writing the whole object would replace the other languages' texts.
      const texts = type.i18n !== 'document' && !f.localized ? (objectFields(f, schema) ?? []).filter((x) => x.localized && x.hidden !== true && x.readOnly !== true && !aiExcluded(x) && fieldSchema(x, schema)) : []
      for (const x of texts) {
        const path = `${f.name}.${x.name}.${locale}`
        if (onlyEmpty && doc && !isEmpty(getPath(doc, parsePath(path)))) continue
        out.push({ key: keyOf(path), path, field: { ...x, localized: false }, label: `${fieldTitle(f)} · ${fieldTitle(x)}` })
      }
      if (texts.length || !fieldSchema(f, schema)) continue
      const path = f.localized && type.i18n !== 'document' ? `${f.name}.${locale}` : f.name
      if (onlyEmpty && doc && !isEmpty(getPath(doc, parsePath(path)))) continue
      // A slug with a source field is derived on write; let the server generate it.
      if (f.type === 'slug' && f.options?.source && !onlyEmpty) continue
      out.push({ key: keyOf(path), path, field: f, label: fieldTitle(f) })
    }
    dedupeKeys(out)
    return out
  }

  #seoTargets(ctx: Ctx, type: TypeDef, locale: string): Target[] {
    const schema = this.#schema(ctx)
    const paths: string[] = []
    for (const f of type.fields) {
      const sub = objectFields(f, schema)
      if (sub && /seo|meta/i.test(f.name)) for (const s of sub) if ((SEO_TITLE.test(s.name) || SEO_DESC.test(s.name)) && fieldSchema(s, schema)) paths.push(`${f.name}.${s.name}`)
      if (!sub && /^(meta|seo)/i.test(f.name) && (SEO_TITLE.test(f.name) || SEO_DESC.test(f.name))) paths.push(f.name)
    }
    return paths.length ? this.#targets(ctx, type, paths, locale) : []
  }

  #build(ctx: Ctx, p: Omit<Plan, 'system' | 'input'> & Partial<Pick<Plan, 'system' | 'input'>>, task: string, locale: string, withSources = false): Plan {
    const schema = this.#schema(ctx)
    const typeLines = p.type.fields.slice(0, 60).map((f) => `- ${describeField(f)}`).join('\n')
    const docJson = p.current ? truncate(JSON.stringify(readable(p.current, p.type, schema), null, 1), MAX_DOC_CHARS) : '(new document)'
    const fieldLines = p.targets.map((t) => `- ${t.key}: ${t.label}${t.path ? ` [path ${t.path}]` : ''}${constraintText(t.field)}`).join('\n')
    const sources = withSources ? `\n<source>\n${p.targets.map((t) => `${t.key}: ${truncate(JSON.stringify(displayValue(t.field, t.source, schema)), 6000)}`).join('\n')}\n</source>` : ''
    const input = `<content_type name="${p.type.name}"${p.type.title ? ` title="${p.type.title}"` : ''}>\n${p.type.description ?? ''}\n${typeLines}\n</content_type>\n` +
      `<document id="${p.docId}">\n${docJson}\n</document>${sources}\n<instruction>\n${task}\n</instruction>\n<fields_to_write>\n${fieldLines}\n</fields_to_write>`
    return { ...p, system: '', input, locale } as Plan
  }

  /** TES-583: a write limit that refuses the result says so before the model call is paid for. */
  #assertWritable(ctx: Ctx, plan: Plan) {
    if (plan.created) {
      const schema = this.#schema(ctx)
      assertWholeDocument(schema, ctx, plan.docId, plan.type.name, 'create')
      return assertInWriteScope(schema, ctx, plan.docId, [{ ...plan.attributes, _id: plan.docId, _type: plan.type.name } as never], { when: 'after', isNew: true })
    }
    assertFieldsInScope(this.app.content, ctx, plan.docId, plan.type.name, plan.targets.flatMap((t) => (t.path ? [t.path] : [])))
  }

  /**
   * TES-551: the compiled prompt of the action surface: Separe's action rules, the locked and inherited instructions,
   * the actions agent's own, and the auto instructions that match the type, the fields and the language, then the ones
   * a saved action names.
   */
  #system(ctx: Ctx, plan: Plan, named: Instruction[]): { system: string; logDetails: Record<string, unknown> } {
    const locale = plan.locale ?? ctx.project.settings.i18n.defaultLanguage
    const lang = ctx.project.settings.i18n.languages.find((l) => l.id === locale)?.title ?? locale
    return singleShot(compile({
      app: this.app, project: ctx.project, surface: 'action', dataset: ctx.ds.name, agent: builtinAgent(this.app, ctx.project.id, 'actions'),
      platform: { text: actionPlatform({ projectName: ctx.project.name, locale, language: lang }) },
      task: { type: plan.type.name, fields: plan.targets.map((t) => t.path).filter(Boolean), locale }, named, user: promptUser(ctx.access), // TES-551 (M4)
    }))
  }

  // ------------------------------------------------------------------ output → patch
  #toPatch(plan: Plan, output: unknown, ctx: Ctx): Obj {
    if (!isObj(output)) throw new SepareError(502, 'agent_output_invalid', 'The model output is not a JSON object', { details: output })
    const schema = this.#schema(ctx)
    const set: Obj = {}
    for (const t of plan.targets) {
      const v = output[t.key]
      if (v === undefined || v === null) continue
      const converted = t.output ? t.output.value(v) : t.points ? this.#pointsValue(ctx, t, v) : toValue(t.field, v, schema)
      if (converted === undefined) continue
      set[t.path || `__${t.key.replace(/^_+/, '')}`] = converted // a suggestion for the asset (no path): __alt, __title, __description
    }
    return set
  }
}

// -------------------------------------------------------------------- tags and focal points of images
const MAX_TAG = 40
/** A tag as the library keeps the ones AI writes: lower case, no #, no quotes; '' when it is not a tag. */
function cleanTag(v: unknown): string {
  if (typeof v !== 'string') return ''
  const t = v.normalize('NFC').replace(/[\u0000-\u001f"“”„]+/g, ' ').replace(/^[#\s.,;:-]+|[\s.,;:-]+$/g, '').replace(/\s+/g, ' ').toLowerCase()
  return t.length <= MAX_TAG && /\p{L}/u.test(t) ? t : ''
}
function newTags(v: unknown, has: string[], max: number): string[] | undefined {
  const out = [...new Set((Array.isArray(v) ? v : []).map(cleanTag))].filter((t) => t && !has.includes(t)).slice(0, max)
  return out.length ? out : undefined
}
/** The model's box as a hotspot: numbers 0 to 1, shrunk (never moved) to stay inside the image, at least 5 % on each side. */
function focalPoint(v: unknown): Hotspot | undefined {
  const o = (isObj(v) ? v : {}) as Obj
  const num = (k: string, or?: number) => { const n = Number(o[k] ?? or ?? NaN); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : NaN }
  const x = num('x'), y = num('y'), w = num('width', 0.5), h = num('height', 0.5)
  if ([x, y, w, h].some(Number.isNaN)) return undefined
  const side = (size: number, at: number) => Math.max(0.05, Math.min(size, 2 * Math.min(at, 1 - at)))
  return hotspot({ x, y, width: side(w, x), height: side(h, y) }) as unknown as Hotspot
}

// -------------------------------------------------------------------- schema helpers
/** 0.20 (TES-328): Sanity's `options.aiAssist.exclude`: the field is never written by AI and never sent to the model. */
export const aiExcluded = (f: { options?: Record<string, unknown> } | undefined) => {
  const a = f?.options?.aiAssist as { exclude?: unknown } | undefined
  return !!a && typeof a === 'object' && a.exclude === true
}
const proposer = (ctx: Ctx) => principalKey(ctx.access.principal) ?? 'anonymous'
const keyOf = (path: string) => path.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'value'
function dedupeKeys(ts: Target[]) {
  const seen = new Map<string, number>()
  for (const t of ts) { const n = seen.get(t.key) ?? 0; seen.set(t.key, n + 1); if (n) t.key = `${t.key}_${n + 1}` }
}
/** Prompt hygiene: material cannot open or close the prompt's own blocks (`</context>`, `<instruction>`, …). */
const neutralizeTags = (s: string) => s.replace(/<(\/?)(context|document|instruction|source|fields_to_write|content_type|validation_feedback)\b/gi, '‹$1$2')
const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…(truncated)' : s)

function objectFields(f: FieldDef, schema: SchemaIndex): FieldDef[] | undefined {
  if (f.type === 'object') return f.fields ?? []
  const named = schema.get(f.type)
  return named?.type === 'object' ? named.fields : undefined
}

/** Walk "a.b.c" (optionally with a locale segment after localized fields) to a field definition. */
function resolveField(schema: SchemaIndex, type: TypeDef, path: string, locales: string[]): { field: FieldDef; path: string; locale?: string } {
  if (/[[\]]/.test(path)) throw new SepareError(422, 'unsupported_path', `Array item paths (${path}) are not supported by agent actions`, { hint: 'Target the array field itself or a top-level/object field' })
  const segs = path.split('.').filter(Boolean)
  let fields = type.fields
  let field: FieldDef | undefined
  let locale: string | undefined
  const out: string[] = []
  for (let i = 0; i < segs.length; i++) {
    field = fields.find((f) => f.name === segs[i])
    if (!field) throw new SepareError(422, 'unknown_field', `${type.name} has no field ${segs.slice(0, i + 1).join('.')}`, { hint: `Fields: ${fields.map((f) => f.name).join(', ')}` })
    out.push(field.name)
    if (field.localized && locales.includes(segs[i + 1])) { locale = segs[++i]; out.push(locale) }
    if (i < segs.length - 1) {
      const sub = objectFields(field, schema) ?? (field.type === 'image' || field.type === 'file' || field.type === 'video' || field.type === 'audio' ? field.fields : undefined)
      if (!sub) throw new SepareError(422, 'unknown_field', `${out.join('.')} has no sub-fields`)
      fields = sub
    }
  }
  if (!field) throw new SepareError(400, 'bad_request', 'Empty path')
  return { field, path: out.join('.'), locale }
}

const rulesOf = (f: FieldDef) => (f.validation == null ? [] : Array.isArray(f.validation) ? f.validation : [f.validation]).filter((r) => !('expr' in r)) as { required?: boolean; min?: number | string; max?: number | string; length?: number; integer?: boolean }[]

function constraintText(f: FieldDef): string {
  const parts: string[] = []
  if (f.description) parts.push(f.description.slice(0, 200))
  for (const r of rulesOf(f)) {
    const unit = f.type === 'array' ? 'items' : 'characters'
    if (r.max !== undefined) parts.push(`at most ${r.max} ${f.type === 'number' ? '(value)' : unit}`)
    if (r.min !== undefined) parts.push(`at least ${r.min} ${f.type === 'number' ? '(value)' : unit}`)
    if (r.length !== undefined) parts.push(`exactly ${r.length} ${unit}`)
    if (r.integer) parts.push('integer')
  }
  return parts.length ? ` — ${parts.join('; ')}` : ''
}

const isPortableText = (f: FieldDef) => f.type === 'array' && (f.of ?? []).some((m) => m.type === 'block')

/** JSON Schema for one field value, or null when agent actions cannot write it (references, assets, …). */
export function fieldSchema(f: FieldDef, schema: SchemaIndex, depth = 0): Obj | null {
  const description = `${fieldTitle(f)}${constraintText(f)}`
  const list = f.options?.list as (string | { value: string })[] | undefined
  switch (f.type) {
    case 'string':
      if (list?.length) return { type: 'string', enum: list.map((o) => (typeof o === 'string' ? o : o.value)), description }
      return { type: 'string', description }
    case 'text': case 'url': case 'email': return { type: 'string', description }
    case 'number': return { type: rulesOf(f).some((r) => r.integer) ? 'integer' : 'number', description }
    case 'boolean': return { type: 'boolean', description }
    case 'date': return { type: 'string', format: 'date', description }
    case 'datetime': return { type: 'string', format: 'date-time', description }
    case 'slug': return { type: 'string', description: `${description} — URL slug, lowercase words separated by hyphens` }
    // WS-L field types with a plain JSON shape
    case 'range': { const b = rangeBounds(f); return { type: 'number', minimum: b.min, maximum: b.max, description: `${description} — steps of ${b.step}` } }
    case 'time': return { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d)?$', description: `${description} — 24-hour time HH:mm` }
    case 'array': {
      if (isPortableText(f)) return { type: 'string', description: `${description} — Markdown` }
      const of = f.of ?? []
      // Sanity: an array of strings with options.list is a set of predefined values.
      if (list?.length && of.every((m) => m.type === 'string')) return { type: 'array', items: { enum: list.map((o) => (typeof o === 'string' ? o : o.value)) }, description }
      if (of.length && of.every((m) => primitiveJsType(m.type) === 'string' && !m.name)) return { type: 'array', items: { type: 'string' }, description }
      if (of.length && of.every((m) => m.type === 'number' && !m.name)) return { type: 'array', items: { type: 'number' }, description }
      return null
    }
    default: {
      const sub = objectFields(f, schema)
      if (!sub || depth > 3) return null
      const props: Obj = {}
      for (const s of sub) {
        if (s.hidden === true || s.readOnly === true || s.localized) continue
        const js = fieldSchema(s, schema, depth + 1)
        if (js) props[s.name] = js
      }
      if (!Object.keys(props).length) return null
      return { type: 'object', properties: props, required: Object.keys(props), additionalProperties: false, description }
    }
  }
}

function outputSchema(targets: Target[], schema: SchemaIndex): Obj {
  const properties: Obj = {}
  for (const t of targets) properties[t.key] = t.output?.schema ?? (t.points ? pointsSchema(t.points.options, t.points.existing.length) : fieldSchema(t.field, schema) ?? { type: 'string' })
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}

/** TES-573: what the model returns for points (the server matches `search` to a document). */
function pointsSchema(o: ImagePointsOptions, existing: number): Obj {
  const room = o.max !== undefined ? Math.max(1, o.max - existing) : 8
  return { type: 'array', maxItems: room, description: 'Points on the image, the most important first', items: { type: 'object', additionalProperties: false, required: ['x', 'y', 'label', 'search'], properties: {
    x: { type: 'number', minimum: 0, maximum: 1, description: 'Centre of the item from the left edge, a fraction of the image width' },
    y: { type: 'number', minimum: 0, maximum: 1, description: 'Centre of the item from the top edge, a fraction of the image height' },
    label: { type: 'string', description: 'A short name for the item' },
    search: { type: 'string', description: 'Words that find the matching document in the catalogue; empty when none' },
  } } }
}

/** TES-573: points as lines a person reads in the review ("1. Linen shirt at 42% × 61% → Linen shirt (product)"). */
function pointsDisplay(v: unknown, titles: Map<string, string>, locale?: string): string | null {
  if (!Array.isArray(v) || !v.length) return null
  return v.filter(isObj).map((p, i) => {
    const id = isObj(p.ref) ? String(p.ref._ref ?? '') : ''
    const target = id ? ` → ${titles.get(id) ?? id}` : typeof p.href === 'string' ? ` → ${p.href}` : ''
    return `${i + 1}. ${imagePointLabel(p, locale) || '(no label)'} at ${Math.round(Number(p.x) * 100)}% × ${Math.round(Number(p.y) * 100)}%${target}`
  }).join('\n')
}

/** Model output → stored value (slugs wrapped, objects filtered to known sub-fields). Markdown stays a string: normalization converts it. */
function toValue(f: FieldDef, v: unknown, schema: SchemaIndex): unknown {
  if (f.type === 'slug') { // TES-316: the slug field's rule (its maxLength, default 96; no dash left at the cut)
    const slug = typeof v === 'string' ? contentSlug(v, (f.options?.maxLength as number | undefined) ?? 96) : ''
    return slug ? { _type: 'slug', current: slug } : undefined
  }
  if (f.type === 'number') return typeof v === 'number' ? v : Number.isFinite(Number(v)) ? Number(v) : undefined
  if (f.type === 'boolean') return typeof v === 'boolean' ? v : undefined
  if (f.type === 'array' && !isPortableText(f)) return Array.isArray(v) ? v : undefined
  const sub = objectFields(f, schema)
  if (sub) {
    if (!isObj(v)) return undefined
    const out: Obj = {}
    for (const s of sub) if (v[s.name] !== undefined) { const c = toValue(s, v[s.name], schema); if (c !== undefined) out[s.name] = c }
    return out
  }
  return typeof v === 'string' ? v.trim() : v
}

/** Human-readable value for diffs and prompts: Portable Text as Markdown, slugs as strings. */
function displayValue(f: FieldDef, v: unknown, schema: SchemaIndex): unknown {
  if (v === undefined || v === null) return null
  if (isPortableText(f)) return Array.isArray(v) ? blocksToMarkdown(v) : v
  if (f.type === 'slug') return isObj(v) ? v.current ?? null : v
  const sub = objectFields(f, schema)
  if (sub && isObj(v)) {
    const out: Obj = {}
    for (const s of sub) if (v[s.name] !== undefined) out[s.name] = displayValue(s, v[s.name], schema)
    return out
  }
  return v
}

/** The current document as the model should read it (system fields dropped, Portable Text as Markdown). */
function readable(doc: Obj, type: TypeDef, schema: SchemaIndex): Obj {
  const out: Obj = {}
  for (const f of type.fields) {
    const v = doc[f.name]
    if (v === undefined || aiExcluded(f)) continue // 0.20: options.aiAssist.exclude keeps a field away from the model
    if (f.localized && isObj(v)) out[f.name] = Object.fromEntries(Object.entries(v).map(([k, lv]) => [k, displayValue(f, lv, schema)]))
    else out[f.name] = displayValue(f, v, schema)
  }
  return out
}

/**
 * Attributes for a new document: dotted paths from the patch become nested objects. TES-470: only own properties are
 * walked, and a segment that reaches the prototype (`__proto__`, `constructor`, `prototype`) is refused: an inherited
 * object such as Object.prototype must never become the target of a write.
 */
export function mergeAttributes(base: Obj, set: Obj): Obj {
  const out = clone(base)
  for (const [path, v] of Object.entries(set)) {
    const segs = path.split('.')
    const bad = segs.find((s) => UNSAFE_KEYS.has(s))
    if (bad !== undefined) throw new SepareError(400, 'invalid_path', `Invalid path "${path}": "${bad}" is not a field name`, { hint: 'Paths name fields of the document: a.b' })
    let cur = out
    for (let i = 0; i < segs.length - 1; i++) {
      const next = own(cur, segs[i])
      if (!isObj(next)) cur[segs[i]] = {}
      cur = cur[segs[i]] as Obj
    }
    cur[segs[segs.length - 1]] = v
  }
  return out
}

/**
 * TES-815: the fields of a suggestion a person keeps (`paths`, some of its changes), or null for all of them. Only a
 * suggestion that edits one existing document applies in part; 400 with the fields otherwise.
 */
function keptPaths(r: AgentActionResult, paths: unknown): Set<string> | null {
  if (paths === undefined || paths === null) return null
  const all = r.changes.map((c) => c.path)
  if (r.documents.length !== 1 || r.documents[0].created || new Set(r.changes.map((c) => c.documentId)).size > 1) {
    throw new SepareError(400, 'bad_request', 'This suggestion applies as a whole', { hint: 'Leave paths out to apply it, or run the action on fewer fields' })
  }
  if (!Array.isArray(paths) || !paths.length || paths.some((x) => typeof x !== 'string' || !all.includes(x))) {
    throw new SepareError(400, 'bad_request', 'paths must be some of the suggestion\'s fields', { details: { fields: all }, hint: `Send paths from: ${all.join(', ')}; discard the suggestion to keep none` })
  }
  const keep = new Set(paths as string[])
  return keep.size === all.length ? null : keep
}
