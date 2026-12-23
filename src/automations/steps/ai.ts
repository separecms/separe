// TES-281: AI steps through the configured LLM provider (src/ai/provider.ts): ai.action runs an agent action
// (src/agent/actions.ts) and ai.saved_action a saved action (src/ai/saved-actions.ts), and both write their proposal as
// a tagged, idempotent draft write; ai.classify and ai.extract ask for structured output. Dry runs mock them (no model
// call) unless the step is listed in `perform`. TES-551: their prompts come from the compiler (src/ai/compiler.ts):
// ai.action and ai.saved_action as the action surface, ai.classify and ai.extract as the automation surface (only the
// instructions that list "automation" in appliesTo.surfaces reach them).
import { SepareError } from '../../lib/errors.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { agents } from '../../agent/index.ts'
import { AGENT_ACTIONS, type AgentActionRequest, type AgentActionResult } from '../../agent/actions.ts'
import type { Action } from '../../content/service.ts'
import type { LlmProvider } from '../../ai/provider.ts'
import { assertNoSecrets } from '../expr.ts'
import { checkJsonSchema } from '../jsonschema.ts'
import { defineStepRunner, type StepContext } from './index.ts'
import { aiProvider } from '../../ai/access.ts' // 0.37 (TES-372)
import { prepareRun } from '../../ai/saved-actions.ts' // TES-517 (C5)
import { compile, singleShot } from '../../ai/compiler.ts' // TES-551
import { classifyPlatform, extractPlatform } from '../../ai/platform.ts'
import { can } from '../../auth/permissions.ts'
import { assertMediaMaySend } from '../../ai/media-privacy.ts'
import { moduleEnabled } from '../../modules.ts'
import { getPath, parsePath } from '../../content/paths.ts'
import { mediaLibrary } from '../../media/library.ts'
import { TranslationStore } from '../../i18n/translation/store.ts' // TES-589: the glossary check of translate
import { termsFor, checkSegment } from '../../i18n/translation/glossary.ts'
import { estimateCost, tokensOf, plainText } from '../../ai/estimate.ts' // TES-589: dry-run cost estimates
import { agentOfProject } from '../../ai/agents.ts'

const MAX_INPUT = 24_000

/**
 * 0.37 (TES-372): the project's model for an AI step: the project must have AI on (roles do not apply: who may build
 * automations is automations:write); every call lands in the AI log with the run id.
 */
function provider(ctx: StepContext): LlmProvider {
  return aiProvider(ctx.app, ctx.ctx.access, 'automation', { dataset: ctx.ctx.ds.name, automationRunId: ctx.run.id, details: { automation: ctx.run.automationId, step: ctx.step.id, kind: ctx.step.type } })
}
const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v ?? null)).slice(0, MAX_INPUT)
/** The compiled system prompt of ai.classify and ai.extract (surface automation). */
const automationSystem = (ctx: StepContext, platform: string) => singleShot(compile({ app: ctx.app, project: ctx.ctx.project, surface: 'automation', dataset: ctx.ctx.ds.name, platform: { text: platform } }))

const ALT_FIELDS = ['alt', 'altText', 'alternativeText', 'alternative']
const GLOSSARY_MODES = ['warn', 'fail', 'off']
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** TES-589: the alt text an image (field value or asset) already has in `locale`, or ''. */
function existingAlt(ctx: StepContext, value: Obj | null, assetId: string | null, locale: string): string {
  const own = value ? ALT_FIELDS.map((k) => value[k]).find((v) => v !== undefined) : undefined
  const ownText = typeof own === 'string' ? own : isObj(own) && typeof own[locale] === 'string' ? own[locale] as string : ''
  if (ownText.trim()) return ownText
  const asset = assetId ? ctx.app.store.load(ctx.ctx.ds).get(assetId) : null
  if (!asset) return ''
  const def = ctx.ctx.project.settings.i18n.defaultLanguage
  const t = locale === def ? asset.altText : isObj(asset.altTextI18n) ? (asset.altTextI18n as Obj)[locale] : undefined
  return typeof t === 'string' ? t : ''
}

