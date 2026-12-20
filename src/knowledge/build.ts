// TES-763 (M3): the knowledge builder. A build turns a knowledge base's sources into one entry per topic and writes the
// entries into a content release, so a person reviews the whole build as one change set and publishes it (never
// straight to published content). It runs as an AI run of the project's "AI actions" agent (its switch stops it):
//
//   1. read     the sources (the base's GROQ filters, with the starter's own access) and their revisions; the entries
//               (with the open build release of the base laid over them). A source's passages are read only when a
//               step needs them (a new source to place, a topic to write), so an unchanged base reads none
//   2. compare  an entry a build wrote knows its sources' revisions (builtFrom): it is rewritten only when a source
//               changed or went, a person resolved an issue of its topic since, or the build is full. Sources no entry
//               is built from are new. An entry without builtFrom is written by hand: never rewritten, and the sources
//               it cites are not planned again.
//   3. plan     new sources are placed in topics (one model call per PLAN_BATCH sources): stable outline paths, below
//               the topic of a parent source; a missing parent topic becomes a group entry
//   4. write    one model call per topic: title, summary, body, critical facts and citations from the topic's
//               passages, with the resolutions of its earlier conflicts; conflicts between sources and gaps become
//               issues for people (Tasks, kind knowledge_issue: ./issues.ts)
//   5. release  each entry is a version of the base's open build release (created on the first write, reused while
//               it is open), so a next build before the publish adds to the same release
//
// Governed like every AI call (the AI module, ai:use, the project budget, the AI log) plus the build's own budget
// (budgetUsd) and the actions agent's switch, checked before each model call; a build that stops keeps what it wrote.
// A dry run reads and compares, makes no model call and writes nothing: what would be written and an estimate.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Access } from '../auth/permissions.ts'
import type { Doc } from '../query/index.ts'
import type { AgentTag } from '../store/types.ts'
import type { LlmProvider, LlmUsage } from '../ai/provider.ts'
import { SepareError, clientError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { baseOf } from '../lib/names.ts'
import { createHash } from 'node:crypto'
import { assertCan, principalKey } from '../auth/permissions.ts'
import { requireModule } from '../modules.ts'
import { assertWritable } from '../content/archive.ts'
import { documentTitle } from '../schema/title.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { blocksToMarkdown, markdownToBlocks } from '../content/markdown.ts'
import { releases } from '../releases/service.ts'
import { aiProvider, aiStatus } from '../ai/access.ts'
import { assertAgentEnabled, builtinAgent } from '../ai/agents.ts'
import { compile, singleShot } from '../ai/compiler.ts'
import { knowledgeBuildPlatform } from '../ai/platform.ts'
import { promptUser } from '../ai/memory.ts'
import { wrapData } from '../ai/assistant/prompt.ts'
import { estimateCost, sumEstimates } from '../ai/estimate.ts'
import { RunStore, type RunTrigger } from '../ai/runtime/store.ts'
import { ENTRY_TYPE, KNOWLEDGE_LIMITS, type EntryTag } from './model.ts'
import { knowledgeBase, type KnowledgeBase } from './bases.ts'
import { entryTreeOf, readCtx, sourceRefs } from './service.ts'
import { passages, currentRev, FILE_TYPE, type StoredPassage } from './passages.ts'
import { knowledgeStore, type BuildRecord, type IssueRecord, type IssueValue } from './store.ts'
import { slugSegment } from './stand-in.ts'
import { resolutionOutdated } from './issues.ts'
import { instructionStore, saveInstruction } from '../ai/instructions/service.ts'

export const BUILD_LIMITS = {
  /** Source documents one build reads (a larger base reads the first ones by id and says so). */
  sources: 2000,
  /** New sources one planning call places. */
  planBatch: 60,
  /** Characters of one source the planning call sees (its headings and its start). */
  planPreview: 400,
  /** Characters of passages one topic's writing call reads. */
  topicChars: 16_000,
  /** Topics one build writes (the rest wait for the next build). */
  topics: 200,
  /** Output tokens of one call. */
  outputTokens: 4000,
  /** Characters of an entry body the writing call returns that are kept. */
  bodyChars: 20_000,
} as const

export interface BuildOptions {
  dryRun?: boolean
  /** Rewrite every built entry, not only those whose sources changed. */
  full?: boolean
  /** At most this much for the build (USD); the project's budget applies too. */
  budgetUsd?: number
  trigger?: RunTrigger
  /** A model of the server's own (the demo seed's stand-in): used as it is, outside the project's AI governance. */
  provider?: LlmProvider
}

type Reason = 'new' | 'changed' | 'sources_added' | 'sources_gone' | 'resolution' | 'full' | 'group'
/** A source document of the build; `passages` reads its passages on first use (an unchanged source is never read). */
interface Source { key: string; dataset: string; id: string; type: string; doc: Doc; title: string; rev: string; updatedAt: string; parent: string | null; readonly passages: StoredPassage[] }
interface Topic { path: string; title: string; tag: EntryTag; entryId: string; parentId: string | null; existing: Doc | null; sources: Source[]; reason: Reason }

export interface BuildTopic { path: string; title: string; entryId: string; action: 'create' | 'update'; reason: Reason; sources: number; written?: boolean; error?: string }
export interface BuildReport {
  base: { id: string; name: string; dataset: string }
  dryRun: boolean; full: boolean
  sources: { read: number; new: number; truncated: boolean }
  /** Topics to write (a dry run) or written, in path order. */
  topics: BuildTopic[]
  /** Built entries whose sources did not change. */
  unchanged: number
  /** New sources the plan placed in no topic (or on an entry written by hand), and topics past the build's limit. */
  left: { dataset: string; document: string; title: string; reason: string }[]
  /** Issues raised by this build, and resolved ones it found out of date (the sources agree now). */
  issues: { id: string; kind: 'conflict' | 'gap'; topic: string; title: string }[]
  outdated: { id: string; topic: string; title: string }[]
  release: { id: string; title: string; reused: boolean } | null
  estimate: { calls: number; inputTokens: number; outputTokens: number; usd: number | null; maxUsd: number | null; priced: boolean; model: string | null }
  ai?: { canUse: boolean; reason: string | null; message: string | null }
  model: string | null
  calls: number
  costUsd: number
  /** Why the build stopped before the end (the budget, the agent's switch, a cancel, an error); what it wrote stays. */
  stopped?: { code: string; message: string }
}

const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['topics', 'gaps'],
  properties: {
    topics: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['path', 'title', 'tag', 'sources'], properties: {
      path: { type: 'string', description: 'Lower-case slugs joined by "/"' }, title: { type: 'string' }, tag: { type: 'string', enum: ['core', 'peripheral'] },
      sources: { type: 'array', items: { type: 'string' }, description: 'The ids of the sources in this topic' } } } },
    gaps: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['topic', 'question'], properties: { topic: { type: 'string' }, question: { type: 'string' } } } },
  },
}
const WRITE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title', 'summary', 'body', 'critical', 'citations', 'conflicts', 'gaps'],
  properties: {
    title: { type: 'string' }, summary: { type: 'string', description: 'One or two sentences: what the entry answers' }, body: { type: 'string', description: 'Markdown' },
    critical: { type: 'array', items: { type: 'string' } },
    citations: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['document', 'passage'], properties: { document: { type: 'string' }, passage: { type: 'string' } } } },
    conflicts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['fact', 'values'], properties: {
      fact: { type: 'string', description: 'What the sources disagree about' },
      values: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['value', 'document', 'passage'], properties: { value: { type: 'string' }, document: { type: 'string' }, passage: { type: 'string' } } } } } } },
    gaps: { type: 'array', items: { type: 'string' } },
  },
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 160)
const sourceKey = (dataset: string, id: string) => `${dataset}\u0000${baseOf(id)}`
const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 8)
/** An outline path as the build writes it: slug segments, at most KNOWLEDGE_LIMITS.depth levels. */
export function cleanPath(p: string): string {
  return String(p ?? '').split('/').map((x) => slugSegment(x)).filter(Boolean).slice(0, KNOWLEDGE_LIMITS.depth).join('/')
}
const humanize = (seg: string) => seg.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
export const conflictSignature = (topic: string, fact: string) => `conflict:${topic}:${norm(fact)}`
export const gapSignature = (topic: string, question: string) => `gap:${topic}:${norm(question)}`

