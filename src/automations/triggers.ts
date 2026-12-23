// TES-281: trigger dispatch. Content, form, submission and asset events come from a hook on the content store's commit: it
// runs inside the commit transaction, like the webhook outbox, so a
// committed write always has its runs and a rolled-back one never does. Release events come from the release service
// (inside its publish transaction), schema events from the schema service; schedule and date.relative fire from the
// worker tick under the scheduler lease.
//
// 0.10 (WS-F): the same events also resume `waitFor` steps. Each handler computes the events of a trigger shape
// (#…Events), which start runs for enabled automations and match the project's waits (automation_waits). TES-292: the
// enabled automations and the waits come from the read cache, so a commit in a project without either makes no query.
import type { App } from '../server/context.ts'
import { moduleEnabled } from '../modules.ts' // 0.17 (WS-C)
import type { Ctx } from '../content/service.ts'
import type { Dataset, PreparedWrite, Project } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import { isTemplate } from '../content/templates.ts' // TES-482 (N1)
import type { DeltaContext } from '../query/delta.ts'
import type { ContentChangedTrigger, ContentMatchesTrigger, DateRelativeTrigger, FormSubmittedTrigger, SubmissionAssignedTrigger, SubmissionStatusTrigger, ScheduleTrigger, Trigger, AutomationDefinition } from './definition/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { getPath, parsePath } from '../content/paths.ts'
import { isObj } from '../lib/json.ts'
import { releases, type Release } from '../releases/service.ts'
import { evaluateCondition, tryExplain, type Scope } from './expr.ts'
import type { Condition } from './definition/types.ts'
import { addDuration, dateValue, parseDuration, nextScheduleFire, checkZone } from './time.ts'
import type { AutomationEngine } from './engine.ts'
import type { AutomationRow, AutomationStore, WaitRow } from './store.ts'
import { baseOf, isDraftId } from '../lib/names.ts'
import { isPrivateLibraryFile } from '../content/visibility.ts' // TES-982

const EVENT_TRIGGERS = ['content.changed', 'content.matches', 'date.relative', 'form.submitted', 'submission.status', 'submission.assigned', 'asset.uploaded']
/** Event types of waitFor steps that come from content commits. */
const COMMIT_WAITS = ['content.changed', 'content.matches', 'form.submitted', 'submission.status']
/** TES-865: triggers and waitFor events that read form submissions (content:private-fields). */
export const SUBMISSION_EVENTS = new Set(['form.submitted', 'submission.status', 'submission.assigned'])

interface Change { id: string; type: string; beforePub: Doc | null; afterPub: Doc | null; beforeDraft: Doc | null; afterDraft: Doc | null; kind: string | undefined }
interface Origin { automation: string | null; depth: number; actor: { id: string; agent: string | null; automation?: string } }
/** One event of a trigger shape: the $trigger scope it would start a run with. */
interface TriggerEvent { scope: Record<string, unknown>; summary: string; documentId?: string | null; delta?: DeltaContext }

/** The documents an event carries (the changed document, its before/after versions, a submission, an asset). */
const SCOPE_DOCS = ['document', 'before', 'after', 'submission', 'asset'] as const
const scopeDocs = (scope: Record<string, unknown> | null | undefined): Doc[] => (scope ? SCOPE_DOCS.map((k) => scope[k]).filter((d): d is Doc => isObj(d) && typeof d._type === 'string') : [])

/** The trigger scope as an expression scope (filters see it as $trigger and as @). */
const triggerScope = (trigger: unknown, def: AutomationDefinition): Scope => ({ trigger, steps: {}, vars: {}, automation: { id: def.id, title: def.title, version: 0 }, run: { id: '', attempt: 1, dryRun: false, depth: 0 } })

export class TriggerDispatcher {
  app: App
  store: AutomationStore
  engine: AutomationEngine
  /**
   * TES-912 (set by the service): the run-as check of one automation, for a submission its credential cannot read.
   * Returns the row after the check (its credential topped up), or null when the automation is off or was paused.
   */
  runAsRecheck?: (project: Project, row: AutomationRow) => AutomationRow | null

  constructor(app: App, store: AutomationStore, engine: AutomationEngine) {
    this.app = app
    this.store = store
    this.engine = engine
  }