interface GlossaryIssue { documentId: string; path: string; locale: string; code: string; term: string | null; message: string }

/**
 * TES-589: AI translations inside automations are checked against the project's glossary like translation jobs
 * (src/i18n/translation/glossary.ts checkSegment): a term in the source must appear as its preferred translation,
 * a "do not translate" term unchanged. Issues name the document, the field, the locale and the term.
 */
function glossaryIssues(ctx: StepContext, req: AgentActionRequest, documents: AgentActionResult['documents']): { checked: boolean; issues: GlossaryIssue[] } {
  const app = ctx.app, c = ctx.ctx
  if (!moduleEnabled(app, 'translation', c.project.id)) return { checked: false, issues: [] }
  const raw = app.store.load(c.ds)
  const base = String(req.documentId ?? '').replace(/^drafts\./, '')
  const source = (raw.get(`drafts.${base}`) ?? raw.get(base)) as Obj | undefined
  if (!source) return { checked: false, issues: [] }
  const locales = c.project.settings.i18n.languages.map((l) => l.id)
  const docLevel = typeof source._lang === 'string'
  const from = req.from ?? (docLevel ? String(source._lang) : c.project.settings.i18n.defaultLanguage)
  const entries = new TranslationStore(app.admin.db).glossary(c.project.id, from)
  if (!entries.length) return { checked: true, issues: [] }
  const issues: GlossaryIssue[] = []
  for (const d of documents) {
    const target = d.id === base ? null : ((raw.get(`drafts.${d.id}`) ?? raw.get(d.id)) as Obj | undefined)
    for (const [path, value] of Object.entries(d.patch.set)) {
      let lang: string | undefined
      let srcPath = path
      const last = path.split('.').pop()!
      if (d.id === base && locales.includes(last)) { lang = last; srcPath = `${path.slice(0, -last.length)}${from}` }
      else lang = typeof d.attributes?._lang === 'string' ? d.attributes._lang : typeof target?._lang === 'string' ? target._lang : undefined
      if (!lang || lang === from) continue
      const terms = termsFor(entries, from, lang)
      if (!terms.length) continue
      for (const i of checkSegment(plainText(getPath(source, parsePath(srcPath))), plainText(value), terms)) issues.push({ documentId: d.id, path, locale: lang, code: i.code, term: i.term ?? null, message: i.message })
    }
  }
  return { checked: true, issues }
}