class Stop extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

/** The builds running in this process (a cancel asks one to stop before its next step). */
const running = new Map<string, { cancel: boolean; done: Promise<void> }>()

export class KnowledgeBuilder {
  readonly app: App
  constructor(app: App) { this.app = app }

  get store() { return knowledgeStore(this.app.admin.db) }
  get runs() { return new RunStore(this.app.admin.db) }

  /** A build marked running that this process does not run: the process that ran it stopped. Failed, with its run. */
  #settle(b: BuildRecord): BuildRecord {
    if (b.status !== 'running' || running.has(b.id)) return b
    const run = b.runId ? this.runs.get(b.runId) : null
    if (run && run.status === 'running') this.runs.finish(run.id, 'failed', { error: { code: 'interrupted', message: 'The server stopped while this run was working' } })
    this.store.finishBuild(b.id, 'failed', { error: { code: 'knowledge_build_interrupted', message: 'The server stopped while the build ran', hint: 'Start the build again: it continues with what changed' } })
    return this.store.build(b.id)!
  }

  list(projectId: string, base: string, limit = 20): BuildRecord[] { return this.store.builds(projectId, base, limit).map((b) => this.#settle(b)) }
  get(projectId: string, base: string, id: string): BuildRecord {
    const b = this.store.build(id)
    if (!b || b.projectId !== projectId || b.base !== base) {
      throw new SepareError(404, 'knowledge_build_not_found', `No build ${id} of the knowledge base ${base}`, { hint: 'GET …/knowledge/<base>/builds lists the builds (MCP get_knowledge_build without build: the newest)' })
    }
    return this.#settle(b)
  }
  /** Resolves when the build has ended (tests, the demo seed). */
  async wait(id: string): Promise<void> { await running.get(id)?.done }
  /** Ask a running build to stop before its next step (it keeps what it wrote). */
  cancel(projectId: string, base: string, id: string): BuildRecord {
    const b = this.get(projectId, base, id)
    const r = running.get(b.id)
    if (b.status !== 'running' || !r) throw new SepareError(409, 'knowledge_build_finished', `Build ${id} is ${b.status}`, { hint: 'Only a running build can be cancelled' })
    r.cancel = true
    return b
  }

  /**
   * Start a build of `baseId` as `access`. A dry run answers its report
   * at once; a build answers its record (status running) and works in the background: `wait(id)`, or read it again.
   */
  async start(access: Access, baseId: string, o: BuildOptions = {}): Promise<{ dryRun: true; report: BuildReport } | { dryRun: false; build: BuildRecord }> {
    const app = this.app
    requireModule(app, 'knowledge', access.projectId)
    const project = app.project(access.projectId)
    const base = knowledgeBase(app, project.id, baseId)
    const ds = app.admin.dataset(project.id, base.dataset)
    if (!ds) throw new SepareError(409, 'knowledge_base_invalid', `The dataset ${base.dataset} of the knowledge base ${base.id} is gone`, { hint: 'Point the base at a dataset of the project (PUT …/knowledge)' })
    const ctx: Ctx = { project, ds, access }
    const bctx = ctx
    assertCan(bctx.access, 'content:write', ds.name, ENTRY_TYPE)
    if (o.budgetUsd !== undefined && (typeof o.budgetUsd !== 'number' || !Number.isFinite(o.budgetUsd) || o.budgetUsd <= 0 || o.budgetUsd > 1000)) {
      throw new SepareError(400, 'bad_request', 'budgetUsd must be a number above 0 and at most 1000', { hint: 'Leave it out to stay within the project\'s AI budget only' })
    }
    if (o.dryRun) {
      const report = await this.#run(bctx, base, o, null)
      return { dryRun: true, report }
    }
    assertWritable(app.admin, ctx.project.id)
    const busy = this.store.builds(ctx.project.id, base.id, 5).map((b) => this.#settle(b)).find((b) => b.status === 'running')
    if (busy) throw new SepareError(409, 'knowledge_build_running', `A build of the knowledge base ${base.id} is running (${busy.id})`, { details: { build: busy.id }, hint: 'Wait for it to end (get_knowledge_build), or cancel it' })
    // The gates come first: the AI module, ai:use, the budget (aiProvider), the actions agent's switch.
    const agent = assertAgentEnabled(app, ctx.project.id, 'actions')
    const provider = o.provider ?? aiProvider(app, bctx.access, 'action', { dataset: ds.name, details: { purpose: 'knowledge_build', base: base.id } })
    const starter = principalKey(bctx.access.principal) ?? 'system'
    const run = this.runs.create({ projectId: ctx.project.id, dataset: ds.name, agentId: agent.id, agentVersion: agent.version, trigger: o.trigger ?? 'api', starter,
      userId: bctx.access.principal.kind === 'user' ? bctx.access.principal.user.id : null, task: `Build the knowledge base "${base.name}"${o.full ? ' (full)' : ''}`,
      input: { knowledgeBuild: base.id, full: !!o.full, ...(o.budgetUsd ? { budgetUsd: o.budgetUsd } : {}) }, autonomy: 'suggest', budgetUsd: o.budgetUsd ?? null })
    const build = this.store.createBuild({ projectId: ctx.project.id, base: base.id, dataset: ds.name, runId: run.id, full: !!o.full, startedBy: starter })
    const tag: AgentTag = { ...(bctx.access.agent ?? {}), kind: 'llm', action: 'knowledge_build', provider: provider.name, model: provider.model, agentId: agent.id, agentName: agent.name, aiRunId: run.id,
      label: 'Knowledge build', ...(bctx.access.principal.kind === 'user' ? { userId: bctx.access.principal.user.id, via: bctx.access.agent?.via ?? 'studio' } : { via: bctx.access.agent?.via ?? 'api' }) }
    const wctx: Ctx = { ...bctx, access: { ...bctx.access, agent: tag } }
    const slot = { cancel: false, done: Promise.resolve() }
    running.set(build.id, slot)
    app.activity.record({ action: 'knowledge.build_started', projectId: ctx.project.id, dataset: ds.name, actor: bctx.access, target: { type: 'knowledge_build', id: build.id, label: base.name },
      details: { base: base.id, full: !!o.full, runId: run.id, ...(o.budgetUsd ? { budgetUsd: o.budgetUsd } : {}) } })
    slot.done = (async () => {
      let report: BuildReport | null = null
      try {
        report = await this.#run(wctx, base, o, { build, runId: run.id, provider, slot })
        const status = report.stopped?.code === 'cancelled' ? 'cancelled' : 'succeeded'
        this.store.finishBuild(build.id, status, { report, costUsd: report.costUsd })
        this.runs.finish(run.id, status, { result: { knowledgeBuild: build.id, written: report.topics.filter((t) => t.written).length, issues: report.issues.length, release: report.release?.id ?? null, ...(report.stopped ? { stopped: report.stopped } : {}) } })
      } catch (e) {
        const err = { ...clientError(e, 'knowledge build'), ...(e instanceof SepareError && e.hint ? { hint: e.hint } : {}) }
        this.store.finishBuild(build.id, 'failed', { error: err, report: report ?? undefined })
        this.runs.finish(run.id, 'failed', { error: err })
        if (!(e instanceof SepareError)) console.error('[separe] knowledge build failed', e)
      } finally {
        running.delete(build.id)
        const b = this.store.build(build.id)
        const r = b?.report as BuildReport | null
        app.activity.record({ action: 'knowledge.build_finished', projectId: ctx.project.id, dataset: ds.name, actor: bctx.access, target: { type: 'knowledge_build', id: build.id, label: base.name },
          details: { base: base.id, status: b?.status ?? 'failed', written: r?.topics.filter((t) => t.written).length ?? 0, issues: r?.issues.length ?? 0, release: r?.release?.id ?? null, costUsd: b?.costUsd ?? 0 } })
      }
    })()
    return { dryRun: false, build }
  }

  // ------------------------------------------------------------------------------------------------ the work

  async #run(ctx: Ctx, base: KnowledgeBase, o: BuildOptions, live: { build: BuildRecord; runId: string; provider: LlmProvider; slot: { cancel: boolean } } | null): Promise<BuildReport> {
    const app = this.app
    const runs = this.runs
    const pid = ctx.project.id
    const locale = ctx.project.settings.i18n.defaultLanguage
    const schema = app.schemas.get(pid)
    const report: BuildReport = {
      base: { id: base.id, name: base.name, dataset: base.dataset }, dryRun: !live, full: !!o.full, sources: { read: 0, new: 0, truncated: false },
      topics: [], unchanged: 0, left: [], issues: [], outdated: [], release: null,
      estimate: { calls: 0, inputTokens: 0, outputTokens: 0, usd: null, maxUsd: null, priced: false, model: null }, model: live?.provider.model ?? null, calls: 0, costUsd: 0,
    }
    const step = <T>(kind: 'note' | 'model' | 'tool', name: string, args: string, fn: () => T | Promise<T>, detail?: (r: T) => { summary?: string; target?: string }): Promise<T> => {
      if (!live) return Promise.resolve(fn())
      const s = runs.startStep(live.runId, kind, name, args)
      return Promise.resolve().then(fn).then((r) => { runs.finishStep(live.runId, s.seq, { status: 'ok', detail: { ...(detail?.(r) ?? {}), read: kind === 'note' } }); return r },
        (e) => { runs.finishStep(live.runId, s.seq, { status: 'error', error: e instanceof SepareError ? e.code : e instanceof Stop ? e.code : 'error' }); throw e })
    }

    // 1. read: the sources and the entries.
    const sources = await step('note', 'read_sources', base.sources.length ? base.sources.map((s) => `${s.dataset}: ${s.filter ?? 'everything'}`).join('; ') : `${base.dataset}: everything`,
      () => this.#sources(ctx, base, report), (m) => ({ summary: `Read ${m.size} source${m.size === 1 ? '' : 's'}` }))
    const ds = ctx.ds
    const view = app.content.viewFor(ctx, 'drafts')
    const openRelease = this.#openRelease(ctx, base)
    const overlay = new Map<string, Doc | null>()
    for (const v of openRelease ? releases(app).store.versions(ds.id, openRelease) : []) {
      if (v.type !== ENTRY_TYPE) continue
      overlay.set(v.documentId, v.action === 'unpublish' || !v.document ? null : { ...v.document, _id: v.documentId, _type: ENTRY_TYPE } as Doc)
    }
    const live0 = schema.get(ENTRY_TYPE) ? view.byType(ENTRY_TYPE) : []
    const entryDocs = new Map<string, Doc>()
    for (const d of live0) entryDocs.set(baseOf(d._id), d)
    for (const [id, d] of overlay) { if (d) entryDocs.set(id, d); else entryDocs.delete(id) }
    const tree = entryTreeOf(app, ctx, view, [...entryDocs.values()])
    const pathOf = new Map<string, string>() // path → entry id
    for (const [id, p] of tree.path) pathOf.set(p, id)
    const issues = this.store.issues(pid, { base: base.id, status: 'all' })

    // 2. compare: the topics of the entries a build wrote; what is assigned.
    const assigned = new Set<string>()
    const topics = new Map<string, Topic>() // by path
    const handWritten = new Set<string>()
    for (const [id, d] of tree.byId) {
      const path = tree.path.get(id) ?? id
      const built = sourceRefs(d.builtFrom, base.dataset)
      if (!built.length) {
        handWritten.add(path)
        for (const c of sourceRefs(d.citations, base.dataset)) assigned.add(sourceKey(c.dataset, c.document))
        continue
      }
      for (const r of built) assigned.add(sourceKey(r.dataset, r.document))
      const present = built.map((r) => sources.get(sourceKey(r.dataset, r.document))).filter((x): x is Source => !!x)
      const gone = built.filter((r) => !sources.has(sourceKey(r.dataset, r.document)))
      const builtAt = str(d.builtAt)
      const changed = built.some((r) => { const s = sources.get(sourceKey(r.dataset, r.document)); return !!s && (r.revision ? r.revision !== s.rev : !!builtAt && s.updatedAt > builtAt) })
      const resolved = issues.some((i) => i.topic === path && i.status === 'resolved' && !!i.decidedAt && (!builtAt || i.decidedAt > builtAt))
      const reason: Reason | null = !present.length ? 'sources_gone' : o.full ? 'full' : gone.length || changed ? 'changed' : resolved ? 'resolution' : null
      const tag = d.tag === 'core' || d.tag === 'peripheral' ? d.tag : 'peripheral'
      if (reason === 'sources_gone') {
        this.#raise(ctx, base, live?.build.id ?? null, report, issues, { kind: 'gap', topic: path, entryId: id, signature: gapSignature(path, 'sources gone'),
          title: `The sources of "${documentTitle(schema.get(ENTRY_TYPE), d, locale) || path}" are gone`, data: { question: 'Every source this entry was built from is deleted, unreadable or no longer a source of the base. Keep the entry as it is, rewrite it by hand, or delete it.', sources: built } }, !live)
        continue
      }
      if (!reason) { report.unchanged++; continue }
      topics.set(path, { path, title: documentTitle(schema.get(ENTRY_TYPE), d, locale) || humanize(path.split('/').pop()!), tag, entryId: id, parentId: parentOf(d), existing: d, sources: present, reason })
    }
    const fresh = [...sources.values()].filter((s) => !assigned.has(s.key))
    report.sources.new = fresh.length

    // 3. plan: new sources into topics.
    const parentTopicOf = (s: Source): string | null => {
      if (!s.parent) return null
      const k = sourceKey(s.dataset, s.parent)
      for (const [id, d] of tree.byId) if (sourceRefs(d.builtFrom, base.dataset).some((r) => sourceKey(r.dataset, r.document) === k)) return tree.path.get(id) ?? null
      for (const t of topics.values()) if (t.sources.some((x) => x.key === k)) return t.path
      return null
    }
    const depthOf = (s: Source, seen = new Set<string>()): number => { if (!s.parent || seen.has(s.key)) return 0; seen.add(s.key); const p = sources.get(sourceKey(s.dataset, s.parent)); return p ? 1 + depthOf(p, seen) : 0 }
    fresh.sort((a, b) => depthOf(a) - depthOf(b) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key))
    const est: ReturnType<typeof estimateCost>[] = []
    const purpose = base.purpose
    if (!live) {
      for (let i = 0; i < fresh.length; i += BUILD_LIMITS.planBatch) {
        const chars = fresh.slice(i, i + BUILD_LIMITS.planBatch).reduce((n, s) => n + Math.min(BUILD_LIMITS.planPreview + 200, s.passages.reduce((m, p) => m + p.text.length, 0) + 200), 0)
        est.push(estimateCost(app, pid, { inputChars: chars + 4000, outputTokens: 60 * Math.min(BUILD_LIMITS.planBatch, fresh.length - i), maxOutputTokens: BUILD_LIMITS.outputTokens, basis: 'plan' }))
      }
      // The written topics of a dry run: the changed ones, and (at most) one per new source.
      for (const t of topics.values()) report.topics.push({ path: t.path, title: t.title, entryId: t.entryId, action: 'update', reason: t.reason, sources: t.sources.length })
      for (const s of fresh) report.topics.push({ path: '', title: s.title, entryId: '', action: 'create', reason: 'new', sources: 1 }) // the plan places it: no path before the model call
      for (const t of [...topics.values()].map((x) => x.sources).concat(fresh.map((s) => [s]))) {
        const chars = Math.min(BUILD_LIMITS.topicChars, t.reduce((n, s) => n + s.passages.reduce((m, p) => m + p.text.length, 0), 0))
        est.push(estimateCost(app, pid, { inputChars: chars + 4000, outputTokens: 900, maxOutputTokens: BUILD_LIMITS.outputTokens, basis: 'write' }))
      }
      const sum = sumEstimates(est)
      report.estimate = { calls: sum.steps, inputTokens: sum.inputTokens, outputTokens: sum.outputTokens, usd: sum.usd, maxUsd: sum.maxUsd, priced: sum.priced, model: est[0]?.model ?? null }
      const st = aiStatus(app, ctx.access, 'action')
      report.ai = { canUse: st.canUse, reason: st.reason, message: st.message }
      report.release = openRelease ? { id: openRelease, title: releases(app).store.release(ds.id, openRelease)?.title ?? openRelease, reused: true } : null
      return report
    }

    const provider = live.provider
    const agent = builtinAgent(app, pid, 'actions')
    const { system, logDetails } = singleShot(compile({ app, project: ctx.project, surface: 'action', dataset: ds.name, agent,
      platform: { text: knowledgeBuildPlatform({ projectName: ctx.project.name, baseName: base.name, purpose, locale }) }, task: { type: ENTRY_TYPE, locale }, user: promptUser(ctx.access) }))
    const usage: LlmUsage = {}
    const gate = () => {
      if (live.slot.cancel) throw new Stop('cancelled', 'The build was cancelled')
      const a = builtinAgent(app, pid, 'actions')
      if (!a.enabled) throw new Stop('ai_agent_disabled', 'The AI actions agent was turned off')
      if (o.budgetUsd !== undefined && report.costUsd >= o.budgetUsd) throw new Stop('knowledge_build_budget', `The build reached its budget of $${o.budgetUsd}`)
    }
    const call = async (name: 'plan' | 'write', target: string, input: string): Promise<Record<string, unknown>> => {
      gate()
      return step('model', name, target, async () => {
        const r = await provider.complete({ system, input, jsonSchema: name === 'plan' ? PLAN_SCHEMA : WRITE_SCHEMA, maxTokens: BUILD_LIMITS.outputTokens, logDetails: { ...logDetails, purpose: 'knowledge_build', step: name, base: base.id, build: live.build.id } })
        report.calls++
        const u = r.usage ?? {}
        for (const k of ['inputTokens', 'outputTokens', 'costUsd'] as const) usage[k] = (usage[k] ?? 0) + (u[k] ?? 0)
        report.costUsd = Math.round((usage.costUsd ?? 0) * 1e6) / 1e6
        report.model = r.model ?? provider.model
        runs.addUsage(live.runId, u)
        return isObj(r.output) ? r.output : {}
      }, () => ({ summary: name === 'plan' ? 'Placed sources in topics' : `Wrote ${target}`, target }))
    }

    try {
      // 3. plan
      for (let i = 0; i < fresh.length; i += BUILD_LIMITS.planBatch) {
        const batch = fresh.slice(i, i + BUILD_LIMITS.planBatch)
        const byId = new Map(batch.map((s) => [s.id, s]))
        const data = {
          purpose, outline: [...tree.path.entries()].map(([id, p]) => ({ path: p, title: documentTitle(schema.get(ENTRY_TYPE), tree.byId.get(id)!, locale) || p })).concat([...topics.values()].filter((t) => !t.existing).map((t) => ({ path: t.path, title: t.title }))).slice(0, KNOWLEDGE_LIMITS.outlineEntries),
          sources: batch.map((s) => ({ id: s.id, dataset: s.dataset, type: s.type, title: s.title, parent: s.parent, parentTopic: parentTopicOf(s),
            headings: [...new Set(s.passages.map((p) => p.heading).filter(Boolean))].slice(0, 12), preview: s.passages.map((p) => p.text).join('\n').slice(0, BUILD_LIMITS.planPreview) })),
        }
        const out = await call('plan', `${batch.length} source${batch.length === 1 ? '' : 's'}`, `Place these sources in topics of the knowledge base.\n${wrapData('knowledge:plan', JSON.stringify(data))}`)
        const placed = new Set<string>()
        for (const t of Array.isArray(out.topics) ? out.topics.filter(isObj) : []) {
          const path = cleanPath(str(t.path))
          const srcs = (Array.isArray(t.sources) ? t.sources : []).map((x) => byId.get(baseOf(String(x)))).filter((x): x is Source => !!x && !placed.has(x.key))
          if (!path || !srcs.length) continue
          for (const s of srcs) placed.add(s.key)
          if (handWritten.has(path)) { for (const s of srcs) report.left.push({ dataset: s.dataset, document: s.id, title: s.title, reason: `The plan placed it on the entry ${path}, which is written by hand` }); continue }
          const had = topics.get(path)
          if (had) { had.sources.push(...srcs); if (had.existing && had.reason !== 'full') had.reason = 'sources_added'; continue }
          const existingId = pathOf.get(path)
          const existing = existingId ? tree.byId.get(existingId) ?? null : null
          if (existing) { report.unchanged = Math.max(0, report.unchanged - 1) }
          topics.set(path, { path, title: str(t.title).trim().slice(0, 200) || humanize(path.split('/').pop()!), tag: t.tag === 'core' ? 'core' : 'peripheral',
            entryId: existingId ?? this.#newId(base, path, entryDocs), parentId: existing ? parentOf(existing) : null, existing, sources: existing ? [...sourceRefs(existing.builtFrom, base.dataset).map((r) => sources.get(sourceKey(r.dataset, r.document))).filter((x): x is Source => !!x), ...srcs] : srcs,
            reason: existing ? 'sources_added' : 'new' })
        }
        for (const s of batch) if (!placed.has(s.key)) report.left.push({ dataset: s.dataset, document: s.id, title: s.title, reason: 'The plan placed it in no topic' })
        for (const g of Array.isArray(out.gaps) ? out.gaps.filter(isObj) : []) {
          const topic = cleanPath(str(g.topic)) || '(base)', q = str(g.question).trim()
          if (q) this.#raise(ctx, base, live.build.id, report, issues, { kind: 'gap', topic, entryId: pathOf.get(topic) ?? topics.get(topic)?.entryId ?? null, signature: gapSignature(topic, q), title: `Not in the sources: ${q}`, data: { question: q } }, false)
        }
      }
      // Missing ancestors of new topics become group entries; parents are set from the paths.
      for (const t of [...topics.values()].filter((x) => !x.existing)) {
        const segs = t.path.split('/')
        for (let i = 1; i < segs.length; i++) {
          const p = segs.slice(0, i).join('/')
          if (pathOf.has(p) || topics.has(p)) continue
          topics.set(p, { path: p, title: humanize(segs[i - 1]), tag: 'peripheral', entryId: this.#newId(base, p, entryDocs), parentId: null, existing: null, sources: [], reason: 'group' })
        }
      }
      for (const t of topics.values()) {
        if (t.existing) continue
        const parentPath = t.path.includes('/') ? t.path.slice(0, t.path.lastIndexOf('/')) : null
        t.parentId = parentPath ? pathOf.get(parentPath) ?? topics.get(parentPath)?.entryId ?? null : null
      }

      // 4. write, 5. release
      const ordered = [...topics.values()].sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path))
      let order = 1000
      for (const t of ordered) {
        if (report.topics.filter((x) => x.written).length >= BUILD_LIMITS.topics) {
          for (const s of t.sources) report.left.push({ dataset: s.dataset, document: s.id, title: s.title, reason: `Past the build's limit of ${BUILD_LIMITS.topics} topics: the next build writes it` })
          continue
        }
        const item: BuildTopic = { path: t.path, title: t.title, entryId: t.entryId, action: t.existing ? 'update' : 'create', reason: t.reason, sources: t.sources.length }
        report.topics.push(item)
        const doc = t.reason === 'group' ? this.#groupDoc(t, (order += 10)) : await this.#writeTopic(ctx, base, t, issues, report, live.build.id, call, (order += 10))
        await step('tool', 'add_to_release', t.path, () => this.#putVersion(ctx, base, live.build, report, t, doc), () => ({ summary: `${t.existing ? 'Updated' : 'Added'} ${t.path}`, target: t.path }))
        item.written = true
      }
    } catch (e) {
      if (!(e instanceof Stop) && !(e instanceof SepareError && ['ai_budget_exceeded', 'ai_agent_disabled', 'module_disabled', 'ai_disabled', 'ai_forbidden'].includes(e.code))) throw e
      report.stopped = { code: e instanceof Stop ? e.code : (e as SepareError).code, message: e.message }
    }
    return report
  }

  /** The sources of a base, read with the caller's access (in id order, at most BUILD_LIMITS.sources). */
  #sources(ctx: Ctx, base: KnowledgeBase, report: BuildReport): Map<string, Source> {
    const app = this.app
    const out = new Map<string, Source>()
    const defs = base.sources.length ? base.sources : [{ dataset: base.dataset }]
    const locale = ctx.project.settings.i18n.defaultLanguage
    const schema = app.schemas.get(ctx.project.id)
    for (const def of defs) {
      const sctx = readCtx(app, ctx.access, def.dataset)
      if (!sctx) continue
      const filter = (def as { filter?: string }).filter
      const q = `*[${filter ? `(${filter}) && ` : ''}_type != "${ENTRY_TYPE}"]._id`
      const ids = app.content.query(sctx, q, {}, 'drafts').result
      const list = [...new Set((Array.isArray(ids) ? ids : []).map((x) => baseOf(String(x))))].sort()
      for (const id of list) {
        if (out.size >= BUILD_LIMITS.sources) { report.sources.truncated = true; break }
        const key = sourceKey(def.dataset, id)
        if (out.has(key)) continue
        let doc: Doc
        try { doc = passages(app).source(sctx, id, 'drafts') } catch { continue }
        // The passages are read when a step needs them (a new source, a topic to write): an unchanged source is never read.
        let read: StoredPassage[] | null = null
        out.set(key, { key, dataset: def.dataset, id, type: doc._type, doc, title: (doc._type === FILE_TYPE ? str(doc.title) || str(doc.originalFilename) : documentTitle(schema.get(doc._type), doc, locale)) || id,
          rev: currentRev(doc), updatedAt: str(doc._updatedAt), parent: parentOf(doc) ? baseOf(parentOf(doc)!) : null,
          get passages() {
            if (!read) { try { read = passages(app).of(sctx, id, 'drafts').passages } catch { read = [] } }
            return read
          } })
      }
    }
    report.sources.read = out.size
    return out
  }

  /** The base's open build release (the newest build's, while it is active), else null. */
  #openRelease(ctx: Ctx, base: KnowledgeBase): string | null {
    const last = this.store.lastWithRelease(ctx.project.id, base.id)
    if (!last?.releaseId) return null
    return releases(this.app).store.release(ctx.ds.id, last.releaseId)?.state === 'active' ? last.releaseId : null
  }

  /** A stable, readable id for a new entry: ke-<base>-<path>, with a hash when it is taken or too long. */
  #newId(base: KnowledgeBase, path: string, taken: Map<string, Doc>): string {
    const plain = `ke-${base.id}-${path.replace(/\//g, '--')}`
    const id = plain.length <= 100 ? plain : `${plain.slice(0, 90)}-${hash(path)}`
    return taken.has(id) && cleanPath(str((taken.get(id)!.slug as { current?: unknown } | undefined)?.current)) !== path.split('/').pop() ? `${id.slice(0, 110)}-${hash(path)}` : id
  }

  #groupDoc(t: Topic, order: number): Record<string, unknown> {
    return {
      title: t.title, slug: { _type: 'slug', current: t.path.split('/').pop() }, tag: t.tag, summary: `Entries about ${t.title.toLowerCase()}.`, order,
      body: [], ...(t.parentId ? { parent: { _type: 'reference', _ref: t.parentId } } : {}), builtAt: nowIso(),
    }
  }

  /** One topic's writing call, its issues, and the entry document it gives. */
  async #writeTopic(ctx: Ctx, base: KnowledgeBase, t: Topic, issues: IssueRecord[], report: BuildReport, buildId: string,
    call: (name: 'plan' | 'write', target: string, input: string) => Promise<Record<string, unknown>>, order: number): Promise<Record<string, unknown>> {
    const app = this.app
    // The passages, source by source, within the topic's budget of characters.
    const list: { document: string; dataset: string; title: string; key: string; heading: string; text: string }[] = []
    let chars = 0
    for (const s of t.sources) for (const p of s.passages) {
      if (chars + p.text.length > BUILD_LIMITS.topicChars) break
      list.push({ document: s.id, dataset: s.dataset, title: s.title, key: p.key, heading: p.heading, text: p.text })
      chars += p.text.length
    }
    const mine = issues.filter((i) => i.topic === t.path)
    const resolutions = mine.filter((i) => i.kind === 'conflict' && i.status === 'resolved' && i.resolution?.value).map((i) => ({ fact: i.data.fact ?? '', value: i.resolution!.value!, ...(i.resolution?.note ? { note: i.resolution.note } : {}) }))
    const dismissed = mine.filter((i) => i.status === 'dismissed').map((i) => i.data.fact ?? i.data.question ?? '').filter(Boolean)
    const current = t.existing ? { title: str(t.existing.title), summary: str(t.existing.summary), body: Array.isArray(t.existing.body) ? blocksToMarkdown(t.existing.body).slice(0, 4000) : '' } : null
    const data = { purpose: base.purpose, topic: { path: t.path, title: t.title, tag: t.tag }, current, passages: list.map(({ dataset: _d, ...p }) => p), resolutions, dismissed }
    const out = await call('write', t.path, `Write the entry of this topic from its passages.\n${wrapData('knowledge:topic', JSON.stringify(data))}`)
    // Citations: passages of the topic's sources only; a joined block's key becomes its passage's (passages.keyFor).
    const byDoc = new Map(t.sources.map((s) => [s.id, s]))
    const seen = new Set<string>()
    const citations: Record<string, unknown>[] = []
    for (const c of Array.isArray(out.citations) ? out.citations.filter(isObj) : []) {
      const s = byDoc.get(baseOf(str(c.document)))
      if (!s) continue
      const key = str(c.passage) ? passages(app).keyFor(ctx.project, s.doc, s.passages, str(c.passage)) : null
      const k = `${s.key}\u0000${key ?? ''}`
      if (seen.has(k) || citations.length >= KNOWLEDGE_LIMITS.citations) continue
      seen.add(k)
      citations.push({ _key: `c${citations.length}`, _type: 'knowledgeCitation', document: s.id, ...(s.dataset !== base.dataset ? { dataset: s.dataset } : {}), revision: s.rev, ...(key ? { passage: key } : {}) })
    }
    // Conflicts and gaps become issues (once: a dismissed or resolved one with the same values is not raised again).
    const raised = new Set<string>()
    for (const c of Array.isArray(out.conflicts) ? out.conflicts.filter(isObj) : []) {
      const fact = str(c.fact).trim().slice(0, 200)
      const values: IssueValue[] = (Array.isArray(c.values) ? c.values.filter(isObj) : []).map((v) => {
        const s = byDoc.get(baseOf(str(v.document)))
        return s ? { value: str(v.value).trim().slice(0, 200), dataset: s.dataset, document: s.id, revision: s.rev, ...(str(v.passage) ? { passage: passages(app).keyFor(ctx.project, s.doc, s.passages, str(v.passage)) ?? str(v.passage) } : {}) } : null
      }).filter((v): v is NonNullable<typeof v> => !!v && !!v.value)
      if (!fact || new Set(values.map((v) => v.value)).size < 2) continue
      const signature = conflictSignature(t.path, fact)
      raised.add(signature)
      this.#raise(ctx, base, buildId, report, issues, { kind: 'conflict', topic: t.path, entryId: t.entryId, signature, title: `Sources disagree: ${fact}`, data: { fact, values, sources: t.sources.map((s) => ({ dataset: s.dataset, document: s.id, revision: s.rev })) } }, false)
    }
    for (const g of Array.isArray(out.gaps) ? out.gaps : []) {
      const q = str(g).trim().slice(0, 300)
      if (q) this.#raise(ctx, base, buildId, report, issues, { kind: 'gap', topic: t.path, entryId: t.entryId, signature: gapSignature(t.path, q), title: `Not in the sources: ${q}`, data: { question: q } }, false)
    }
    // Open conflicts of the topic the sources no longer have, and resolutions the sources made unnecessary, go out of date.
    const text = list.map((p) => p.text).join('\n')
    for (const i of mine) {
      if (i.kind !== 'conflict') continue
      if (i.status === 'open' && !raised.has(i.signature) && i.buildId !== buildId) this.#outdate(ctx, report, i, 'The sources no longer disagree')
      else if (i.status === 'resolved' && resolutionOutdated(i, text)) this.#outdate(ctx, report, i, 'The sources no longer state the other values')
    }
    const prior = t.existing ?? {}
    const critical = (Array.isArray(out.critical) ? out.critical : []).map((x) => str(x).trim()).filter(Boolean).slice(0, 50).map((x) => x.slice(0, 300))
    const body = str(out.body).slice(0, BUILD_LIMITS.bodyChars)
    return {
      ...Object.fromEntries(Object.entries(prior).filter(([k]) => !k.startsWith('_'))),
      title: str(out.title).trim().slice(0, 200) || t.title, slug: { _type: 'slug', current: t.path.split('/').pop() }, tag: t.tag,
      summary: str(out.summary).replace(/\s+/g, ' ').trim().slice(0, KNOWLEDGE_LIMITS.summary), body: body ? markdownToBlocks(body) : [], critical, citations,
      builtFrom: t.sources.slice(0, KNOWLEDGE_LIMITS.citations).map((s, i) => ({ _key: `b${i}`, _type: 'knowledgeSource', document: s.id, ...(s.dataset !== base.dataset ? { dataset: s.dataset } : {}), revision: s.rev })),
      builtAt: nowIso(), ...(t.existing ? {} : { order }), ...(t.parentId && !t.existing ? { parent: { _type: 'reference', _ref: t.parentId } } : {}),
    }
  }


  /** Raise an issue unless one with its signature is open, dismissed, or resolved with one of its values. */
  #raise(ctx: Ctx, base: KnowledgeBase, buildId: string | null, report: BuildReport, issues: IssueRecord[], i: Pick<IssueRecord, 'kind' | 'topic' | 'entryId' | 'signature' | 'title' | 'data'>, dry: boolean) {
    const same = issues.filter((x) => x.signature === i.signature)
    const values = new Set((i.data.values ?? []).map((v) => v.value))
    if (same.some((x) => x.status === 'open' || x.status === 'dismissed' || (x.status === 'resolved' && (i.kind === 'gap' || (x.resolution?.value !== undefined && values.has(x.resolution.value)))))) return
    if (report.issues.some((x) => x.topic === i.topic && x.title === i.title)) return
    if (dry) { report.issues.push({ id: '', kind: i.kind, topic: i.topic, title: i.title }); return }
    const rec = this.store.addIssue({ projectId: ctx.project.id, base: base.id, dataset: base.dataset, buildId, ...i })
    issues.push(rec)
    report.issues.push({ id: `kissue:${rec.id}`, kind: rec.kind, topic: rec.topic, title: rec.title })
  }

  #outdate(ctx: Ctx, report: BuildReport, i: IssueRecord, reason: string) {
    this.store.markOutdated(i.id, reason)
    i.status = 'outdated'
    report.outdated.push({ id: `kissue:${i.id}`, topic: i.topic, title: i.title })
    // The instruction a resolution saved is switched off (kept, with its versions; a person may switch it on again).
    if (i.resolution?.instructionId) {
      try { disableInstruction(this.app, ctx, i.resolution.instructionId) } catch (e) { console.error('[separe] knowledge build: switching off an instruction failed', e) }
    }
  }

  /** Write one entry as a version of the base's open build release (created on the first write). */
  #putVersion(ctx: Ctx, base: KnowledgeBase, build: BuildRecord, report: BuildReport, t: Topic, doc: Record<string, unknown>) {
    const svc = releases(this.app)
    if (!report.release) {
      const open = this.#openRelease(ctx, base)
      if (open) report.release = { id: open, title: svc.store.release(ctx.ds.id, open)?.title ?? open, reused: true }
      else {
        const r = svc.create(ctx, { title: `Knowledge build: ${base.name}`.slice(0, 200), releaseType: 'undecided',
          description: `Entries written by a knowledge build of "${base.name}" (${build.id}). Review them, then publish the release. Conflicts and gaps between the sources wait in the Inbox › All tasks.` })
        report.release = { id: String(r.id), title: String(r.title), reused: false }
      }
      this.store.setRelease(build.id, report.release.id)
    }
    svc.putVersions(ctx, report.release.id, [{ documentId: t.entryId, type: ENTRY_TYPE, document: { ...doc, _type: ENTRY_TYPE } }])
  }
}