  install() {
    const app = this.app
    const store = app.store
    // State before the write of every touched id and its draft/published sibling; the triggers run inside the commit
    // transaction (src/store/hooks.ts).
    store.hooks.beforeCommit.add('automations', (ds, w) => {
      const m = store.load(ds)
      const before = new Map<string, Doc | null>()
      for (const id of [...w.upserts.map((d) => d._id), ...w.deletes]) for (const x of [baseOf(id), `drafts.${baseOf(id)}`]) if (!before.has(x)) before.set(x, m.get(x) ?? null)
      return () => this.onCommit(ds, w, before)
    })
    releases(app).eventListeners.push((ctx, op, release, txId, versions) => { if (op === 'release.published') this.onRelease(ctx, release, txId, versions) })
    app.schemas.hooks.changed.add('automations', (pid) => { try { this.onSchema(pid) } catch (e) { console.error('[separe] automation schema trigger', e) } })
  }

  /** Enabled automations of a project for these trigger types, with their active definitions and dataset. */
  #automations(project: Project, types: string[], ds?: Dataset): { row: AutomationRow; def: AutomationDefinition }[] {
    const out: { row: AutomationRow; def: AutomationDefinition }[] = []
    if (!moduleEnabled(this.app, 'automations', project.id)) return out // 0.17: the module is off
    for (const row of this.store.enabledByTrigger(project.id, types)) {
      if (row.activeVersion === null) continue
      const def = this.engine.definition(project.id, row.id, row.activeVersion, row.createdAt)
      if (!def) continue
      if (ds && (def.trigger.dataset ?? project.settings.defaultDataset) !== ds.name) continue
      out.push({ row, def })
    }
    return out
  }

  /** May the automation's run-as credential read every document of this event? (A missing credential: the run fails visibly.) */
  #mayRead(project: Project, ds: Dataset | null, row: Pick<AutomationRow, 'id' | 'runAs'>, scope: Record<string, unknown> | null | undefined): boolean {
    const docs = scopeDocs(scope)
    if (!docs.length || !row.runAs) return true
    let ctx: Ctx
    try { ctx = this.engine.runCtx({ id: '', projectId: project.id, automationId: row.id, dataset: ds?.name ?? project.settings.defaultDataset, depth: 0 }, row.runAs) } catch { return true }
    return docs.every((d) => this.app.content.canRead(ctx, d))
  }

  #filter(def: AutomationDefinition, scope: Record<string, unknown>, project: Project, ds: Dataset | null, delta?: DeltaContext): boolean {
    if (!def.trigger.filter) return true
    // The public view: a filter decides whether a run starts, so it must not probe private documents (`@` is the event itself).
    const view = ds ? this.app.content.publicView(ds, project.id) : { all: () => [], byType: () => [], byId: () => undefined }
    return evaluateCondition(def.trigger.filter, triggerScope(scope, def), { view, identity: null, delta, defaultLocale: project.settings.i18n.defaultLanguage, now: new Date(this.engine.now()).toISOString() }, scope)
  }

  #input(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset | null, scope: Record<string, unknown>, o: { summary: string; documentId?: string | null; depth?: number; dedupeKey?: string; startedBy?: string | null }) {
    return { project, automation: a.row, def: a.def, version: a.row.activeVersion!, dataset: ds?.name ?? (a.def.trigger.dataset ?? project.settings.defaultDataset), triggerType: a.def.trigger.type, summary: o.summary, documentId: o.documentId ?? null, scope, depth: o.depth ?? 0, dedupeKey: o.dedupeKey ?? null, startedBy: o.startedBy ?? null }
  }

  /** Enqueue unless the filter is false; a failing filter becomes a failed run (visible, not silent). */
  #fire(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset | null, scope: Record<string, unknown>, o: { summary: string; documentId?: string | null; depth?: number; dedupeKey?: string; delta?: DeltaContext; startedBy?: string | null }) {
    // A run only sees documents its run-as credential may read: events on other types (private types such as form
    // submissions, types outside a type scope) start no run, as webhooks skip private documents.
    if (!this.#mayRead(project, ds, a.row, scope)) {
      // TES-912: a form trigger exists to read submissions, so a credential that cannot is a problem, never a skip: the
      // run-as check runs now (it tops the credential up, or pauses the automation with the reason), and the event is
      // evaluated again. A credential that still cannot read it fails the run visibly.
      if (!SUBMISSION_EVENTS.has(a.def.trigger.type)) return
      const row = this.runAsRecheck?.(project, a.row)
      if (!row) return
      a = { row, def: a.def }
      if (!this.#mayRead(project, ds, a.row, scope)) {
        this.engine.recordFailure(this.#input(a, project, ds, scope, o), { code: 'form_submissions_forbidden', message: 'The run-as credential of this automation cannot read the submission that triggered it',
          hint: 'Give the run-as token content:private-fields and the form\'s type in its type scope, or enable the automation without runAs.credential to have Separe create the credential' })
        return
      }
    }
    const input = this.#input(a, project, ds, scope, o)
    let pass: boolean
    try { pass = this.#filter(a.def, scope, project, ds, o.delta) } catch (e) {
      this.engine.recordFailure(input, { code: 'trigger_filter_error', message: `The trigger filter failed: ${(e as Error).message}`, hint: 'Fix trigger.filter (GROQ over $trigger, or @ for the trigger scope)' })
      return
    }
    if (pass) this.engine.enqueue(input)
  }

  // ---------------------------------------------------------------- commits
  onCommit(ds: Dataset, w: PreparedWrite, before: Map<string, Doc | null>) {
    const autos0 = this.store.enabledByTrigger(ds.projectId, EVENT_TRIGGERS)
    const waits = this.store.waitsOf(ds.projectId).filter((x) => x.dataset === ds.name && COMMIT_WAITS.includes(x.eventType))
    if (!autos0.length && !waits.length) return
    const project = this.app.admin.project(ds.projectId)
    if (!project || project.archivedAt || this.app.admin.suspendedOrganization(project.id)) return // WS-O3 (O3-11): suspended organizations too
    const autos = autos0.length ? this.#automations(project, EVENT_TRIGGERS, ds) : []
    if (!autos.length && !waits.length) return
    const m = this.app.store.load(ds)
    const origin: Origin = {
      automation: w.agent?.automation ?? null, depth: w.agent?.automation ? Number(w.agent.depth ?? 1) : 0,
      actor: { id: w.author, agent: w.agent ? w.agent.label ?? w.agent.tokenId ?? w.agent.kind : null, ...(w.agent?.automation ? { automation: w.agent.automation } : {}) },
    }
    const changes = new Map<string, Change>()
    for (const id of [...w.upserts.map((d) => d._id), ...w.deletes]) {
      const base = baseOf(id)
      if (changes.has(base)) continue
      const c: Change = { id: base, type: '', beforePub: before.get(base) ?? null, afterPub: m.get(base) ?? null, beforeDraft: before.get(`drafts.${base}`) ?? null, afterDraft: m.get(`drafts.${base}`) ?? null, kind: w.kinds.get(base) ?? w.kinds.get(`drafts.${base}`) }
      c.type = (c.afterPub ?? c.afterDraft ?? c.beforePub ?? c.beforeDraft)?._type ?? ''
      // TES-482 (N1): templates are not content: writing one starts no automation.
      if ([c.afterPub, c.afterDraft, c.beforePub, c.beforeDraft].some((d) => isTemplate(d))) continue
      changes.set(base, c)
    }
    const touchedPub = new Set([...w.upserts.map((d) => d._id), ...w.deletes].filter((id) => !isDraftId(id)))
    const formsOn = moduleEnabled(this.app, 'forms', project.id) // 0.54: form and submission triggers need the forms module
    for (const a of autos) {
      try {
        switch (a.def.trigger.type) {
          case 'content.changed': this.#contentChanged(a, project, ds, w, changes, touchedPub, origin); break
          case 'content.matches': this.#contentMatches(a, project, ds, changes, touchedPub, origin); break
          case 'date.relative': this.#dateRelative(a, project, ds, changes, touchedPub); break
          case 'form.submitted': if (formsOn) this.#formSubmitted(a, project, ds, w, before, origin); break // 0.54: not while the forms module is off
          case 'submission.status': if (formsOn) this.#submissionStatus(a, project, ds, w, before, origin); break
          case 'submission.assigned': if (formsOn) this.#submissionAssigned(a, project, ds, w, before, origin); break // TES-486
          case 'asset.uploaded': this.#assetUploaded(a, project, ds, w, before, origin); break
        }
      } catch (e) {
        // Expression errors are per automation (a failed run); storage errors fail the write like the webhook outbox.
        if ((e as { code?: string }).code === 'expression_error' || (e as Error).constructor?.name === 'QueryError') {
          this.engine.recordFailure({ project, automation: a.row, def: a.def, version: a.row.activeVersion!, dataset: ds.name, triggerType: a.def.trigger.type, summary: 'trigger evaluation', scope: null }, { code: 'trigger_error', message: (e as Error).message })
        } else throw e
      }
    }
    if (waits.length) {
      this.matchWaits(project, ds, waits, (spec, wait) => {
        switch (spec.type) {
          case 'content.changed': return (origin.automation === wait.automationId && spec.ignoreOwnWrites !== false) ? [] : this.#contentChangedEvents(spec as unknown as ContentChangedTrigger, ds, w, changes, touchedPub, origin)
          case 'content.matches': return this.#contentEdgeEvents(spec as unknown as ContentMatchesTrigger, project, ds, changes, touchedPub, origin)
          case 'form.submitted': return formsOn ? this.#formEvents(spec as unknown as FormSubmittedTrigger, ds, w, before) : []
          case 'submission.status': return !formsOn || origin.automation === wait.automationId ? [] : this.#submissionEvents(spec as unknown as SubmissionStatusTrigger, ds, w, before, origin)
          default: return []
        }
      })
    }
  }

  /**
   * Match events against waiting waitFor steps: `eventsFor` lists the events of a wait's event spec; the first event
   * whose filter is true is stored with the wait and wakes the run (it continues in any process). Filter errors do not
   * match (and are logged): a broken filter must not fail the write that caused the event.
   */
  matchWaits(project: Project, ds: Dataset | null, waits: Omit<WaitRow, 'scope'>[], eventsFor: (spec: Record<string, unknown>, wait: Omit<WaitRow, 'scope'>) => TriggerEvent[]): number {
    const now = this.engine.now()
    let woke = false
    let matched = 0
    for (const wait of waits) {
      if (wait.event !== null || Date.parse(wait.until) <= now) continue
      const spec = (wait.spec?.event ?? {}) as Record<string, unknown>
      let events: TriggerEvent[]
      try { events = eventsFor(spec, wait) } catch (e) { console.warn(`[separe] automation wait ${wait.id}: ${(e as Error).message}`); continue }
      if (!events.length) continue
      const row = this.store.wait(wait.id) // the scope, and whether an event already matched
      if (!row || row.event !== null) continue
      const view = ds ? this.app.content.publicView(ds, project.id) : { all: () => [], byType: () => [], byId: () => undefined }
      let owner: AutomationRow | null | undefined = this.store.automation(project.id, wait.automationId)
      for (const ev of events) {
        if (owner && !this.#mayRead(project, ds, owner, ev.scope)) {
          // TES-912: a wait for a submission its credential cannot read runs the run-as check (top-up or pause, which
          // cancels the waiting run with the reason) and evaluates the event again.
          if (!SUBMISSION_EVENTS.has(String(spec.type))) continue
          owner = this.runAsRecheck?.(project, owner) ?? null
          if (!owner) break
          if (!this.#mayRead(project, ds, owner, ev.scope)) { console.warn(`[separe] automation wait ${wait.id} (run ${wait.runId}): its run-as credential cannot read ${ev.summary}`); continue }
        }
        let pass = true
        if (wait.spec.filter) {
          const sc = (row.scope ?? {}) as Record<string, unknown>
          const scope: Scope = { trigger: sc.trigger ?? null, steps: (sc.steps ?? {}) as Record<string, unknown>, vars: (sc.vars ?? {}) as Record<string, unknown>, ...(sc.item !== undefined ? { item: sc.item } : {}), ...(sc.index !== undefined ? { index: sc.index as number } : {}),
            automation: { id: wait.automationId, version: 0 }, run: { id: wait.runId, attempt: 1, dryRun: false, depth: 0 }, event: ev.scope }
          const ectx = { view, identity: null, delta: ev.delta, defaultLocale: project.settings.i18n.defaultLanguage, now: new Date(now).toISOString() }
          let failure: string | null = null
          try { pass = evaluateCondition(wait.spec.filter, scope, ectx, ev.scope) } catch (e) {
            console.warn(`[separe] automation wait ${wait.id} (run ${wait.runId}): filter failed: ${(e as Error).message}`)
            pass = false
            failure = (e as Error).message
          }
          // TES-774: the why of a wait that goes on: count the events of its type whose filter was false, keep the last
          // with the filter's checks (shown on the waiting run, and on the step when it times out).
          if (!pass) {
            const explain = failure ? { error: failure } : tryExplain(wait.spec.filter, scope, ectx, ev.scope)
            this.store.missWait(wait.id, { count: (row.misses?.count ?? 0) + 1, last: { at: new Date(now).toISOString(), summary: ev.summary ?? null, ...(explain ? { explain } : {}) } })
            row.misses = { count: (row.misses?.count ?? 0) + 1, last: null }
          }
        }
        if (!pass) continue
        if (this.store.matchWait(wait.id, ev.scope)) { matched++; if (this.store.wake(wait.runId, new Date(now).toISOString())) woke = true }
        break
      }
    }
    if (woke) this.engine.kick()
    return matched
  }

  #contentChanged(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset, w: PreparedWrite, changes: Map<string, Change>, touchedPub: Set<string>, origin: Origin) {
    const t = a.def.trigger as ContentChangedTrigger
    if (origin.automation === a.row.id && t.ignoreOwnWrites !== false) return
    for (const e of this.#contentChangedEvents(t, ds, w, changes, touchedPub, origin)) this.#fire(a, project, ds, e.scope, { summary: e.summary, documentId: e.documentId, depth: origin.depth, delta: e.delta })
  }

  #contentChangedEvents(t: ContentChangedTrigger, ds: Dataset, w: PreparedWrite, changes: Map<string, Change>, touchedPub: Set<string>, origin: Origin): TriggerEvent[] {
    const out: TriggerEvent[] = []
    const events = t.events?.length ? t.events : ['published']
    const drafts = t.perspective === 'drafts'
    for (const c of changes.values()) {
      if (!c.type || ASSET_TYPES.has(c.type)) continue
      if (t.types?.length && !t.types.includes(c.type)) continue
      // One run per document change; its event is the first of the change's names the trigger listens to.
      const names: string[] = []
      let before: Doc | null, after: Doc | null, operation: 'create' | 'update' | 'delete'
      if (drafts) {
        before = c.beforeDraft ?? c.beforePub
        after = c.afterDraft ?? c.afterPub
        operation = !before ? 'create' : !after ? 'delete' : 'update'
        const lifecycle = c.kind === 'publish' || c.kind === 'unpublish' // the content did not change
        if (!before && after) names.push('created')
        else if (before && after && !lifecycle && before._rev !== after._rev) names.push('updated')
        else if (before && !after) names.push('deleted')
        if (touchedPub.has(c.id)) { if (c.afterPub) names.push('published'); else if (c.beforePub && c.afterDraft) names.push('unpublished') }
      } else {
        if (!touchedPub.has(c.id)) continue
        before = c.beforePub
        after = c.afterPub
        if (c.afterPub) { names.push('published', c.beforePub ? 'updated' : 'created'); operation = c.beforePub ? 'update' : 'create' }
        else if (c.beforePub) { names.push(c.afterDraft ? 'unpublished' : 'deleted'); operation = 'delete' }
        else continue
      }
      const event = names.find((n) => (events as string[]).includes(n))
      if (!event || !(after ?? before)) continue
      const doc = (after ?? before)!
      const scope = { type: 'content.changed', event, operation, documentId: c.id, documentType: c.type, document: doc, before, after, transactionId: w.transactionId, dataset: ds.name, actor: origin.actor, at: new Date(this.engine.now()).toISOString() }
      out.push({ scope, summary: `${event} ${c.type} ${c.id}`, documentId: c.id, delta: { before, after, operation } })
    }
    return out
  }

  /** content.matches for waits: a document that starts (or, with onExit, stops) matching in this commit. */
  #contentEdgeEvents(t: ContentMatchesTrigger, project: Project, ds: Dataset, changes: Map<string, Change>, touchedPub: Set<string>, origin: Origin): TriggerEvent[] {
    if (!t.condition) return []
    const out: TriggerEvent[] = []
    const holds = (doc: Doc | null) => !!doc && evaluateCondition(t.condition, { trigger: null, steps: {}, vars: {}, automation: { id: '', version: 0 }, run: { id: '', attempt: 1, dryRun: false, depth: 0 } },
      { view: this.app.content.publicView(ds, project.id), identity: null, defaultLocale: project.settings.i18n.defaultLanguage, now: new Date(this.engine.now()).toISOString() }, doc)
    for (const c of changes.values()) {
      if (!touchedPub.has(c.id) || !c.type || ASSET_TYPES.has(c.type)) continue
      if (t.types?.length && !t.types.includes(c.type)) continue
      const was = holds(c.beforePub), now = holds(c.afterPub)
      if (was === now || (!now && !t.onExit)) continue
      const event = now ? 'enter' : 'exit'
      out.push({ scope: { type: 'content.matches', event, documentId: c.id, documentType: c.type, document: (c.afterPub ?? c.beforePub)!, dataset: ds.name, actor: origin.actor, at: new Date(this.engine.now()).toISOString() }, summary: `${event} ${c.type} ${c.id}`, documentId: c.id })
    }
    return out
  }

  #contentMatches(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset, changes: Map<string, Change>, touchedPub: Set<string>, origin: Origin) {
    const t = a.def.trigger as ContentMatchesTrigger
    for (const c of changes.values()) {
      if (!touchedPub.has(c.id) || !c.type || ASSET_TYPES.has(c.type)) continue
      if (t.types?.length && !t.types.includes(c.type)) continue
      const now = c.afterPub ? this.#condition(t.condition, a.def, project, ds, c.afterPub) : false
      const st = this.store.matchState(project.id, a.row.id, ds.id, c.id)
      const was = st?.matched ?? false
      if (now === was) continue
      if (now) this.store.putMatchState(project.id, a.row.id, ds.id, c.id, { matched: true, fireAt: null, firedAt: null })
      else this.store.deleteMatchState(project.id, a.row.id, ds.id, c.id)
      if (!now && t.cancelOnExit) for (const r of this.store.activeRuns(project.id, a.row.id, c.id)) this.store.finishRun(r.id, 'cancelled', { code: 'cancelled_on_exit', message: `${c.id} stopped matching the condition` })
      if (!now && !t.onExit) continue
      if (origin.automation === a.row.id) continue // its own writes move the state but never fire it (loop protection)
      const doc = (c.afterPub ?? c.beforePub)!
      const event = now ? 'enter' : 'exit'
      const scope = { type: 'content.matches', event, documentId: c.id, documentType: c.type, document: doc, dataset: ds.name, actor: origin.actor, at: new Date(this.engine.now()).toISOString() }
      this.#fire(a, project, ds, scope, { summary: `${event} ${c.type} ${c.id}`, documentId: c.id, depth: origin.depth })
    }
  }

  #condition(cond: Condition, def: AutomationDefinition, project: Project, ds: Dataset, doc: Doc): boolean {
    return evaluateCondition(cond, triggerScope(null, def), { view: this.app.content.publicView(ds, project.id), identity: null, defaultLocale: project.settings.i18n.defaultLanguage, now: new Date(this.engine.now()).toISOString() }, doc)
  }

  /** The fire time of a date.relative trigger for a document, or null (no date, condition false). */
  fireTime(t: DateRelativeTrigger, def: AutomationDefinition, project: Project, ds: Dataset, doc: Doc): string | null {
    if (t.condition && !this.#condition(t.condition, def, project, ds, doc)) return null
    const tz = checkZone(t.timezone)
    const at = dateValue(getPath(doc, parsePath(t.field)), tz)
    if (at === null) return null
    return new Date(addDuration(at, parseDuration(t.offset, 'trigger.offset'), tz)).toISOString()
  }

  #dateRelative(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset, changes: Map<string, Change>, touchedPub: Set<string>) {
    const t = a.def.trigger as DateRelativeTrigger
    for (const c of changes.values()) {
      if (!touchedPub.has(c.id) || !t.types.includes(c.type)) continue
      const fireAt = c.afterPub ? this.fireTime(t, a.def, project, ds, c.afterPub) : null
      const st = this.store.matchState(project.id, a.row.id, ds.id, c.id)
      if (!fireAt) { if (st) this.store.deleteMatchState(project.id, a.row.id, ds.id, c.id); continue }
      if (st?.fireAt === fireAt) continue // unchanged: keep whether it fired
      this.store.putMatchState(project.id, a.row.id, ds.id, c.id, { matched: true, fireAt, firedAt: null })
      this.engine.kick()
    }
  }

  #formSubmitted(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset, w: PreparedWrite, before: Map<string, Doc | null>, origin: Origin) {
    for (const e of this.#formEvents(a.def.trigger as FormSubmittedTrigger, ds, w, before)) this.#fire(a, project, ds, e.scope, { summary: e.summary, documentId: e.documentId, depth: origin.depth })
  }

  #formEvents(t: FormSubmittedTrigger, ds: Dataset, w: PreparedWrite, before: Map<string, Doc | null>): TriggerEvent[] {
    const out: TriggerEvent[] = []
    for (const d of w.upserts) {
      if (w.kinds.get(d._id) !== 'submit' || before.get(d._id)) continue
      if (t.form && t.form !== d._type) continue // 0.17: one website form = one form type
      const scope = { type: 'form.submitted', form: d._type, formType: d._type, documentId: d._id, submission: d, dataset: ds.name, at: new Date(this.engine.now()).toISOString() }
      out.push({ scope, summary: `submission ${d._type} ${d._id}`, documentId: d._id })
    }
    return out
  }

  #submissionStatus(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset, w: PreparedWrite, before: Map<string, Doc | null>, origin: Origin) {
    if (origin.automation === a.row.id) return
    for (const e of this.#submissionEvents(a.def.trigger as SubmissionStatusTrigger, ds, w, before, origin)) this.#fire(a, project, ds, e.scope, { summary: e.summary, documentId: e.documentId, depth: origin.depth })
  }

  #submissionEvents(t: SubmissionStatusTrigger, ds: Dataset, w: PreparedWrite, before: Map<string, Doc | null>, origin: Origin): TriggerEvent[] {
    const out: TriggerEvent[] = []
    for (const d of w.upserts) {
      const prev = before.get(d._id)
      if (isDraftId(d._id) || !prev || !isObj(d._submission)) continue
      const from = String((prev._submission as { status?: string } | undefined)?.status ?? 'new')
      const to = String((d._submission as { status?: string }).status ?? 'new')
      if (from === to) continue
      if (t.to?.length && !t.to.includes(to)) continue
      if (t.form && t.form !== d._type) continue
      const scope = { type: 'submission.status', form: d._type, formType: d._type, documentId: d._id, from, to, submission: d, dataset: ds.name, actor: origin.actor, at: new Date(this.engine.now()).toISOString() }
      out.push({ scope, summary: `${d._type} ${d._id}: ${from} → ${to}`, documentId: d._id })
    }
    return out
  }

  /** TES-486: a submission gets a (new) assignee. */
  #submissionAssigned(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset, w: PreparedWrite, before: Map<string, Doc | null>, origin: Origin) {
    if (origin.automation === a.row.id) return
    const t = a.def.trigger as SubmissionAssignedTrigger
    for (const d of w.upserts) {
      const prev = before.get(d._id)
      if (isDraftId(d._id) || !prev || !isObj(d._submission)) continue
      const from = ((prev._submission as { assignee?: string | null } | undefined)?.assignee) ?? null
      const to = (d._submission as { assignee?: string | null }).assignee ?? null
      if (!to || from === to) continue
      if (t.assignees?.length && !t.assignees.includes(to)) continue
      if (t.form && t.form !== d._type) continue
      const scope = { type: 'submission.assigned', form: d._type, formType: d._type, documentId: d._id, assignee: to, previous: from, submission: d, dataset: ds.name, actor: origin.actor, at: new Date(this.engine.now()).toISOString() }
      this.#fire(a, project, ds, scope, { summary: `${d._type} ${d._id} assigned to ${to}`, documentId: d._id, depth: origin.depth })
    }
  }

  #assetUploaded(a: { row: AutomationRow; def: AutomationDefinition }, project: Project, ds: Dataset, w: PreparedWrite, before: Map<string, Doc | null>, origin: Origin) {
    for (const d of w.upserts) {
      if (!ASSET_TYPES.has(d._type) || before.get(d._id) || d.private === true || isPrivateLibraryFile(d)) continue
      const scope = { type: 'asset.uploaded', assetId: d._id, asset: d, dataset: ds.name, actor: origin.actor, at: new Date(this.engine.now()).toISOString() }
      this.#fire(a, project, ds, scope, { summary: `uploaded ${d._id}`, documentId: d._id, depth: origin.depth })
    }
  }

  // ---------------------------------------------------------------- releases, schema
  onRelease(ctx: Ctx, release: Release, txId: string, versions: { documentId: string; type: string; action: string }[]) {
    const autos = this.#automations(ctx.project, ['release.published'], ctx.ds)
    const waits = this.store.waitsOf(ctx.project.id).filter((x) => x.eventType === 'release.published' && x.dataset === ctx.ds.name)
    if (!autos.length && !waits.length) return
    const depth = ctx.access.agent?.automation ? Number(ctx.access.agent.depth ?? 1) : 0
    const scope = { type: 'release.published', release: { id: release.id, title: release.title, description: release.description, releaseType: release.releaseType, publishedAt: release.publishedAt },
      documents: versions.map((v) => ({ _id: v.documentId, _type: v.type, action: v.action })), transactionId: txId, dataset: ctx.ds.name, actor: { id: ctx.access.author }, at: new Date(this.engine.now()).toISOString() }
    for (const a of autos) this.#fire(a, ctx.project, ctx.ds, structuredClone(scope), { summary: `release ${release.id} published`, depth })
    if (waits.length) this.matchWaits(ctx.project, ctx.ds, waits, () => [{ scope, summary: `release ${release.id} published` }])
  }

  onSchema(projectId: string) {
    const project = this.app.admin.project(projectId)
    if (!project || project.archivedAt || this.app.admin.suspendedOrganization(project.id)) return // WS-O3 (O3-11): suspended organizations too
    const autos = this.#automations(project, ['schema.changed'])
    if (!autos.length) return
    const latest = this.app.admin.schemaVersions(projectId)[0] as { version?: number; changes?: unknown } | undefined
    for (const a of autos) {
      const ds = this.app.admin.dataset(projectId, a.def.trigger.dataset ?? project.settings.defaultDataset) ?? null
      const scope = { type: 'schema.changed', version: latest?.version ?? this.app.schemas.get(projectId).version, changes: latest?.changes ?? [], at: new Date(this.engine.now()).toISOString() }
      this.#fire(a, project, ds, scope, { summary: `schema v${scope.version}`, dedupeKey: `schema:${scope.version}` })
    }
  }

  // ---------------------------------------------------------------- time triggers (worker tick, under the lease)
  //
  // TES-608: this runs while the module is off too (at the instance, an organization or a project). A schedule or a
  // date.relative timer that comes due then is skipped: the schedule moves on to its next time and the timer is marked
  // fired, both without a run. Skipping (instead of leaving the row due) keeps one switched-off project from filling
  // the batches and stopping every other project's time triggers, and nothing fires in a burst when it is on again.
  timeTick(now: number) {
    const iso = new Date(now).toISOString()
    for (const row of this.store.dueSchedules(iso)) {
      const project = this.app.admin.project(row.projectId)
      const def = row.activeVersion !== null ? this.engine.definition(row.projectId, row.id, row.activeVersion, row.createdAt) : null
      if (!project || !def || def.trigger.type !== 'schedule') { this.store.updateAutomation(row.projectId, row.id, { nextFireAt: null }); continue }
      const t = def.trigger as ScheduleTrigger
      const at = row.nextFireAt!
      let next: number | null = null
      try { next = nextScheduleFire(t, Math.max(now, Date.parse(at))) } catch { next = null }
      const nextFireAt = next === null ? null : new Date(next).toISOString()
      // Skipped: lastFireAt stays the last tick that ran, so $trigger.previousAt of the next run covers the gap.
      if (!moduleEnabled(this.app, 'automations', project.id)) { this.store.updateAutomation(row.projectId, row.id, { nextFireAt }); continue }
      // Advance first: a failure below must not fire the same time again on every tick.
      this.store.updateAutomation(row.projectId, row.id, { nextFireAt, lastFireAt: at })
      const ds = this.app.admin.dataset(row.projectId, t.dataset ?? project.settings.defaultDataset) ?? null
      // previousAt: the tick before this one (null the first time), so a digest can list what is new since then.
      const scope = { type: 'schedule', at, previousAt: row.lastFireAt, cron: t.cron ?? null, everyMinutes: t.everyMinutes ?? null, timezone: t.timezone ?? 'UTC' }
      this.#fire({ row, def }, project, ds, scope, { summary: `schedule ${at}`, dedupeKey: `schedule:${at}` })
    }
    for (const tm of this.store.dueTimers(iso)) {
      const on = moduleEnabled(this.app, 'automations', tm.projectId) // before markFired: off marks it fired without a run
      if (!this.store.markFired(tm.projectId, tm.automationId, tm.datasetId, tm.documentId, tm.fireAt) || !on) continue
      const project = this.app.admin.project(tm.projectId)
      const row = this.store.automation(tm.projectId, tm.automationId)
      const def = row?.activeVersion != null ? this.engine.definition(tm.projectId, row.id, row.activeVersion, row.createdAt) : null
      const ds = project && this.app.admin.datasets(project.id).find((d) => d.id === tm.datasetId)
      if (!project || !row || !def || !ds || def.trigger.type !== 'date.relative') continue
      const t = def.trigger as DateRelativeTrigger
      const doc = this.app.store.load(ds).get(tm.documentId)
      if (!doc) continue
      const scope = { type: 'date.relative', documentId: doc._id, documentType: doc._type, document: doc, field: t.field, date: getPath(doc, parsePath(t.field)) ?? null, offset: t.offset, at: tm.fireAt, dataset: ds.name }
      this.#fire({ row, def }, project, ds, scope, { summary: `${t.offset} from ${t.field} of ${doc._id}`, documentId: doc._id, dedupeKey: `date:${doc._id}:${tm.fireAt}` })
    }
  }

  /** Seed per-document state when an automation is enabled: current matches do not fire; past timers do not fire. */
  seed(project: Project, row: AutomationRow, def: AutomationDefinition) {
    this.store.clearMatchState(project.id, row.id)
    const t = def.trigger as Trigger
    if (t.type !== 'content.matches' && t.type !== 'date.relative') return
    const ds = this.app.admin.dataset(project.id, t.dataset ?? project.settings.defaultDataset)
    if (!ds) return
    const view = this.app.content.view(ds, 'published')
    const types = (t as { types?: string[] }).types
    const docs = (types?.length ? types.flatMap((x) => view.byType(x)) : view.all().filter((d) => !ASSET_TYPES.has(d._type))).filter((d) => !isTemplate(d)) // TES-482
    const now = this.engine.now()
    for (const doc of docs) {
      if (t.type === 'content.matches') {
        if (this.#condition(t.condition, def, project, ds, doc)) this.store.putMatchState(project.id, row.id, ds.id, doc._id, { matched: true, fireAt: null, firedAt: null })
      } else {
        const fireAt = this.fireTime(t, def, project, ds, doc)
        if (fireAt) this.store.putMatchState(project.id, row.id, ds.id, doc._id, { matched: true, fireAt, firedAt: Date.parse(fireAt) <= now ? fireAt : null })
      }
    }
  }
}