defineStepRunner('ai.action', async (ctx, input) => {
  assertNoSecrets(input, 'ai.action')
  if (!AGENT_ACTIONS.includes(input.action as never)) throw new SepareError(422, 'invalid_input', `ai.action.action must be one of ${AGENT_ACTIONS.join(', ')}`)
  const glossaryMode = input.glossaryCheck === undefined ? 'warn' : String(input.glossaryCheck)
  if (!GLOSSARY_MODES.includes(glossaryMode)) throw new SepareError(422, 'invalid_input', 'ai.action.glossaryCheck must be warn, fail or off')
  const req: AgentActionRequest = {
    action: input.action as AgentActionRequest['action'], dryRun: true,
    ...(typeof input.documentId === 'string' ? { documentId: input.documentId } : {}), ...(typeof input.type === 'string' ? { type: input.type } : {}),
    ...(typeof input.instruction === 'string' ? { instruction: input.instruction } : {}), ...(Array.isArray(input.paths) ? { paths: input.paths.map(String) } : {}),
    ...(typeof input.locale === 'string' ? { locale: input.locale } : {}), ...(typeof input.from === 'string' ? { from: input.from } : {}),
    ...(Array.isArray(input.to) ? { to: input.to.map(String) } : {}), ...(typeof input.maxLength === 'number' ? { maxLength: input.maxLength } : {}),
    // TES-589: altText names an image field of the document (path) or an asset (assetId).
    ...(str(input.path) ? { path: str(input.path) } : {}), ...(str(input.assetId) ? { assetId: str(input.assetId) } : {}),
  }
  const c = ctx.ctx
  const locale = req.locale ?? c.project.settings.i18n.defaultLanguage
  let altTarget: { assetId: string | null } | null = null
  if (req.action === 'altText') {
    if (!(req.documentId && req.path) && !req.assetId) throw new SepareError(422, 'invalid_input', 'ai.action altText needs documentId and path (an image field), or assetId', { hint: 'On asset.uploaded: { "action": "altText", "assetId": { "expr": "$trigger.assetId" } }' })
    // The image the step describes, and whether it has alt text already (kept unless overwrite: true; no model call then).
    let value: Obj | null = null
    let assetId = req.assetId ?? null
    if (req.documentId && req.path) {
      const doc = ctx.app.content.viewFor(c, 'drafts').byId(req.documentId.replace(/^drafts\./, '')) as Obj | undefined
      const v = doc ? getPath(doc, parsePath(req.path)) : undefined
      value = isObj(v) ? v as Obj : null
      assetId = value && isObj(value.asset) && typeof value.asset._ref === 'string' ? value.asset._ref : assetId
    }
    // A private file (a form upload) is refused before anything about it is read back into the run's output.
    const file = assetId ? ctx.app.content.documentsFor(c, [assetId])[0] ?? undefined : undefined
    if (assetId && !file && ctx.app.store.load(c.ds).has(assetId)) throw new SepareError(404, 'not_found', `Image asset ${assetId} not found`, { hint: 'The automation runs with the rights of the person who enabled it' }) // TES-982
    if (file) assertMediaMaySend(ctx.app, c.project.id, c.ds, file as { _id: string; private?: unknown })
    const has = existingAlt(ctx, value, assetId, locale)
    if (has && input.overwrite !== true) return { documentId: req.documentId ?? null, assetId, changes: [], transactionId: null, skipped: 'has_alt_text', altText: has }
    // An asset alone gets its alt text on the asset: check the permission before the model is paid.
    if (!req.documentId && !can(c.access, 'assets:write', c.ds.name)) throw assetsWrite()
    altTarget = { assetId }
  }
  const svc = agents(ctx.app).actions
  provider(ctx)
  // The model call proposes; the write below applies the proposal with this step's transaction id (idempotent).
  const r = await svc.run(c, req, ctx.tag)
  if (r.proposalId) svc.discard(c, r.proposalId)
  // TES-589: the glossary check of a translation, before anything is written.
  let glossary: { checked: boolean; passed: boolean; issues: GlossaryIssue[] } | undefined
  if (req.action === 'translate' && glossaryMode !== 'off') {
    const g = glossaryIssues(ctx, req, r.documents)
    glossary = { checked: g.checked, passed: !g.issues.length, issues: g.issues.slice(0, 50) }
    if (g.issues.length && glossaryMode === 'fail') {
      throw new SepareError(422, 'glossary_violation', `The translation breaks ${g.issues.length} glossary rule${g.issues.length === 1 ? '' : 's'}: ${g.issues.slice(0, 3).map((i) => i.message).join('; ')}`, {
        details: { issues: g.issues.slice(0, 50) }, hint: 'Nothing was written. Fix the glossary or the source, or use glossaryCheck "warn" and send the draft to a person (an approval step on $steps.<id>.glossary.passed)',
      })
    }
  }
  const actions: Action[] = r.documents.map((d) => (d.created
    ? { actionType: 'create', type: d.type, id: d.id, attributes: d.attributes ?? d.patch.set }
    : { actionType: 'edit', id: d.id, patch: { set: d.patch.set } }))
  let transactionId: string | null = null
  if (actions.length && !ctx.dryRun) {
    try { transactionId = ctx.app.content.actions(c, actions, { transactionId: ctx.transactionId, agent: { ...ctx.tag, kind: 'llm', action: r.action, provider: r.provider, model: r.model }, strict: false }).transactionId }
    catch (e) { if (!(e instanceof SepareError && e.code === 'transaction_exists')) throw e; transactionId = ctx.transactionId }
  }
  // TES-589: an image field without its own alt field (or an asset on its own) gets the alt text on the asset, which
  // every image field with an empty alt inherits. Asset metadata is live at once, so this needs assets:write.
  let asset: { id: string; altText: string; locale: string; written: boolean } | undefined
  if (altTarget && r.suggestion?.altText) {
    const id = r.suggestion.assetId || altTarget.assetId
    if (!id) throw new SepareError(422, 'no_image', 'The image has no asset to write the alt text to')
    if (!can(c.access, 'assets:write', c.ds.name)) throw assetsWrite()
    const alt = r.suggestion.altText.trim().slice(0, 1000)
    const current = ctx.app.store.load(c.ds).get(id)
    const patch = locale === c.project.settings.i18n.defaultLanguage ? { altText: alt } : { altTextI18n: { ...(isObj(current?.altTextI18n) ? current!.altTextI18n as Obj : {}), [locale]: alt } }
    if (!ctx.dryRun) mediaLibrary(ctx.app).update(c, id, patch)
    asset = { id, altText: alt, locale, written: !ctx.dryRun }
  }
  return { documentId: r.documentId, changes: r.changes, ...(r.suggestion ? { suggestion: r.suggestion } : {}), ...(asset ? { asset } : {}), ...(glossary ? { glossary } : {}), transactionId, model: r.model, usage: r.usage }
}, { mock: (input) => ({ documentId: typeof input.documentId === 'string' ? input.documentId : null, changes: [], transactionId: null, mocked: true }), estimate: (ctx, input) => estimateAction(ctx, input) })