/** Switch off an instruction a resolution saved (dataset level), as the build's starter (it keeps its versions). */
function disableInstruction(app: App, ctx: Ctx, id: string) {
  const row = instructionStore(app).get(id)
  if (!row || !row.enabled || row.level !== 'dataset' || row.projectId !== ctx.project.id || !row.dataset) return
  saveInstruction(app, { actor: ctx.access, principal: ctx.access.principal }, { level: 'dataset', projectId: ctx.project.id, dataset: row.dataset }, { enabled: false }, id, {})
}

/** The options of a build request (route and tool): { full?, budgetUsd?, wait? } (dryRun is read by the caller). */
export function readBuildOptions(b: Record<string, unknown>): { full: boolean; budgetUsd?: number; wait: boolean } {
  const extra = Object.keys(b).filter((k) => !['full', 'budgetUsd', 'wait', 'dryRun'].includes(k))
  if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field ${extra[0]} (full, budgetUsd, wait, dryRun)`, { hint: 'Send { "dryRun": true } to see what a build would do, then { } to start it' })
  for (const k of ['full', 'wait'] as const) if (b[k] !== undefined && typeof b[k] !== 'boolean') throw new SepareError(400, 'bad_request', `${k} must be true or false`)
  if (b.budgetUsd !== undefined && b.budgetUsd !== null && typeof b.budgetUsd !== 'number') throw new SepareError(400, 'bad_request', 'budgetUsd must be a number (USD)', { hint: 'For example { "budgetUsd": 0.5 }' })
  return { full: b.full === true, ...(typeof b.budgetUsd === 'number' ? { budgetUsd: b.budgetUsd } : {}), wait: b.wait === true }
}

/** How long a request that asked to wait for its build waits (then it answers the build as it is: still running). */
export const BUILD_WAIT_MS = 120_000

/** Wait for a build to end (at most BUILD_WAIT_MS), then read it. */
export async function waitForBuild(app: App, projectId: string, base: string, id: string): Promise<BuildRecord> {
  let timer: NodeJS.Timeout | undefined
  await Promise.race([knowledgeBuilder(app).wait(id), new Promise<void>((r) => { timer = setTimeout(r, BUILD_WAIT_MS); timer.unref?.() })])
  clearTimeout(timer)
  return knowledgeBuilder(app).get(projectId, base, id)
}

const builders = new WeakMap<App, KnowledgeBuilder>()
export function knowledgeBuilder(app: App): KnowledgeBuilder {
  let b = builders.get(app)
  if (!b) builders.set(app, (b = new KnowledgeBuilder(app)))
  return b
}