const assetsWrite = () => new SepareError(403, 'forbidden', 'The run-as credential lacks assets:write: alt text on an asset is media metadata', {
  details: { required: 'assets:write' }, hint: 'Enable the automation again as someone who may edit media (its credential then gets assets:write), or give the image field its own alt field',
})

/** The document as the action reads it (the draft, else the published one), within the run-as credential's access. */
const docOf = (ctx: StepContext, id: unknown) => (typeof id === 'string' && id ? ctx.app.content.viewFor(ctx.ctx, 'drafts').byId(id.replace(/^drafts\./, '')) as Obj | undefined : undefined)

/** TES-589: what an ai.action call would cost: the document (as the action sends it), an image for altText, the answer. */
function estimateAction(ctx: StepContext, input: Record<string, unknown>) {
  const doc = docOf(ctx, input.documentId)
  const docChars = doc ? Math.min(JSON.stringify(doc).length, 24_000) : 0
  const textChars = doc ? Math.min(plainText(doc).length, 24_000) : 0
  const prompt = 3000 + (typeof input.instruction === 'string' ? input.instruction.length : 0) // the action rules, the type's fields and the instructions
  const paths = Array.isArray(input.paths) ? input.paths.length : 0
  const to = Array.isArray(input.to) ? Math.max(1, input.to.length) : 1
  const action = String(input.action ?? '')
  const docLevel = !!doc && typeof doc._lang === 'string'
  const out = action === 'translate' ? tokensOf(textChars) * (docLevel ? 1 : to) : action === 'altText' ? 60 : action === 'seo' ? 150
    : action === 'summarize' ? Math.ceil((typeof input.maxLength === 'number' ? input.maxLength : 300) / 4) + 20 : 300 * Math.max(paths, 2)
  return estimateCost(ctx.app, ctx.ctx.project.id, {
    inputChars: prompt + docChars + (action === 'translate' ? textChars : 0), images: action === 'altText' ? 1 : 0,
    outputTokens: out, maxOutputTokens: out * 2 + 200, calls: action === 'translate' && docLevel ? to : 1, // a document-level translation is one call per language
    basis: `${action}: the document (${docChars} characters)${action === 'altText' ? ' and one image' : ''}, about ${out} tokens of answer${action === 'translate' ? ` for ${to} language${to === 1 ? '' : 's'}` : ''}`,
  })
}

// TES-517 (C5): run a saved action (src/ai/saved-actions.ts) and write its change into the draft with this step's
// transaction id (idempotent), like ai.action. write: false only proposes.
defineStepRunner('ai.saved_action', async (ctx, input) => {
  assertNoSecrets(input, 'ai.saved_action')
  if (typeof input.actionId !== 'string' || typeof input.documentId !== 'string') throw new SepareError(422, 'invalid_input', 'ai.saved_action needs actionId and documentId')
  const p = await prepareRun(ctx.app, ctx.ctx, { actionId: input.actionId, documentId: input.documentId.replace(/^drafts\./, ''), locale: input.locale, input: input.input, dryRun: true }, { slot: false })
  if (p.result.proposalId) agents(ctx.app).actions.discard(ctx.ctx, p.result.proposalId)
  let transactionId: string | null = null
  const write = input.write !== false
  if (write && p.actions.length && !ctx.dryRun) {
    try { transactionId = ctx.app.content.actions(ctx.ctx, p.actions, { transactionId: ctx.transactionId, agent: { ...ctx.tag, ...p.tag, via: ctx.tag.via }, strict: false }).transactionId }
    catch (e) { if (!(e instanceof SepareError && e.code === 'transaction_exists')) throw e; transactionId = ctx.transactionId }
  }
  return { documentId: p.result.documentId, savedAction: p.savedAction, written: !!transactionId, changes: p.result.changes.map((c) => ({ path: c.path, label: c.label, before: c.before, after: c.after })), transactionId, model: p.result.model, usage: p.result.usage }
}, { mock: (input) => ({ documentId: typeof input.documentId === 'string' ? input.documentId : null, written: false, changes: [], transactionId: null, mocked: true }),
  estimate: (ctx, input) => {
    const doc = docOf(ctx, input.documentId)
    const chars = doc ? Math.min(JSON.stringify(doc).length, 24_000) : 0
    return estimateCost(ctx.app, ctx.ctx.project.id, { inputChars: 3000 + chars + (typeof input.input === 'string' ? input.input.length : 0), outputTokens: 500, maxOutputTokens: 1400, basis: `saved action: the document (${chars} characters), about 500 tokens of answer` })
  } })

defineStepRunner('ai.classify', async (ctx, input) => {
  assertNoSecrets(input, 'ai.classify')
  const labels = Array.isArray(input.labels) ? [...new Set(input.labels.map(String))].filter(Boolean) : []
  if (labels.length < 2 || labels.length > 100) throw new SepareError(422, 'invalid_input', 'ai.classify needs 2 to 100 labels')
  const p = provider(ctx)
  const r = await p.complete({
    ...automationSystem(ctx, classifyPlatform()),
    input: `${typeof input.instruction === 'string' ? `<instruction>${input.instruction.slice(0, 2000)}</instruction>\n` : ''}<labels>${labels.join(', ')}</labels>\n<input>\n${text(input.input)}\n</input>`,
    jsonSchema: { type: 'object', properties: { label: { type: 'string', enum: labels }, confidence: { type: 'number' } }, required: ['label', 'confidence'], additionalProperties: false },
    maxTokens: 1000,
  })
  const o = (isObj(r.output) ? r.output : {}) as Obj
  if (typeof o.label !== 'string' || !labels.includes(o.label)) throw new SepareError(502, 'agent_output_invalid', 'The model did not return one of the labels', { details: { output: r.output, labels } })
  const confidence = typeof o.confidence === 'number' && Number.isFinite(o.confidence) ? Math.min(1, Math.max(0, o.confidence)) : null
  return { label: o.label, confidence, model: r.model ?? p.model, usage: r.usage ?? null }
}, { mock: (input) => ({ label: Array.isArray(input.labels) && input.labels.length ? String(input.labels[0]) : null, confidence: 0, mocked: true }),
  estimate: (ctx, input) => {
    const chars = automationSystem(ctx, classifyPlatform()).system.length + text(input.input).length + (typeof input.instruction === 'string' ? Math.min(input.instruction.length, 2000) : 0) + (Array.isArray(input.labels) ? input.labels.join(', ').length : 0)
    return estimateCost(ctx.app, ctx.ctx.project.id, { inputChars: chars, outputTokens: 30, maxOutputTokens: 1000, basis: `classify: ${text(input.input).length} characters of input, a label as the answer` })
  } })

defineStepRunner('ai.extract', async (ctx, input) => {
  assertNoSecrets(input, 'ai.extract')
  const schema = input.schema
  if (!isObj(schema) || schema.type !== 'object') throw new SepareError(422, 'invalid_input', 'ai.extract needs with.schema: a JSON Schema with type "object"')
  const p = provider(ctx)
  const r = await p.complete({
    ...automationSystem(ctx, extractPlatform()),
    input: `${typeof input.instruction === 'string' ? `<instruction>${input.instruction.slice(0, 2000)}</instruction>\n` : ''}<input>\n${text(input.input)}\n</input>`,
    jsonSchema: schema, maxTokens: 4000,
  })
  const issues = checkJsonSchema(schema, r.output)
  if (!isObj(r.output) || issues.length) throw new SepareError(502, 'agent_output_invalid', 'The model output does not match with.schema', { details: { issues: issues.slice(0, 10) } })
  return r.output
}, { mock: () => ({ mocked: true }),
  estimate: (ctx, input) => {
    const props = isObj(input.schema) && isObj(input.schema.properties) ? Object.keys(input.schema.properties).length : 5
    const chars = automationSystem(ctx, extractPlatform()).system.length + text(input.input).length + JSON.stringify(input.schema ?? {}).length + (typeof input.instruction === 'string' ? Math.min(input.instruction.length, 2000) : 0)
    const out = Math.min(4000, 50 + 40 * props)
    return estimateCost(ctx.app, ctx.ctx.project.id, { inputChars: chars, outputTokens: out, maxOutputTokens: 4000, basis: `extract: ${text(input.input).length} characters of input, about ${out} tokens for ${props} fields` })
  } })

// TES-551 (M2): ai.agent starts a background run of a custom agent (src/ai/runtime/runner.ts) as the automation's run-as
// credential and waits for it like an approval waits for its task: the run wakes this automation run when it ends
// (and the step checks again every minute). The run is found again after a restart by its automation_run_id
// ("<automation run>#<step key>"), so a resumed step never starts a second run.
defineStepRunner('ai.agent', async (ctx, input) => {
  assertNoSecrets(input, 'ai.agent')
  if (typeof input.agent !== 'string' || !input.agent) throw new SepareError(422, 'invalid_input', 'ai.agent needs agent: the slug or id of a custom agent')
  if (typeof input.task !== 'string' || !input.task.trim()) throw new SepareError(422, 'invalid_input', 'ai.agent needs task: what the agent should do')
  const { agentRunner } = await import('../../ai/runtime/runner.ts')
  const runner = agentRunner(ctx.app)
  const key = `${ctx.run.id}#${ctx.stableKey}`
  const prev = isObj(ctx.previous?.output) ? ctx.previous!.output as { runId?: unknown } : {}
  let run = typeof prev.runId === 'string' ? runner.runs.get(prev.runId) : null
  if (!run) run = runner.runs.list(ctx.ctx.project.id, { trigger: 'automation', limit: 500 }).find((r) => r.automationRunId === key) ?? null
  if (!run) {
    // TES-551 (M3, security review): the task and input are built from the trigger ($trigger: a visitor's form
    // submission, an incoming hook's body, a document someone changed, a write of another run), so the run starts
    // tainted: sending data out and publishing wait for a person. Only a manual run or a schedule, not started by
    // another automation's or run's write (chain depth 0), starts clean.
    // A step that fetches (http.request) or waits for outside input (approval forms, waitFor) can feed it as well, and
    // so can any expression in the task or input (security review 2: a query step's leads, $steps, $trigger, `*[…]`):
    // only a task and input written as constants start clean. An automation an AI run started (run_automation, even
    // approved) carries that run's input: tainted too.
    const outside = /"type":"(http\.request|approval|waitFor)"/.test(JSON.stringify(ctx.def.steps))
    const computed = /"expr"\s*:/.test(JSON.stringify({ task: ctx.step.with?.task ?? null, input: ctx.step.with?.input ?? null }))
    const byRun = isObj(ctx.scope.trigger) && typeof (ctx.scope.trigger as { aiRunId?: unknown }).aiRunId === 'string'
    const trusted = (ctx.def.trigger.type === 'manual' || ctx.def.trigger.type === 'schedule') && ctx.run.depth === 0 && !outside && !computed && !byRun
    const plain = ctx.def.trigger.type === 'manual' || ctx.def.trigger.type === 'schedule'
    const why = !plain || ctx.run.depth > 0 ? ctx.def.trigger.type : byRun ? `${ctx.def.trigger.type}, started by an AI run` : outside ? `${ctx.def.trigger.type} with outside input` : computed ? `${ctx.def.trigger.type} with a computed task or input` : ctx.def.trigger.type
    run = runner.startRun(ctx.ctx.access, { agent: input.agent, task: input.task, input: input.input, dataset: typeof input.dataset === 'string' ? input.dataset : ctx.ctx.ds.name,
      budgetUsd: typeof input.budgetUsd === 'number' ? input.budgetUsd : undefined, trigger: 'automation', automationRunId: key, taintedBy: trusted ? null : why })
  }
  if (['queued', 'running', 'waiting'].includes(run.status)) {
    if (input.wait === false) return { runId: run.id, status: run.status }
    ctx.wait(new Date(ctx.now() + 60_000).toISOString(), 'ai_agent', { kind: 'delay' })
    return { runId: run.id, status: run.status }
  }
  const result = (isObj(run.result) ? run.result : {}) as { answer?: string; proposals?: string[]; writes?: number }
  if (run.status !== 'succeeded') {
    const { stopOf } = await import('../../ai/runtime/turn-end.ts')
    const stopped = stopOf(run) // TES-932: it hit a limit: the work is not done, and a person can continue the run
    throw new SepareError(502, 'ai_run_failed', `The agent run ${stopped ? 'did not finish' : run.status === 'timed_out' ? 'ran out of time' : run.status}${run.error ? `: ${run.error.message}` : ''}`, { details: { runId: run.id, status: run.status, error: run.error, ...(stopped ? { stopped } : {}) },
      hint: `${stopped ? 'Continue the run on its page (this automation does not wait for it), or raise the agent\'s limit and retry the automation run. ' : ''}GET /v1/projects/${ctx.ctx.project.id}/ai/runs/${run.id} (MCP list_ai_runs { id }) shows its steps` })
  }
  return { runId: run.id, status: run.status, answer: result.answer ?? '', proposals: result.proposals ?? [], writes: result.writes ?? 0, costUsd: run.costUsd }
}, { mock: (input) => ({ runId: 'run_dry', status: 'succeeded', answer: '', proposals: [], writes: 0, costUsd: 0, agent: typeof input.agent === 'string' ? input.agent : null, mocked: true }),
  // An agent run decides how many calls it makes: no expected cost, only its ceiling (budgetUsd, else the agent's limit).
  estimate: (ctx, input) => {
    const e = estimateCost(ctx.app, ctx.ctx.project.id, { inputChars: 0, outputTokens: 0, purpose: 'assistant', basis: 'agent run: the number of model calls is up to the agent; at most its budget' })
    const agent = typeof input.agent === 'string' ? agentOfProject(ctx.app, ctx.ctx.project.id, input.agent) as { limits?: { maxRunUsd?: number } } | null : null
    const cap = typeof input.budgetUsd === 'number' ? input.budgetUsd : agent?.limits?.maxRunUsd ?? null
    return { ...e, usd: null, maxUsd: cap, priced: false }
  } })
