// TES-281: AutomationService (the contract in ./definition/types.ts), created once per app by automations(app).
//  - ctx is `{ access, project? | projectId?, ds? }` (a content Ctx works): the caller's resolved project access.
//  - Permissions: automations:read (list, get, versions, runs), automations:write (save, enable, disable, delete,
//    dry runs, secrets), automations:run (run, retry, cancel).
//  - Runs execute as the run-as credential (definition.runAs, or an agent token created on first enable with the
//    enabler's permissions ∩ what the steps need; never more than the enabler has).
//  - Enabling an automation with external or destructive steps from an agent credential goes through the agent
//    approvals (review queue); the approved `set_automation_enabled` call then enables it.
//  - 0.10 approval tasks (tasks, getTask, decide): assignees need no automations:* permission. A person decides when
//    they are an assignee (role or user) or an owner/admin; an agent credential only when the step sets allowAgents and
//    it has automations:run (403 approval_needs_person otherwise). Deciding a closed task is 409 task_closed.
import { aiCall } from '../ai/runtime/scope.ts' // TES-551 (M3): the AI run that starts an automation
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, limitsTypes, personOf, reportedTypes, resolveAccess, scopeWithin, assertCan } from '../auth/permissions.ts'
import { privateTypes } from '../content/visibility.ts' // C15
import type { ApiToken, Dataset, Permission, Project } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import { SepareError, badRequest, notFound, documentNotFound } from '../lib/errors.ts'
import { stableStringify } from '../lib/json.ts'
import { assertWritable } from '../content/archive.ts'
import { agents } from '../agent/index.ts'
import { originOf } from '../agent/origin.ts'
import type {
  AutomationTask, TaskDecision,
  Automation, AutomationDefinition, AutomationService, DryRunInput, Run, RunInput, RunStatus, StepRun, StepTypeMeta, TriggerTypeMeta, ValidationIssue, ValidationResult,
} from './definition/types.ts'
import { stepTypes, triggerTypes, validateDefinition } from './meta.ts'
import { diffDefinitions } from './definition/diff.ts' // TES-774
import { AutomationStore, TERMINAL, type AutomationRow, type PausedState, type RunRow, type TaskRow, type RunSort } from './store.ts'
import { AutomationEngine, compile, framesFor, initialState, limits } from './engine.ts'
import { SUBMISSION_EVENTS, TriggerDispatcher } from './triggers.ts'
import { AutomationSecrets, secretNames, checkSecretHosts, secretHostAllowed } from './secrets.ts'
import { redactorFor, RESTRICTED_TEXT, type Redactor } from './redact.ts'
import { checkJsonSchema } from './jsonschema.ts'
import { nextScheduleFire, parseCron, checkZone, parseDuration } from './time.ts'
import { evaluateCondition, tryExplain, type ConditionExplanation } from './expr.ts'
import { stepTypesFor, withPluginHints } from './plugin-steps.ts' // WS-K (0.10): plugin steps per project
import { alertSummary, alertIssues, automationAlerts } from './alerts.ts' // WS-K (0.10): failure alerts
import { agentOfProject } from '../ai/agents.ts' // TES-551 (M2): the ai.agent step
import { moduleEnabled } from '../modules.ts'
import { tokenRolePermissions } from '../auth/permissions.ts'
import { seal, unseal } from '../lib/secrets.ts' // TES-589: the incoming hook's signing secret
import { sumEstimates, type AiEstimate } from '../ai/estimate.ts' // TES-589: dry-run cost estimates
import { verifySignature, newSigningSecret, checkGivenSecret, signatureHeader, type SignatureConfig, type SignedRequest } from './signature.ts' // TES-589
import type { ActivityAction } from '../activity/actions.ts'

interface AutomationCtx { access: Access; project?: Project; projectId?: string; ds?: Dataset }

const DESTRUCTIVE = new Set(['content.delete', 'content.unpublish'])
const RUNNABLE = new Set(['manual', 'mcp', 'schedule'])
/** How long run() and retry() wait for the run to finish before returning it as it is (it continues in the background). */
const INLINE_MS = () => limits.inlineMs
const sha256 = (s: string) => createHash('sha256').update(s).digest()
/** TES-589 review: how long a signed incoming request is remembered (replays of older requests than this are refused anyway when the scheme signs a timestamp). */
const HOOK_SEEN_DAYS = 90
const metaMap = () => new Map(stepTypes.map((t) => [t.type, t]))
const TASK_STATUSES: AutomationTask['status'][] = ['open', 'approved', 'rejected', 'expired', 'cancelled']
/** waitFor steps listening to this automation's incoming hook: the hook URL resumes them. */
const incomingWaits = (def: AutomationDefinition | null | undefined) => (def?.steps ?? []).some((s) => s?.type === 'waitFor' && !s.disabled && (s.with?.event as { type?: string } | undefined)?.type === 'incoming')
/** An agent credential (API token, MCP), not a person in a session. */
const isAgent = (a: Access) => a.principal.kind !== 'user' || !!a.principal.agent

/** TES-845: a retry's trigger summary names the run it retries and its first step; retryOf reads them back. */
const retrySummary = (runId: string, stepId: string) => `retry of ${runId} from ${stepId}`
function retryOf(summary: string | null | undefined): { runId: string; stepId: string } | null {
  const m = /^retry of (\S+) from (\S+)$/.exec(summary ?? '')
  return m ? { runId: m[1], stepId: m[2] } : null
}
const runNotFound = (runId: string) => new SepareError(404, 'not_found', `Run ${runId} not found`, { hint: 'list_automation_runs (GET …/automation-runs) lists the runs; old runs are removed after the run retention' })

export class AutomationServiceImpl implements AutomationService {
  app: App
  store: AutomationStore
  secrets: AutomationSecrets
  engine: AutomationEngine
  triggers: TriggerDispatcher

  constructor(app: App) {
    this.app = app
    this.store = new AutomationStore(app.admin.db)
    this.secrets = new AutomationSecrets(this.store)
    this.engine = new AutomationEngine(app, this.store, this.secrets)
    this.triggers = new TriggerDispatcher(app, this.store, this.engine)
    this.triggers.install()
    // TES-608: called while the module is off too (time triggers are skipped then); the run-as sweep only while it is on.
    this.engine.onTimeTick = (now) => { this.triggers.timeTick(now); if (moduleEnabled(app, 'automations')) this.#sweepRunAs(now) }
    this.engine.runAsGuard = (run) => this.#guardRun(run)
    this.triggers.runAsRecheck = (project, row) => this.#recheckRunAs(project, row) // TES-912
  }

  /** Start the worker (main.ts); returns stop. */
  start(): () => void { this.pauseAgentRunAs(); return this.engine.start() }

  /**
   * TES-551 (security review): an AI agent's credential is never an automation's run-as credential (it would act
   * outside any agent run: no floor, no kill switch). Automations saved before the check are paused with a notice.
   * Returns the paused ids.
   */
  pauseAgentRunAs(): string[] {
    const out: string[] = []
    for (const row of this.store.enabledWithRunAs()) {
      const tok = row.runAs ? this.app.admin.tokens(row.projectId).find((t) => t.id === row.runAs) : undefined
      if (!tok?.agentId) continue
      let project: Project
      try { project = this.app.project(row.projectId) } catch { continue }
      this.#pause(project, row, { code: 'run_as_agent_credential', message: 'Its run-as credential is an AI agent\'s credential', at: new Date(this.engine.now()).toISOString(), userId: null })
      out.push(row.id)
    }
    return out
  }

  // ---------------------------------------------------------------- helpers
  #ctx(ctx: unknown): { project: Project; access: Access } {
    const c = ctx as AutomationCtx
    if (!c?.access) throw new SepareError(500, 'internal_error', 'AutomationService needs { access }')
    const project = c.project ?? this.app.project(c.projectId ?? c.access.projectId)
    if (c.access.projectId !== project.id) throw notFound(`Project ${project.id}`)
    return { project, access: c.access }
  }
  #need(a: Access, perm: Permission) {
    assertCan(a, perm)
  }
  #row(project: Project, id: string): AutomationRow {
    const r = this.store.automation(project.id, String(id ?? ''))
    if (!r) throw new SepareError(404, 'not_found', `Automation ${id} not found`, { hint: 'list_automations (GET /v1/projects/:pid/automations) lists them' })
    return r
  }
  #def(row: AutomationRow, version: number): AutomationDefinition {
    const v = this.engine.definition(row.projectId, row.id, version, row.createdAt)
    if (!v) throw new SepareError(404, 'version_not_found', `Version ${version} of ${row.id} not found`, { hint: 'GET …/versions lists the versions' })
    return v
  }
  /** Who did it, for run summaries and messages people read: a name or token label, not an id. */
  #who(access: Access): string { return originOf(this.app, access.principal)?.label ?? access.author }
  #audit(access: Access | null, project: Project, action: ActivityAction, id: string, details: Record<string, unknown> = {}) {
    this.app.activity.record({ action, projectId: project.id, actor: access ?? undefined, target: { type: 'automation', id }, details })
  }

  #automation(project: Project, row: AutomationRow): Automation {
    const draft = this.#def(row, row.draftVersion)
    const active = row.activeVersion !== null ? this.engine.definition(project.id, row.id, row.activeVersion, row.createdAt) : null
    let approval: Automation['approval'] = null
    if (row.approval) {
      let state = row.approval.state
      if (state === 'pending') {
        const req = agents(this.app).credentials.approval(row.approval.approvalId)
        // The request decides: approved in the review queue → approved; rejected, expired, cancelled or failed → rejected.
        if (req?.status === 'approved') state = 'approved'
        else if (!req || ['rejected', 'expired', 'cancelled', 'failed'].includes(req.status)) state = 'rejected'
      }
      approval = { state, requestedBy: row.approval.requestedBy, at: row.approval.at }
    }
    const last = this.store.lastRun(project.id, row.id)
    const stats = this.store.stats(project.id, row.id, new Date(this.engine.now() - 864e5).toISOString())
    const out: Automation & { incoming?: { url: string }; runAs?: string | null; nextFireAt?: string | null; alert?: ReturnType<typeof alertSummary> } = {
      id: row.id, projectId: project.id, title: row.title, enabled: row.enabled, draft, draftVersion: row.draftVersion, activeVersion: row.activeVersion,
      hasChanges: row.activeVersion !== null && row.activeVersion !== row.draftVersion && stableStringify(draft) !== stableStringify(active),
      approval, lastRun: last ? { id: last.id, status: last.status, startedAt: last.startedAt } : null, stats: { runs24h: stats.runs, failed24h: stats.failed },
      createdBy: row.createdBy, createdAt: row.createdAt, updatedAt: row.updatedAt,
      runAs: row.runAs, nextFireAt: row.nextFireAt, paused: row.paused ? { code: row.paused.code, message: row.paused.message, at: row.paused.at } : null, // TES-450
      alert: alertSummary(this.app, project.id, row.id), // WS-K (0.10)
    }
    if (row.hookKeyHash && (row.triggerType === 'incoming' || incomingWaits(active))) out.incoming = { url: this.hookUrl(project.id, row.id, ':key'), ...this.#signatureView(row, active) }
    return out
  }

  // ---------------------------------------------------------------- run-as owner (TES-450)
  /**
   * Does the person who enabled the automation (whose permissions bound its run-as credential) still hold them?
   * null when yes, or when nobody can be checked (no person behind it: a project token enabled it). Owned credentials
   * are compared by their permissions; a chosen credential (definition.runAs) by what the steps need.
   * TES-912: a chosen credential is never topped up, so it must itself hold what the active version needs in the
   * trigger's dataset (run_as_credential_lacks_permission otherwise), whoever enabled it.
   * TES-984: the credential, owned or chosen, must also stay within the enabler's dataset and type scopes.
   */
  #runAsProblem(project: Project, row: AutomationRow): PausedState | null {
    if (!row.enabled || !row.runAs) return null
    const token = this.app.admin.tokens(project.id).find((t) => t.id === row.runAs)
    const at = new Date(this.engine.now()).toISOString()
    if (!row.runAsOwned && token && !token.agentId && !token.actsAsAgentId && row.activeVersion !== null) {
      const active = this.engine.definition(project.id, row.id, row.activeVersion, row.createdAt)
      const ds = active?.trigger?.dataset ?? project.settings.defaultDataset
      const lacking = active ? this.#credentialLacks(project, token, this.#validate(project, active).needs as Permission[], ds) : []
      if (lacking.length) return { code: 'run_as_credential_lacks_permission', message: `Its run-as credential “${token.label}” does not have ${lacking.join(', ')} on ${ds}, which its steps need${lacking.includes('content:private-fields') ? ' (reading form submissions needs content:private-fields)' : ''}`, at, userId: null }
    }
    const uid = row.enabledBy ?? (row.runAsOwned ? token?.createdBy ?? null : null)
    if (!uid) return null
    const user = this.app.admin.userById(uid)
    const who = user ? (user.name || user.email) : uid
    const access = user && user.status !== 'disabled' ? this.app.identity.userAccess(project.id, user) : null
    if (!access) return { code: 'run_as_owner_removed', message: `${who}, who enabled it, is no longer a member of the project${user?.status === 'disabled' ? ' (the account is disabled)' : ''}`, at, userId: uid }
    const def = row.activeVersion !== null ? this.engine.definition(project.id, row.id, row.activeVersion, row.createdAt) : null
    const needs: string[] = row.runAsOwned && token ? [...token.permissions] : def ? this.#validate(project, def).needs ?? [] : []
    // TES-910: an owned credential made before form submissions needed content:private-fields (TES-865) lacks it when its
    // enabler does not hold it (#topUpRunAs adds it otherwise): its runs would fail with form_submissions_forbidden.
    const newlyNeeded = !!(row.runAsOwned && token && def && !token.permissions.includes('content:private-fields') && this.#needs(def, project).includes('content:private-fields'))
    if (newlyNeeded) needs.push('content:private-fields')
    const ds = def?.trigger?.dataset ?? project.settings.defaultDataset
    const missing = needs.filter((p) => !can(access, p as Permission, ds))
    if (missing.length === 1 && newlyNeeded && missing[0] === 'content:private-fields') {
      return { code: 'run_as_owner_demoted', message: `${who}, who enabled it, does not have content:private-fields on ${ds}, which reading form submissions needs`, at, userId: uid }
    }
    if (missing.length) return { code: 'run_as_owner_demoted', message: `${who}, who enabled it, no longer has ${missing.join(', ')} on ${ds}`, at, userId: uid }
    // TES-984: the credential keeps the dataset and type scopes it has. When the enabler's got narrower since, its runs
    // would reach what the enabler no longer may. Enabling again binds an owned credential to the new scope; a chosen one
    // (TES-583) is compared as on enable (run_as_scope_wider).
    if (token) {
      const schema = this.app.schemas.get(project.id)
      const theirs = resolveAccess({ kind: 'token', token, via: 'automation' }, project.id, () => undefined)
      const datasets = !access.datasets || (!!token.datasets && token.datasets.every((x) => access.datasets!.includes(x)))
      const types = scopeWithin(theirs, access, schema.documentTypes().map((t) => t.name), privateTypes(schema))
      if (!datasets || !types) return { code: 'run_as_owner_demoted', message: `${who}, who enabled it, may no longer reach every ${!datasets ? 'dataset' : 'document type'} its run-as credential reaches`, at, userId: uid }
    }
    return null
  }

  /**
   * What a chosen run-as credential lacks of `needs` in dataset `ds`: the permissions its runs act with (its role or
   * list, ai:use as the project's AI settings give it) and its dataset scope. Enabling refuses with run_as_forbidden,
   * the run-as check pauses with run_as_credential_lacks_permission (TES-912).
   */
  #credentialLacks(project: Project, token: ApiToken, needs: Permission[], ds: string): Permission[] {
    const theirs = resolveAccess({ kind: 'token', token, via: 'automation' }, project.id, () => undefined, this.app.identity.aiContext?.(project.id))
    return needs.filter((p) => !can(theirs, p, ds))
  }

  /** Pause: disabled with the reason, the owned credential revoked, queued runs cancelled, admins notified. */
  #pause(project: Project, row: AutomationRow, problem: PausedState) {
    this.store.transaction(() => {
      this.store.updateAutomation(project.id, row.id, { enabled: false, nextFireAt: null, paused: problem, ...(row.runAsOwned ? { runAs: null, runAsOwned: false } : {}) })
      if (row.runAs && row.runAsOwned) this.app.admin.deleteToken(project.id, row.runAs)
    })
    for (const r of this.store.activeRuns(project.id, row.id)) if (r.status !== 'running') this.store.finishRun(r.id, 'cancelled', { code: 'automation_paused', message: problem.message })
    this.#audit(null, project, 'automation.paused', row.id, { code: problem.code, userId: problem.userId, title: row.title })
    try { automationAlerts(this.app).paused(project, row.id, row.title, problem) } catch (e) { console.error(`[separe] automation paused notice ${project.id}/${row.id}:`, (e as Error).message) }
  }

  /** Engine hook before a run executes as the run-as credential. */
  #guardRun(run: RunRow): { code: string; message: string; hint?: string } | null {
    const row = this.store.automation(run.projectId, run.automationId)
    if (!row) return null
    if (row.paused) return { code: 'automation_paused', message: `The automation is paused: ${row.paused.message}`, hint: 'A project admin enables it again' }
    let project: Project
    try { project = this.app.project(run.projectId) } catch { return null }
    const problem = this.#checkRunAs(project, row) // TES-910: before the minute's sweep has seen it
    if (!problem) return null
    return { code: 'automation_paused', message: `The automation was paused: ${problem.message}`, hint: 'A project admin enables it again, which binds its run-as credential to that admin' }
  }

  /**
   * TES-865 (upgrade): reading form submissions needs content:private-fields. A run-as credential the server made before
   * that (enabled with a form trigger, a wait for one or submission.update) gets the permission here, when the person who
   * enabled the automation holds it in the trigger's dataset, as enabling it again would give. Recorded as
   * automation.enabled with `runAsAdded`. Returns whether it changed the credential. When the person does not hold it,
   * #runAsProblem pauses the automation (TES-910: run_as_owner_demoted) instead of letting its runs fail.
   */
  #topUpRunAs(project: Project, row: AutomationRow): boolean {
    if (!row.enabled || !row.runAs || !row.runAsOwned || row.activeVersion === null) return false
    const token = this.app.admin.tokens(project.id).find((t) => t.id === row.runAs)
    if (!token || token.permissions.includes('content:private-fields')) return false
    const def = this.engine.definition(project.id, row.id, row.activeVersion, row.createdAt)
    if (!def || !this.#needs(def, project).includes('content:private-fields')) return false
    const uid = row.enabledBy ?? token.createdBy
    const user = uid ? this.app.admin.userById(uid) : undefined
    const access = user && user.status !== 'disabled' ? this.app.identity.userAccess(project.id, user) : null
    if (!access || !can(access, 'content:private-fields', def.trigger?.dataset ?? project.settings.defaultDataset)) return false
    if (!this.app.admin.setTokenPermissions(project.id, token.id, [...token.permissions, 'content:private-fields'])) return false
    this.#audit(null, project, 'automation.enabled', row.id, { title: row.title, runAsAdded: ['content:private-fields'], userId: uid })
    return true
  }

  #lastSweep = 0
  /** Every minute (worker time pass): pause automations whose run-as owner lost access, before their next run. */
  #sweepRunAs(now: number) {
    if (now - this.#lastSweep < 60_000) return
    this.#lastSweep = now
    for (const row of this.store.enabledWithRunAs()) {
      let project: Project
      try { project = this.app.project(row.projectId) } catch { continue }
      try { this.#checkRunAs(project, row) } catch (e) { console.error(`[separe] automation run-as check ${row.projectId}/${row.id}:`, (e as Error).message) }
    }
  }

  /** Check now (tests, after membership changes): pauses what lost its run-as owner; returns the paused ids. */
  checkRunAs(projectId?: string): string[] {
    const out: string[] = []
    for (const row of this.store.enabledWithRunAs()) {
      if (projectId && row.projectId !== projectId) continue
      if (this.#checkRunAs(this.app.project(row.projectId), row)) out.push(row.id)
    }
    return out
  }

  /** The run-as check of one automation: tops its credential up (#topUpRunAs), else pauses it with the problem it returns. */
  #checkRunAs(project: Project, row: AutomationRow): PausedState | null {
    this.#topUpRunAs(project, row)
    const problem = this.#runAsProblem(project, row)
    if (problem) this.#pause(project, row, problem)
    return problem
  }

  /**
   * TES-912: a form trigger or a wait met a submission its run-as credential cannot read (the first minute after a
   * start, before the periodic check has seen it): the check runs now. Returns the row as it is after the check (its
   * credential topped up, then the event is evaluated again), or null when the automation is off or was paused (the
   * pause is recorded: alert, email, activity), so the event is never dropped without a record.
   */
  #recheckRunAs(project: Project, row: AutomationRow): AutomationRow | null {
    const cur = this.store.automation(project.id, row.id)
    if (!cur?.enabled || cur.paused) return null
    if (this.#checkRunAs(project, cur)) return null
    return this.store.automation(project.id, row.id) ?? null
  }

  hookUrl(projectId: string, id: string, key: string) { return `${this.app.config.publicUrl}/p/${projectId}/v1/automations/${id}/hooks/${key}` }

  /** TES-589: what the API says about the hook's signature (never the secret). */
  #signatureView(row: AutomationRow, def: AutomationDefinition | null): { signature?: { scheme: string; header: string; secretSet: boolean } } {
    const sig = def?.trigger?.type === 'incoming' ? (def.trigger as { signature?: SignatureConfig }).signature : undefined
    if (!sig) return row.hookSigningSecret ? { signature: { scheme: 'none', header: '', secretSet: true } } : {}
    return { signature: { scheme: sig.scheme, header: signatureHeader(sig), secretSet: !!row.hookSigningSecret } }
  }

  // ---------------------------------------------------------------- metadata
  stepTypes(): StepTypeMeta[] { return stepTypes }
  triggerTypes(): TriggerTypeMeta[] { return triggerTypes }

  // ---------------------------------------------------------------- definitions
  list(ctx: unknown): Automation[] {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:read')
    return this.store.automations(project.id).map((r) => this.#automation(project, r))
  }

  get(ctx: unknown, id: string): Automation {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:read')
    return this.#automation(project, this.#row(project, id))
  }

  /** Static validation plus what only the server knows (datasets, credentials, secrets, cron, zones). */
  validate(ctx: unknown, def: AutomationDefinition, opts: { strict?: boolean } = {}): ValidationResult {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:read')
    return this.#validate(project, def, opts)
  }

  #validate(project: Project, def: AutomationDefinition, opts: { strict?: boolean } = {}): ValidationResult {
    const r = validateDefinition(def, { schema: this.app.schemas.get(project.id), stepTypes: stepTypesFor(this.app, project), triggerTypes } as never)
    const issues: ValidationIssue[] = [...withPluginHints(this.app, project, def, r.issues), ...alertIssues(this.app, project, def, (n) => this.secrets.has(project.id, n))]
    const add = (path: string, code: string, message: string, hint?: string, level: 'error' | 'warning' = 'error') => issues.push({ path, code, message, hint, level })
    if (def && typeof def === 'object' && def.trigger && typeof def.trigger === 'object') {
      const t = def.trigger as unknown as Record<string, unknown>
      if (t.dataset !== undefined && !this.app.admin.dataset(project.id, String(t.dataset))) add('trigger.dataset', 'unknown_dataset', `Dataset ${String(t.dataset)} does not exist`, `Datasets: ${this.app.admin.datasets(project.id).map((d) => d.name).join(', ')}`)
      try {
        if (t.type === 'schedule') { if (t.cron) parseCron(String(t.cron)); checkZone(t.timezone as string | undefined); nextScheduleFire(t as never, Date.now()) }
        if (t.type === 'date.relative') { checkZone(t.timezone as string | undefined); parseDuration(t.offset, 'trigger.offset') }
      } catch (e) { const x = e as SepareError; add('trigger', x.code ?? 'invalid_trigger', x.message, x.hint) }
      const schema = this.app.schemas.get(project.id)
      for (const ty of Array.isArray(t.types) ? t.types : []) if (!schema.get(String(ty))) add('trigger.types', 'unknown_type', `Type ${String(ty)} does not exist`, undefined, 'warning')
      for (const k of ['input'] as const) if (t[k] !== undefined && (typeof t[k] !== 'object' || Array.isArray(t[k]))) add(`trigger.${k}`, 'invalid_input_schema', 'input must be a JSON Schema object')
    }
    const cred = def?.runAs?.credential
    // TES-551 (security review): an AI agent's credential acts only inside its runs.
    if (cred && this.app.admin.tokens(project.id).some((tk) => tk.id === cred && tk.agentId)) add('runAs.credential', 'run_as_agent_credential', `Credential ${cred} belongs to an AI agent`, 'Run the agent from the automation with an ai.agent step instead; omit runAs to have a credential created on enable')
    if (cred && !this.app.admin.tokens(project.id).some((tk) => tk.id === cred)) add('runAs.credential', 'unknown_credential', `Credential ${cred} is not an agent token of this project`, 'Omit runAs to have one created on enable, or use the id of a project token (Settings › API › Connections)')
    for (const name of secretNames(def?.steps)) if (!this.secrets.has(project.id, name)) add('steps', 'secret_missing', `Secret ${name} is not set in this project`, 'A person sets it in the Studio: Automations › Secrets', opts.strict ? 'error' : 'warning')
    for (const i of this.#secretHostIssues(project, def?.steps)) issues.push(i) // TES-450
    const needs = new Set([...r.needs, ...this.#needs(def, project)])
    // TES-912: a chosen credential that lacks what the steps need (form triggers: content:private-fields) is refused on
    // enable; saving says so early.
    const tok = cred ? this.app.admin.tokens(project.id).find((tk) => tk.id === cred && !tk.agentId && !tk.actsAsAgentId) : undefined
    const credDs = typeof def?.trigger?.dataset === 'string' ? def.trigger.dataset : project.settings.defaultDataset
    const lacking = tok ? this.#credentialLacks(project, tok, [...needs] as Permission[], credDs) : []
    if (lacking.length) add('runAs.credential', 'run_as_forbidden', `The run-as credential “${tok!.label}” does not have ${lacking.join(', ')} on ${credDs}, which the steps need: enabling is refused until it does`, `Grant ${lacking.join(', ')} on ${credDs} to the token (Settings › API › Connections), or omit runAs.credential to have Separe create the run-as credential on enable`, 'warning')
    return { valid: !issues.some((i) => i.level === 'error'), issues, needs: [...needs].sort(), sideEffects: r.sideEffects }
  }

  /**
   * TES-450: warnings for http.request / webhook.send steps with a literal URL whose host a secret of the step does not
   * allow (the run would fail with secret_host_not_allowed). URLs from expressions are checked when the step runs.
   */
  #secretHostIssues(project: Project, steps: unknown, path = 'steps', out: ValidationIssue[] = [], depth = 0): ValidationIssue[] {
    if (!Array.isArray(steps) || depth > 8) return out
    steps.forEach((st, i) => {
      if (!st || typeof st !== 'object') return
      const step = st as { id?: string; type?: string; with?: Record<string, unknown> } & Record<string, unknown>
      const at = `${path}[${i}]`
      const url = step.with?.url
      if ((step.type === 'http.request' || step.type === 'webhook.send') && typeof url === 'string') {
        let host = ''
        try { host = new URL(url).hostname.toLowerCase() } catch { /* invalid URLs are reported by the definition check */ }
        for (const name of host ? secretNames(step.with) : []) {
          if (!this.secrets.has(project.id, name)) continue
          let value = ''
          try { value = this.secrets.reveal(project.id, name) } catch { continue }
          const hosts = this.secrets.hosts(project.id, name)
          if (secretHostAllowed(hosts, value, host)) continue
          out.push({ path: `${at}.with`, code: 'secret_host_not_allowed', level: 'warning', message: `The secret ${name} may not be sent to ${host}${hosts.length ? ` (it allows ${hosts.join(', ')})` : ' (it allows no hosts yet)'}`,
            hint: `Add ${host} to the hosts of ${name}: a person does it in the Studio, Automations › Secrets` })
        }
      }
      for (const [k, v] of Object.entries(step)) if (k !== 'with' && Array.isArray(v)) this.#secretHostIssues(project, v, `${at}.${k}`, out, depth + 1)
      for (const [k, v] of Object.entries(step)) if (k !== 'with' && v && typeof v === 'object' && !Array.isArray(v)) for (const [b, list] of Object.entries(v)) if (Array.isArray(list)) this.#secretHostIssues(project, list, `${at}.${k}.${b}`, out, depth + 1)
    })
    return out
  }

  /** Permissions the steps need (registry needs, plus content:publish for publish: true). */
  #needs(def: AutomationDefinition, project?: Project): Permission[] {
    const meta = metaMap()
    const out = new Set<Permission>(['content:read'])
    // TES-865: form submissions are read with content:private-fields (a form trigger, a wait for one, submission.update).
    if (SUBMISSION_EVENTS.has(def?.trigger?.type as string)) out.add('content:private-fields')
    for (const s of Array.isArray(def?.steps) ? def.steps : []) {
      if (!s || s.disabled) continue
      if (s.type === 'submission.update' || (s.type === 'waitFor' && SUBMISSION_EVENTS.has((s.with?.event as { type?: string } | undefined)?.type as string))) out.add('content:private-fields')
      for (const n of meta.get(s.type)?.needs ?? []) out.add(n as Permission)
      if ((s.type === 'content.create' || s.type === 'content.patch') && s.with?.publish !== undefined && s.with.publish !== false) out.add('content:publish')
      // TES-589: alt text for an image without its own alt field lands on the asset (media metadata).
      if (s.type === 'ai.action' && s.with?.action === 'altText') out.add('assets:write')
      // TES-551 (M2): an ai.agent step needs what its agent's role can do (the run must stay within its starter).
      if (s.type === 'ai.agent' && project) {
        const agent = typeof s.with?.agent === 'string' ? agentOfProject(this.app, project.id, s.with.agent) : null
        for (const p of tokenRolePermissions(agent?.role ?? 'contributor')) out.add(p)
      }
    }
    return [...out]
  }

  #risky(def: AutomationDefinition): boolean {
    const meta = metaMap()
    return (def.steps ?? []).some((s) => !s.disabled && (meta.get(s.type)?.sideEffect === 'external' || DESTRUCTIVE.has(s.type)))
  }

  save(ctx: unknown, def: AutomationDefinition, opts: { dryRun?: boolean; ifVersion?: number; note?: string } = {}): Automation {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id)
    const v = this.#validate(project, def)
    if (!v.valid) {
      const first = v.issues.find((i) => i.level === 'error')!
      throw new SepareError(422, 'invalid_automation', `The automation has ${v.issues.filter((i) => i.level === 'error').length} error(s); first: ${first.path}: ${first.message}`, { details: v.issues, hint: first.hint ?? 'upsert_automation with dryRun: true (POST …/automations/validate) lists every issue; fix the listed paths' })
    }
    const existing = this.store.automation(project.id, def.id)
    if (opts.ifVersion !== undefined && (existing?.draftVersion ?? 0) !== opts.ifVersion) {
      throw new SepareError(409, 'version_mismatch', `The automation is at version ${existing?.draftVersion ?? 0}, not ${opts.ifVersion}`, { details: { current: existing?.draftVersion ?? 0 }, hint: 'Reload it (get_automation), merge your change and save with the current ifVersion' })
    }
    const now = new Date().toISOString()
    if (opts.dryRun) {
      if (existing) return { ...this.#automation(project, existing), draft: def }
      return { id: def.id, projectId: project.id, title: def.title, enabled: false, draft: def, draftVersion: 0, activeVersion: null, hasChanges: false, approval: null, lastRun: null, stats: { runs24h: 0, failed24h: 0 }, createdBy: access.author, createdAt: now, updatedAt: now }
    }
    if (existing && stableStringify(this.#def(existing, existing.draftVersion)) === stableStringify(def)) return this.#automation(project, existing) // unchanged: no new version
    this.store.transaction(() => {
      if (!existing) this.store.insertAutomation({ projectId: project.id, id: def.id, title: def.title, createdBy: access.author })
      const version = (existing?.draftVersion ?? 0) + 1
      this.store.insertVersion(project.id, def.id, version, def, access.author, opts.note ?? null)
      this.store.updateAutomation(project.id, def.id, { draftVersion: version, title: def.title })
    })
    const row = this.store.automation(project.id, def.id)!
    this.#audit(access, project, 'automation.saved', def.id, { version: row.draftVersion, title: def.title, ...(opts.note ? { note: opts.note } : {}) })
    return this.#automation(project, row)
  }

  remove(ctx: unknown, id: string): void {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id) // TES-450: like save
    const row = this.#row(project, id)
    for (const r of this.store.activeRuns(project.id, row.id)) this.store.finishRun(r.id, 'cancelled', { code: 'automation_deleted', message: 'The automation was deleted' })
    this.store.transaction(() => {
      if (row.runAs && row.runAsOwned) this.app.admin.deleteToken(project.id, row.runAs)
      this.store.deleteAutomation(project.id, row.id)
    })
    this.#audit(access, project, 'automation.deleted', row.id, { title: row.title })
  }

  enable(ctx: unknown, id: string, opts: { version?: number } = {}): Automation & { incoming?: { url: string; key?: string } } {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id)
    let row = this.#row(project, id)
    // TES-450: a paused automation lost the person behind its run-as credential; an admin confirms a new one.
    if (row.paused && !can(access, 'admin')) {
      throw new SepareError(403, 'automation_paused', `Automation ${row.id} was paused: ${row.paused.message}`, { details: { paused: row.paused, required: ['admin'] }, hint: 'A project admin enables it again, which binds its run-as credential to that admin' })
    }
    const version = opts.version ?? row.draftVersion
    const def = this.#def(row, version)
    const v = this.#validate(project, def, { strict: true })
    if (!v.valid) {
      const first = v.issues.find((i) => i.level === 'error')!
      throw new SepareError(422, 'invalid_automation', `Version ${version} cannot be enabled: ${first.path}: ${first.message}`, { details: v.issues, hint: first.hint })
    }
    const needs = v.needs as Permission[]
    const dsName = def.trigger.dataset ?? project.settings.defaultDataset
    const missing = needs.filter((p) => !can(access, p, dsName))
    if (missing.length) throw new SepareError(403, 'forbidden', `You cannot enable this automation: its steps need ${missing.join(', ')} on ${dsName}, which you do not have`, { details: { required: missing }, hint: 'Ask someone who has these permissions to enable it' })
    // Agents enabling external or destructive automations need a person's approval (agent review queue).
    let approval = row.approval
    const creds = agents(this.app).credentials
    if (access.principal.kind === 'token' && this.#risky(def)) {
      const token = access.principal.token
      const ref = { kind: token.credential === 'personal' ? 'personal' as const : 'token' as const, id: token.id, label: token.label }
      // The approved set_automation_enabled { enabled: true } call of this credential: the request this service queued, or one the MCP agent
      // policy queued before the call reached it. It is running right now (result not recorded yet) and counts once.
      const approved = creds.approvals(project.id, { status: 'approved', credentialId: token.id, limit: 200 })
        .find((a) => a.tool === 'set_automation_enabled' && a.args.enabled !== false && a.args.id === row.id && (a.args.version === undefined || Number(a.args.version) === version) && a.result === null
          && !(row.approval?.state === 'approved' && row.approval.approvalId === a.id))
      if (!approved) {
        const pending = row.approval?.state === 'pending' && row.approval.version === version ? creds.approval(row.approval.approvalId) : undefined
        if (pending?.status === 'pending') return this.#automation(project, row)
        const req = creds.createApproval({ projectId: project.id, credential: ref, userId: token.userId ?? null, tool: 'set_automation_enabled', args: { project: project.id, id: row.id, enabled: true, version },
          summary: `Enable automation “${def.title}” (${row.id} v${version}): it has ${[...new Set(def.steps.filter((s) => this.#risky({ ...def, steps: [s] })).map((s) => s.type))].join(', ')} steps` })
        this.store.updateAutomation(project.id, row.id, { approval: { state: 'pending', requestedBy: originOf(this.app, access.principal)?.label ?? token.label, at: req.createdAt, approvalId: req.id, version } })
        this.#audit(access, project, 'automation.approval_requested', row.id, { version, approval: req.id })
        return this.#automation(project, this.store.automation(project.id, row.id)!)
      }
      approval = { state: 'approved', requestedBy: row.approval?.approvalId === approved.id ? row.approval.requestedBy : originOf(this.app, access.principal)?.label ?? token.label, at: approved.createdAt, approvalId: approved.id, version }
    } else if (row.approval?.state === 'pending') {
      // Someone who needs no approval enables it: the agent's pending request is settled as approved (it leaves the
      // review queue; approving it later would enable the automation a second time).
      creds.decide(row.approval.approvalId, 'approved', access.principal.kind === 'user' ? access.principal.user.id : access.author, { enabledBy: access.author, direct: true })
      approval = { ...row.approval, state: 'approved' }
    }
    // Run-as credential.
    let runAs = row.runAs
    let owned = row.runAsOwned
    if (def.runAs?.credential) {
      const tok = this.app.admin.tokens(project.id).find((t) => t.id === def.runAs!.credential)!
      // TES-551 (M3, security review): nor a token that acts as an agent (its link would be bypassed here).
      if (tok.agentId || tok.actsAsAgentId) throw new SepareError(422, 'run_as_agent_credential', `The run-as credential ${tok.id} belongs to an AI agent or acts as one`, { details: { agentId: tok.agentId ?? tok.actsAsAgentId }, hint: 'Run the agent from the automation with an ai.agent step instead; omit runAs to have a credential created on enable' })
      // A scoped enabler cannot pick a credential with a wider dataset or type scope than their own (C15: the types it
      // reads and writes, private content included; admin tokens read every type).
      const within = (mine: string[] | null | undefined, theirs: string[] | null | undefined) => !mine || (!!theirs && theirs.every((x) => mine.includes(x)))
      const theirs = resolveAccess({ kind: 'token', token: tok }, project.id, () => undefined)
      if (!within(access.datasets, tok.datasets) || !scopeWithin(theirs, access, this.app.schemas.get(project.id).documentTypes().map((t) => t.name), privateTypes(this.app.schemas.get(project.id)))) {
        throw new SepareError(403, 'run_as_scope_wider', `The run-as credential ${tok.id} reaches datasets or document types you cannot`, { hint: 'Pick a credential limited like your role, or ask an admin to enable it' })
      }
      // TES-912: it must hold them in the trigger's dataset itself (a chosen credential is never topped up; losing one
      // later pauses the automation with run_as_credential_lacks_permission).
      const lacking = this.#credentialLacks(project, tok, needs, dsName)
      if (lacking.length) {
        throw new SepareError(422, 'run_as_forbidden', `The run-as credential “${tok.label}” (${tok.id}) does not have ${lacking.join(', ')} on ${dsName}, which the steps need${lacking.includes('content:private-fields') ? ' (reading form submissions needs content:private-fields)' : ''}`, {
          details: { required: lacking, dataset: dsName, credential: tok.id },
          hint: `Grant ${lacking.join(', ')} on ${dsName} to the token (Settings › API › Connections), or omit runAs.credential to have Separe create the run-as credential on enable` })
      }
      if (owned && runAs && runAs !== tok.id) this.app.admin.deleteToken(project.id, runAs)
      runAs = tok.id
      owned = false
    } else {
      if (limitsTypes(access)) throw new SepareError(403, 'run_as_scope_unsupported', 'Your role limits which document types you can read; a run-as credential cannot carry that limit', { hint: 'Ask an admin to enable it, or set runAs.credential to a project token' })
      // Never more than the enabler has: the steps' needs (all held by the enabler), the enabler's dataset and type scopes.
      const label = `Automation: ${def.title}`.slice(0, 120)
      const { token } = this.app.admin.createToken({ projectId: project.id, label, permissions: needs, datasets: access.datasets, types: reportedTypes(access), createdBy: personOf(access), origin: originOf(this.app, access.principal) })
      if (owned && runAs) this.app.admin.deleteToken(project.id, runAs)
      runAs = token.id
      owned = true
    }
    // Trigger state.
    let nextFireAt: string | null = null
    if (def.trigger.type === 'schedule') { const n = nextScheduleFire(def.trigger, this.engine.now()); nextFireAt = n === null ? null : new Date(n).toISOString() }
    let key: string | undefined
    let hookKeyHash = row.hookKeyHash
    if ((def.trigger.type === 'incoming' || incomingWaits(def)) && !hookKeyHash) { key = randomBytes(24).toString('base64url'); hookKeyHash = sha256(key).toString('hex') }
    // TES-589: a signed hook without a secret gets a new one (shown once, below); a sender's own secret is set with setHookSecret.
    const sig = def.trigger.type === 'incoming' ? (def.trigger as { signature?: SignatureConfig }).signature : undefined
    let signingSecret: string | undefined
    let hookSigningSecret = row.hookSigningSecret
    if (sig && !hookSigningSecret) { signingSecret = newSigningSecret(sig.scheme); hookSigningSecret = seal(signingSecret) }
    this.store.transaction(() => {
      this.store.updateAutomation(project.id, row.id, { enabled: true, activeVersion: version, triggerType: def.trigger.type, runAs, runAsOwned: owned, nextFireAt, hookKeyHash, hookSigningSecret, approval: approval ?? null,
        enabledBy: personOf(access) ?? (access.principal.kind === 'token' ? access.principal.token.createdBy ?? null : null), paused: null }) // TES-450
      row = this.store.automation(project.id, row.id)!
      this.triggers.seed(project, row, def)
    })
    this.#audit(access, project, 'automation.enabled', row.id, { version, runAs, ...(approval?.approvalId ? { approval: approval.approvalId } : {}), ...(row.paused ? { resumed: row.paused.code } : {}) })
    this.engine.kick()
    const out = this.#automation(project, row) as Automation & { incoming?: { url: string; key?: string; signingSecret?: string } }
    if (key) out.incoming = { ...out.incoming, url: this.hookUrl(project.id, row.id, key), key }
    if (signingSecret) {
      out.incoming = { ...(out.incoming ?? { url: this.hookUrl(project.id, row.id, ':key') }), signingSecret }
      this.#audit(access, project, 'automation.hook_secret_set', row.id, { generated: true })
    }
    return out
  }

  /**
   * TES-589: the incoming hook's signing secret. `secret` sets the sender's own (Shopify's, Stripe's); without it a new
   * random one is made. Either way it is returned once and the previous one stops working. `clear` removes it (a trigger
   * that requires a signature then refuses every request).
   */
  setHookSecret(ctx: unknown, id: string, opts: { secret?: unknown; clear?: boolean } = {}): { secretSet: boolean; secret?: string; scheme: string | null; header: string | null } {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id)
    const row = this.#row(project, id)
    const def = this.#def(row, row.activeVersion ?? row.draftVersion)
    if (def.trigger?.type !== 'incoming') {
      throw new SepareError(409, 'no_incoming_hook', `Automation ${row.id} has no incoming trigger`, { hint: 'Signing secrets belong to automations with an incoming trigger ({ "type": "incoming", "signature": { "scheme": "github" } })' })
    }
    const sig = (def.trigger as { signature?: SignatureConfig }).signature
    const info = { scheme: sig?.scheme ?? null, header: sig ? signatureHeader(sig) : null }
    // Requests signed with the old secret no longer verify, so the seen list starts over.
    this.store.clearHookSeen(project.id, row.id)
    if (opts.clear) {
      this.store.updateAutomation(project.id, row.id, { hookSigningSecret: null })
      this.#audit(access, project, 'automation.hook_secret_cleared', row.id)
      return { secretSet: false, ...info }
    }
    const secret = opts.secret === undefined || opts.secret === null || opts.secret === '' ? newSigningSecret(sig?.scheme) : checkGivenSecret(opts.secret, sig?.scheme)
    this.store.updateAutomation(project.id, row.id, { hookSigningSecret: seal(secret) })
    this.#audit(access, project, 'automation.hook_secret_set', row.id, { generated: opts.secret === undefined || opts.secret === null || opts.secret === '' })
    return { secretSet: true, secret, ...info }
  }

  /** A new incoming-hook key (the old one stops working); shown once. */
  rotateHookKey(ctx: unknown, id: string): { url: string; key: string } {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id)
    const row = this.#row(project, id)
    const def = this.#def(row, row.activeVersion ?? row.draftVersion)
    if (def.trigger?.type !== 'incoming' && !incomingWaits(def)) {
      throw new SepareError(409, 'no_incoming_hook', `Automation ${row.id} has no incoming hook`, { hint: 'Only automations with an incoming trigger, or a waitFor step on an incoming event, have a hook URL' })
    }
    const key = randomBytes(24).toString('base64url')
    this.store.updateAutomation(project.id, row.id, { hookKeyHash: sha256(key).toString('hex') })
    this.#audit(access, project, 'automation.hook_key_rotated', row.id)
    return { url: this.hookUrl(project.id, row.id, key), key }
  }

  disable(ctx: unknown, id: string): Automation {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    const row = this.#row(project, id)
    this.store.updateAutomation(project.id, row.id, { enabled: false, nextFireAt: null })
    // Runs that have not started, and waits, end with the automation; a step running right now finishes.
    for (const r of this.store.activeRuns(project.id, row.id)) if (r.status !== 'running') this.store.finishRun(r.id, 'cancelled', { code: 'automation_disabled', message: 'The automation was disabled' })
    this.#audit(access, project, 'automation.disabled', row.id)
    return this.#automation(project, this.store.automation(project.id, row.id)!)
  }

  versions(ctx: unknown, id: string) {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:read')
    const row = this.#row(project, id)
    return this.store.versions(project.id, row.id)
  }

  /** A version by number, or 'draft' / 'active' (TES-774). */
  #versionRef(project: Project, row: AutomationRow, ref: number | string | undefined, fallback: number | null): number | null {
    if (ref === undefined || ref === null || ref === '') return fallback
    if (ref === 'draft') return row.draftVersion
    if (ref === 'active') {
      if (row.activeVersion === null) throw new SepareError(409, 'no_active_version', `Automation ${row.id} has never been enabled`, { hint: 'Compare with the draft, or with a version number' })
      return row.activeVersion
    }
    const n = Number(ref)
    if (!Number.isInteger(n) || n < 1) throw badRequest('A version is a positive number, "draft" or "active"')
    return n
  }

  /**
   * TES-774: what changed between two saved versions, readable: the trigger, each step (added, removed, changed, with
   * the fields), the order and the settings. `to` defaults to the draft, `from` to the version before `to`.
   */
  diff(ctx: unknown, id: string, refs: { from?: number | string; to?: number | string } = {}) {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:read')
    const row = this.#row(project, id)
    const to = this.#versionRef(project, row, refs.to, row.draftVersion)!
    const from = this.#versionRef(project, row, refs.from, to > 1 ? to - 1 : null)
    const after = this.#def(row, to)
    const before = from === null ? null : this.#def(row, from)
    return { id: row.id, from, to, ...diffDefinitions(before, after) }
  }

  /**
   * TES-774: roll back: save the definition of an earlier version as a new draft version (noted "Restored from version
   * n"); the history keeps every version. It does not enable it: set_automation_enabled (PATCH) does, with its checks.
   * dryRun answers what would change against the current draft. Restoring what the draft is already changes nothing.
   */
  restore(ctx: unknown, id: string, version: number, opts: { dryRun?: boolean; ifVersion?: number } = {}) {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id)
    const row = this.#row(project, id)
    const old = this.#def(row, version)
    const diff = diffDefinitions(this.#def(row, row.draftVersion), old)
    if (opts.dryRun) return { dryRun: true, restored: false, from: version, draftVersion: row.draftVersion, ...diff }
    if (!diff.changes.length && stableStringify(old) === stableStringify(this.#def(row, row.draftVersion))) return { restored: false, from: version, automation: this.#automation(project, row), ...diff }
    const saved = this.save(ctx, old, { ifVersion: opts.ifVersion ?? row.draftVersion, note: `Restored from version ${version}` })
    this.#audit(access, project, 'automation.version_restored', row.id, { from: version, version: saved.draftVersion, title: saved.title })
    return { restored: true, from: version, automation: saved, ...diff }
  }

  // ---------------------------------------------------------------- runs
  /** $trigger for a dry run or a manual run on a document: the document as the trigger type describes it. */
  #documentScope(project: Project, access: Access, def: AutomationDefinition, documentId: string): { scope: Record<string, unknown>; doc: Doc } {
    const ds = this.app.dataset(project, def.trigger.dataset)
    const raw = this.app.store.load(ds)
    const id = documentId.replace(/^drafts\./, '')
    const doc = (def.trigger as { perspective?: string }).perspective === 'drafts' ? raw.get(`drafts.${id}`) ?? raw.get(id) : raw.get(id) ?? raw.get(`drafts.${id}`)
    const ctx = { project, ds, access }
    if (!doc || !this.app.content.canRead(ctx, doc)) throw documentNotFound(id)
    const at = new Date(this.engine.now()).toISOString()
    const base = { documentId: id, documentType: doc._type, document: doc, dataset: ds.name, at }
    switch (def.trigger.type) {
      case 'content.changed': return { doc, scope: { type: 'content.changed', event: 'published', operation: 'update', ...base, before: doc, after: doc, transactionId: null, actor: { id: access.author } } }
      case 'content.matches': return { doc, scope: { type: 'content.matches', event: 'enter', ...base, actor: { id: access.author } } }
      case 'date.relative': return { doc, scope: { type: 'date.relative', ...base, field: def.trigger.field, offset: def.trigger.offset } }
      case 'form.submitted': return { doc, scope: { type: 'form.submitted', form: doc._type, formType: doc._type, documentId: id, submission: doc, dataset: ds.name, at } }
      case 'submission.status': { const st = (doc._submission as { status?: string } | undefined)?.status ?? 'new'; return { doc, scope: { type: 'submission.status', form: null, formType: doc._type, documentId: id, from: st, to: st, submission: doc, dataset: ds.name, at } } }
      case 'submission.assigned': { const to = (doc._submission as { assignee?: string | null } | undefined)?.assignee ?? access.author; return { doc, scope: { type: 'submission.assigned', form: doc._type, formType: doc._type, documentId: id, assignee: to, previous: null, submission: doc, dataset: ds.name, at } } } // TES-486
      case 'asset.uploaded': return { doc, scope: { type: 'asset.uploaded', assetId: id, asset: doc, dataset: ds.name, at } }
      default: return { doc, scope: { type: def.trigger.type, input: null, ...base, documentIds: [id], actor: { id: access.author } } }
    }
  }

  async dryRun(ctx: unknown, idOrDef: string | AutomationDefinition, input: DryRunInput = {}): Promise<Run> {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    let def: AutomationDefinition
    let version = 0
    let row: AutomationRow | undefined
    if (typeof idOrDef === 'string') {
      row = this.#row(project, idOrDef)
      version = row.draftVersion
      def = this.#def(row, version)
    } else {
      def = idOrDef
      const v = this.#validate(project, def)
      if (!v.valid) { const first = v.issues.find((i) => i.level === 'error')!; throw new SepareError(422, 'invalid_automation', `${first.path}: ${first.message}`, { details: v.issues, hint: first.hint }) }
    }
    const ds = this.app.dataset(project, def.trigger.dataset)
    const perform = Array.isArray(input.perform) ? input.perform.map(String) : []
    const ids = new Set((def.steps ?? []).map((s) => s.id))
    for (const p of perform) if (!ids.has(p)) throw new SepareError(422, 'unknown_step', `perform names unknown step ${p}`, { hint: `Steps: ${[...ids].join(', ')}` })
    let scope: Record<string, unknown>
    let documentId: string | null = null
    if (input.documentId) { const r = this.#documentScope(project, access, def, String(input.documentId)); scope = r.scope; documentId = r.doc._id.replace(/^drafts\./, '') }
    else if (input.sample !== undefined && input.sample !== null) scope = { type: def.trigger.type, ...(typeof input.sample === 'object' && !Array.isArray(input.sample) ? input.sample as Record<string, unknown> : { value: input.sample }) }
    else scope = { type: def.trigger.type, at: new Date(this.engine.now()).toISOString(), ...(def.trigger.type === 'schedule' ? { previousAt: row?.lastFireAt ?? null } : {}), input: null }
    // TES-774: the input of a manual, mcp or incoming run, also next to a document.
    if (input.input !== undefined) scope.input = input.input
    if (Buffer.byteLength(JSON.stringify(scope)) > limits.maxPayload) throw new SepareError(422, 'payload_too_large', 'The sample is too large', { hint: `Keep the sample under ${Math.round(limits.maxPayload / 1024)} KB: only the fields the automation reads` })
    const now = new Date(this.engine.now()).toISOString()
    const id = `run_${randomBytes(10).toString('hex')}`
    let filterOk = true
    let filterError: string | null = null
    let explain: ConditionExplanation | undefined
    if (def.trigger.filter) {
      const fscope = { trigger: scope, steps: {}, vars: {}, automation: { id: def.id, version }, run: { id, attempt: 1, dryRun: true, depth: 0 } }
      const fctx = { view: this.app.content.viewFor({ project, ds, access }, 'published'), identity: access.author, delta: { before: (scope.before ?? null) as never, after: (scope.after ?? null) as never, operation: (scope.operation ?? 'update') as never } }
      try {
        filterOk = evaluateCondition(def.trigger.filter, fscope, fctx, scope)
      } catch (e) { filterOk = false; filterError = (e as Error).message }
      // TES-774: why the event would not start a run: the filter's checks and the values they read.
      if (!filterOk && !filterError) explain = tryExplain(def.trigger.filter, fscope, fctx, scope)
    }
    const status: RunStatus = filterOk ? 'queued' : filterError ? 'failed' : 'cancelled'
    this.store.insertRun({ id, projectId: project.id, automationId: def.id, version, dataset: ds.name, status, dryRun: true, triggerType: def.trigger.type, triggerSummary: `dry run${documentId ? ` on ${documentId}` : ''}`,
      documentId, scope, state: input.ai ? { ...initialState(), ai: true } : null,
      error: filterOk ? null : filterError ? { code: 'trigger_filter_error', message: filterError } : { code: 'trigger_filter_false', message: 'The trigger filter is false for this event: a real event would not start a run', ...(explain ? { explain } : {}) },
      waiting: null, depth: 0, perform, dueAt: null, dedupeKey: null, startedBy: access.author, startedAt: now, finishedAt: filterOk ? null : now })
    // Dry runs execute as the caller (never with more than the caller has), with every step in dry-run mode.
    if (filterOk) await this.engine.execute(id, { def, access, credential: null })
    return this.#getRun(ctx, id)
  }

  async run(ctx: unknown, id: string, input: RunInput = {}): Promise<Run> {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:run')
    assertWritable(this.app.admin, project.id)
    const row = this.#row(project, id)
    if (!row.enabled || row.activeVersion === null) throw new SepareError(409, 'automation_disabled', `Automation ${row.id} is not enabled`, { hint: 'Enable it first, or test it with a dry run' })
    const def = this.#def(row, row.activeVersion)
    if (!RUNNABLE.has(def.trigger.type)) throw new SepareError(409, 'trigger_not_manual', `Automation ${row.id} runs on ${def.trigger.type}, not on request`, { hint: 'Use a manual or mcp trigger to start it on request; test_automation tests any trigger on a document' })
    const t = def.trigger as { input?: Record<string, unknown>; types?: string[] }
    if (t.input) {
      const issues = checkJsonSchema(t.input, input.input ?? {})
      if (issues.length) throw new SepareError(422, 'invalid_input', `The input does not match the automation's input schema: ${issues[0].path} ${issues[0].message}`, { details: issues, hint: 'get_automation shows trigger.input (a JSON Schema)' })
    }
    const ds = this.app.dataset(project, def.trigger.dataset)
    const ids = [...new Set([...(input.documentIds ?? []), ...(input.documentId ? [input.documentId] : [])].map((x) => String(x).replace(/^drafts\./, '')))]
    if (ids.length > 100) throw new SepareError(422, 'too_many_documents', 'At most 100 documents per run', { hint: 'Split the documents into runs of 100' })
    const docs = ids.map((d) => this.#documentScope(project, access, def, d).doc)
    if (t.types?.length) for (const d of docs) if (!t.types.includes(d._type)) throw new SepareError(422, 'type_not_allowed', `This automation runs on ${t.types.join(', ')}, not ${d._type}`, { hint: `Pass documents of the types in trigger.types: ${t.types.join(', ')}` })
    const scope = { type: def.trigger.type, ...(def.trigger.type === 'schedule' ? { at: new Date(this.engine.now()).toISOString(), previousAt: row.lastFireAt } : {}), input: input.input ?? null, documentId: ids[0] ?? null, document: docs[0] ?? null, documentIds: ids, documents: docs, dataset: ds.name,
      actor: { id: access.author, kind: access.principal.kind }, at: new Date(this.engine.now()).toISOString(),
      // TES-551 (M3, security review 2): an AI run started this run (run_automation, approved or not): an ai.agent step
      // of it starts tainted (src/automations/steps/ai.ts).
      ...((aiCall()?.runId ?? access.agent?.aiRunId) ? { aiRunId: aiCall()?.runId ?? access.agent?.aiRunId } : {}) }
    const depth = access.agent?.automation ? Number(access.agent.depth ?? 1) : 0
    const enq = { project, automation: row, def, version: row.activeVersion, dataset: ds.name, triggerType: def.trigger.type, summary: `${def.trigger.type === 'mcp' ? 'agent' : 'manual'} run by ${this.#who(access)}`, documentId: ids[0] ?? null, scope, depth, startedBy: access.author }
    if (def.trigger.filter) {
      const fscope = { trigger: scope, steps: {}, vars: {}, automation: { id: def.id, version: row.activeVersion }, run: { id: '', attempt: 1, dryRun: false, depth } }
      const fctx = { view: this.app.content.view(ds, 'published'), identity: access.author }
      const ok = evaluateCondition(def.trigger.filter, fscope, fctx, scope)
      if (!ok) {
        const explain = tryExplain(def.trigger.filter, fscope, fctx, scope) // TES-774: why it did not match
        throw new SepareError(422, 'trigger_filter_false', 'The trigger filter is false for this input; the automation did not run', { ...(explain ? { details: { explain } } : {}), hint: 'Check trigger.filter against the input and documents (details.explain shows each check and the values it read)' })
      }
    }
    const r = this.engine.enqueue({ ...enq, dueAt: new Date(this.engine.now()).toISOString() })
    if (!r) throw new SepareError(429, 'automation_queue_full', 'Too many runs are queued for this automation', { hint: 'Wait for queued runs to finish' })
    this.#audit(access, project, 'automation.run', row.id, { run: r.id, documents: ids.length })
    await this.#inline(r.id)
    return this.#getRun(ctx, r.id)
  }

  /** Execute a run now in this process and wait up to INLINE_MS for it (it continues in the background after that). */
  async #inline(runId: string) {
    const p = this.engine.execute(runId)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([p, new Promise((r) => { timer = setTimeout(r, INLINE_MS()); timer.unref?.() })])
    clearTimeout(timer)
  }

  runs(ctx: unknown, filter: { automationId?: string; status?: RunStatus[]; documentId?: string; limit?: number; cursor?: string; page?: { offset: number; sort: RunSort; order: 'asc' | 'desc' } } = {}): { runs: Run[]; nextCursor?: string; total?: number } {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:read')
    const limit = Math.min(Math.max(Number(filter.limit ?? 50) || 50, 1), 500)
    // TES-850: the runs of a restricted document the viewer may not open: none (as for a document without runs).
    if (filter.documentId && redactorFor(this.app, project, access).hiddenDoc(filter.documentId)) return { runs: [], ...(filter.page ? { total: 0 } : {}) }
    if (filter.page) { // TES-364: page mode, with the total
      const f = { projectId: project.id, automationId: filter.automationId, status: filter.status, documentId: filter.documentId?.replace(/^drafts\./, '') }
      const redact = redactorFor(this.app, project, access)
      return { runs: this.store.runs({ ...f, limit, page: filter.page }).map((r) => this.#run(r, [], redact)), total: this.store.countRuns(f) }
    }
    let before: { startedAt: string; id: string } | undefined
    if (filter.cursor) {
      try { const [startedAt, id] = Buffer.from(filter.cursor, 'base64url').toString('utf8').split('|'); if (startedAt && id) before = { startedAt, id } } catch { /* ignored */ }
      if (!before) throw new SepareError(400, 'invalid_cursor', 'cursor is not a value returned by this endpoint')
    }
    const rows = this.store.runs({ projectId: project.id, automationId: filter.automationId, status: filter.status, documentId: filter.documentId?.replace(/^drafts\./, ''), limit: limit + 1, before })
    const redact = redactorFor(this.app, project, access)
    const page = rows.slice(0, limit)
    const last = page[page.length - 1]
    return { runs: page.map((r) => this.#run(r, [], redact)), ...(rows.length > limit && last ? { nextCursor: Buffer.from(`${last.startedAt}|${last.id}`).toString('base64url') } : {}) }
  }

  getRun(ctx: unknown, runId: string): Run {
    const { access } = this.#ctx(ctx)
    this.#need(access, 'automations:read')
    return this.#getRun(ctx, runId)
  }

  /** The run as `ctx` may see it (who started, retried or cancelled a run sees its result without automations:read). */
  #getRun(ctx: unknown, runId: string): Run {
    const { project, access } = this.#ctx(ctx)
    const r = this.store.run(String(runId ?? ''))
    if (!r || r.projectId !== project.id) throw runNotFound(runId)
    // TES-845: a retry starts with the steps before its step copied from the run it retries (their outputs, an if's
    // decision): they did not run again, and the view marks them `kept` (they started before this run).
    const retry = retryOf(r.triggerSummary)
    return this.#run(r, this.store.steps(r.id).map((s) => ({
      ...(retry && s.startedAt && s.startedAt < r.startedAt ? { kept: true as const } : {}),
      stepId: s.stepId, type: s.type, status: s.status, attempt: s.attempt, input: s.input ?? undefined, output: s.output ?? undefined, error: s.error ? { code: s.error.code, message: s.error.message, ...(s.error.hint ? { hint: s.error.hint } : {}) } : null,
      ...(s.iteration ? { iteration: Number(s.iteration.split('.').pop()), iterationPath: s.iteration } : {}), ...(s.startedAt ? { startedAt: s.startedAt } : {}), ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
      ...(s.durationMs !== null ? { durationMs: s.durationMs } : {}), ...(s.dryRun ? { dryRun: s.dryRun } : {}),
      // TES-774: retries and fallbacks are visible: the earlier attempts, a scheduled retry, the onError that handled it.
      ...(s.detail?.attempts?.length ? { retries: s.detail.attempts } : {}), ...(s.detail?.retry && s.status === 'failed' ? { retry: s.detail.retry } : {}),
      ...(s.detail?.fallback ? { fallback: s.detail.fallback } : {}),
    })), redactorFor(this.app, project, access), true)
  }

  #run(r: RunRow, steps: StepRun[], redactor: Redactor, full = false): Run {
    // TES-850: a run started by a restricted document the viewer may not open says nothing about it: no id, no scope,
    // no step inputs or outputs (the run itself stays: its status and timing are the automation's).
    const opaque = !!r.documentId && redactor.hiddenDoc(r.documentId)
    const redact = opaque ? (() => ({ _redacted: true })) : redactor
    // TES-774: a waitFor step's wait, for one run: the event, its filter and the events whose filter was false.
    let event: NonNullable<Run['waiting']>['event']
    if (full && r.waiting?.kind === 'event' && r.waiting.waitId) {
      const w = this.store.wait(r.waiting.waitId)
      if (w) event = { type: w.eventType, filter: w.spec.filter ?? null, misses: w.misses ? redact(w.misses) as never : null }
    }
    // TES-589: a dry run adds up what its mocked AI steps would cost.
    const estimates = r.dryRun ? steps.map((s) => (s.output as { estimate?: AiEstimate } | undefined)?.estimate).filter((e): e is AiEstimate => !!e && typeof e === 'object' && 'priced' in e) : []
    return {
      ...(estimates.length ? { aiEstimate: sumEstimates(estimates) } : {}),
      ...(r.dryRun && r.perform.length ? { perform: r.perform } : {}), ...(r.dryRun && r.state?.ai ? { ai: true } : {}), // TES-774: Test again
      ...(retryOf(r.triggerSummary) ? { retryOf: retryOf(r.triggerSummary)! } : {}), // TES-845
      id: r.id, automationId: r.automationId, version: r.version, projectId: r.projectId, status: r.status, dryRun: r.dryRun,
      trigger: { type: r.triggerType as Run['trigger']['type'], summary: opaque ? RESTRICTED_TEXT : redactor(r.triggerSummary) as string, ...(r.documentId && !opaque ? { documentId: r.documentId } : {}) },
      scope: redact(r.scope), steps: steps.map((s) => ({ ...s, input: redact(s.input), output: redact(s.output) })) as StepRun[],
      error: r.error ? { ...r.error, message: redactor(r.error.message) as string } : r.error, waiting: r.waiting ? { ...(({ waitId: _w, ...w }) => w)(r.waiting), ...(event ? { event } : {}) } : null, depth: r.depth, startedAt: r.startedAt, ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
    }
  }

  async retry(ctx: unknown, runId: string, opts: { fromStep?: string } = {}): Promise<Run> {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:run')
    assertWritable(this.app.admin, project.id)
    const old = this.store.run(String(runId ?? ''))
    if (!old || old.projectId !== project.id) throw runNotFound(runId)
    if (old.dryRun) throw new SepareError(409, 'dry_run', 'Dry runs cannot be retried', { hint: 'Run the dry run again' })
    if (!['failed', 'timed_out', 'cancelled'].includes(old.status)) throw new SepareError(409, 'run_not_retryable', `Run ${old.id} is ${old.status}; only failed, timed out or cancelled runs can be retried`, { details: { status: old.status }, hint: TERMINAL.includes(old.status) ? 'It succeeded: run the automation again (run_automation) to repeat it' : 'It has not ended: wait for it, or cancel it first (cancel_automation_run)' })
    const row = this.#row(project, old.automationId)
    const version = row.activeVersion ?? row.draftVersion
    const def = this.#def(row, version)
    const c = compile(def)
    const from = opts.fromStep ?? old.error?.stepId ?? c.lists.get('root')?.[0]
    if (!from || !c.byId.has(from)) throw new SepareError(422, 'unknown_step', `Step ${from ?? '(none)'} is not in version ${version}`, { hint: `Steps: ${[...c.byId.keys()].join(', ')}` })
    if (old.depth >= limits.maxDepth) throw new SepareError(409, 'chain_depth_exceeded', 'This run came from an automation chain at the depth limit', { hint: 'Automations that trigger each other stop at the depth limit; break the loop (a trigger filter, or a flag the first run sets)' })
    const prev = old.state
    // TES-845: the steps that ran before `from` keep their outputs (an if's decision, a branch's earlier steps); the step
    // and those that ran after it in the old run do not, so a retry from an earlier step shows no stale results.
    const oldRows = new Map(this.store.steps(old.id).filter((s) => !s.iteration).map((s) => [s.stepId, s]))
    const fromSeq = oldRows.get(from)?.seq ?? Infinity
    const kept = Object.fromEntries(Object.entries(prev?.steps ?? {}).filter(([k]) => k !== from && (oldRows.get(k)?.seq ?? -1) < fromSeq))
    const now = new Date(this.engine.now()).toISOString()
    const id = `run_${randomBytes(10).toString('hex')}`
    this.store.insertRun({ id, projectId: project.id, automationId: row.id, version, dataset: old.dataset, status: 'queued', dryRun: false, triggerType: old.triggerType,
      triggerSummary: retrySummary(old.id, from), documentId: old.documentId, scope: old.scope, depth: old.depth, perform: [], dedupeKey: null, startedBy: access.author, startedAt: now,
      state: { frames: framesFor(c, from), steps: kept, vars: prev?.vars ?? {}, attempts: {}, seq: 0, executed: 0, activeMs: 0 }, error: null, waiting: null, dueAt: now })
    this.store.copySteps(old.id, id, new Set(Object.keys(kept).filter((k) => oldRows.get(k)?.status === 'succeeded')))
    const copied = this.store.steps(id)
    if (copied.length) { const st = this.store.run(id)!.state!; st.seq = Math.max(...copied.map((s) => s.seq)); this.store.saveRun(id, null, { state: st }) }
    this.#audit(access, project, 'automation.retried', row.id, { run: id, from: old.id, step: from })
    await this.#inline(id)
    return this.#getRun(ctx, id)
  }

  cancel(ctx: unknown, runId: string): Run {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:run')
    const r = this.store.run(String(runId ?? ''))
    if (!r || r.projectId !== project.id) throw runNotFound(runId)
    if (TERMINAL.includes(r.status)) throw new SepareError(409, 'run_finished', `Run ${r.id} already ${r.status}`, { details: { status: r.status }, hint: 'Nothing to cancel; retry_automation_run starts a failed run again' })
    this.store.finishRun(r.id, 'cancelled', { code: 'cancelled', message: `Cancelled by ${this.#who(access)}` })
    this.#audit(access, project, 'automation.run_cancelled', r.automationId, { run: r.id })
    return this.#getRun(ctx, r.id)
  }

  // ---------------------------------------------------------------- approval tasks (0.10)
  /** May this caller decide the task? People: assignee (role, custom role, user id or email), owner or admin. Agents: allowAgents + automations:run. */
  #mayDecide(access: Access, t: TaskRow): boolean {
    if (isAgent(access)) return t.allowAgents && can(access, 'automations:run')
    if (access.principal.kind !== 'user' || !access.role) return false // people must be members of the project
    if (access.role === 'owner' || access.role === 'admin' || access.perms.has('admin')) return true
    const u = access.principal.user
    const roles = t.assignees.roles ?? [], users = t.assignees.users ?? []
    if ((access.role && roles.includes(access.role)) || (access.customRole && (roles.includes(access.customRole.name) || roles.includes(access.customRole.id)))) return true
    return users.includes(u.id) || (!!u.email && users.some((x) => x.toLowerCase() === u.email.toLowerCase()))
  }
  /** The task as the API returns it, with whether the caller may decide it now. */
  #task(t: TaskRow, access: Access): AutomationTask & { canDecide: boolean; allowAgents: boolean } {
    const { iteration: _i, updatedAt: _u, ...task } = t
    return { ...task, canDecide: t.status === 'open' && this.#mayDecide(access, t) }
  }
  #taskRow(project: Project, access: Access, taskId: string): TaskRow {
    const t = this.store.task(String(taskId ?? ''))
    // Without automations:read only the tasks you may decide exist for you (no probing of other people's tasks).
    if (!t || t.projectId !== project.id || (!can(access, 'automations:read') && !this.#mayDecide(access, t))) {
      throw new SepareError(404, 'not_found', `Task ${taskId} not found`, { hint: 'list_tasks (GET …/tasks?kind=automation_step&mine=1) lists the tasks you may decide' })
    }
    return t
  }

  tasks(ctx: unknown, filter: { status?: AutomationTask['status'][]; mine?: boolean; runId?: string; documentId?: string; limit?: number; cursor?: string } = {}): { tasks: AutomationTask[]; nextCursor?: string; total?: number } {
    const { project, access } = this.#ctx(ctx)
    if (!can(access, 'automations:read') && !filter.mine) throw new SepareError(403, 'forbidden', 'Missing permission: automations:read', { details: { required: 'automations:read' }, hint: 'Pass mine=1 to list the approval tasks you may decide (no permission needed)' })
    for (const st of filter.status ?? []) if (!TASK_STATUSES.includes(st)) throw badRequest(`status must be one of ${TASK_STATUSES.join(', ')}`)
    const limit = filter.limit === undefined ? 50 : Number(filter.limit)
    if (!Number.isInteger(limit) || limit < 0 || limit > 200) throw badRequest('limit must be an integer between 0 and 200 (0 returns only the total)')
    let before: { createdAt: string; id: string } | undefined
    if (filter.cursor) {
      try { const [createdAt, id] = Buffer.from(filter.cursor, 'base64url').toString('utf8').split('|'); if (createdAt && id) before = { createdAt, id } } catch { /* ignored */ }
      if (!before) throw new SepareError(400, 'invalid_cursor', 'cursor is not a value returned by this endpoint')
    }
    // `mine` filters in memory (assignees are JSON): at most 2000 candidates, newest first.
    const base = { projectId: project.id, status: filter.status, runId: filter.runId, documentId: filter.documentId }
    const keep = (rows: TaskRow[]) => (filter.mine ? rows.filter((t) => this.#mayDecide(access, t)) : rows)
    const rows = keep(this.store.tasks({ ...base, limit: filter.mine ? 2000 : limit + 1, before }))
    const total = before ? undefined : filter.mine ? rows.length : limit === 0 ? this.store.tasks({ ...base, limit: 2000 }).length : undefined
    const page = rows.slice(0, limit)
    const last = page[page.length - 1]
    return { tasks: page.map((t) => this.#task(t, access)), ...(rows.length > limit && last ? { nextCursor: Buffer.from(`${last.createdAt}|${last.id}`).toString('base64url') } : {}), ...(total !== undefined ? { total } : {}) }
  }

  getTask(ctx: unknown, taskId: string): AutomationTask {
    const { project, access } = this.#ctx(ctx)
    return this.#task(this.#taskRow(project, access, taskId), access)
  }

  async decide(ctx: unknown, taskId: string, d: TaskDecision): Promise<AutomationTask> {
    const { project, access } = this.#ctx(ctx)
    assertWritable(this.app.admin, project.id)
    const t = this.#taskRow(project, access, taskId)
    if (isAgent(access) && !this.#mayDecide(access, t)) {
      throw new SepareError(403, 'approval_needs_person', `“${t.title}” must be decided by a person`, { details: { taskId: t.id, allowAgents: t.allowAgents },
        hint: t.allowAgents ? 'The credential needs automations:run to decide' : 'Ask an assignee to decide it in the Studio (Inbox › All tasks); the automation can set allowAgents: true on the approval step to let agents decide' })
    }
    if (!this.#mayDecide(access, t)) {
      throw new SepareError(403, 'forbidden', `You are not an assignee of “${t.title}”`, { details: { taskId: t.id, assignees: t.assignees }, hint: 'An assignee, an owner or an admin can decide it' })
    }
    if (t.status !== 'open') throw new SepareError(409, 'task_closed', `The task is already ${t.status}`, { details: { status: t.status, decidedBy: t.decidedBy ?? null, decidedAt: t.decidedAt ?? null }, hint: 'Nothing to do; get_automation_run shows how the run continued' })
    const decision = (d as { decision?: unknown } | null)?.decision
    if (decision !== 'approved' && decision !== 'rejected') throw badRequest('decision must be "approved" or "rejected"')
    const comment = d.comment === undefined || d.comment === null ? null : String(d.comment).slice(0, 4000)
    let input: unknown = d.input ?? null
    if (t.form) {
      const issues = checkJsonSchema(t.form, input ?? {})
      if (issues.length) throw new SepareError(422, 'invalid_input', `The input does not match the task's form: ${issues[0].path} ${issues[0].message}`, { details: issues, hint: 'The task\'s form (a JSON Schema) says what to send in input' })
      input = input ?? {}
    } else input = null
    if (Buffer.byteLength(JSON.stringify(input)) > 64 * 1024) throw new SepareError(413, 'too_large', 'The input is limited to 64 KB', { hint: 'Answer only the fields of the task\'s form' })
    const now = new Date(this.engine.now()).toISOString()
    // Closing the task and waking the run are one transaction: the engine either sees the decision before it
    // suspends the run, or the run is already waiting and wakes now.
    const ok = this.store.transaction(() => {
      if (!this.store.closeTask(t.id, { status: decision, decidedBy: access.author, decidedAt: now, comment, input })) return false
      this.store.wake(t.runId, now)
      return true
    })
    if (!ok) throw new SepareError(409, 'task_closed', 'The task was decided or closed meanwhile', { hint: 'Reload the task' })
    this.#audit(access, project, 'automation.task_decided', t.automationId, { task: t.id, run: t.runId, step: t.stepId, decision })
    this.engine.kick()
    return this.#task(this.store.task(t.id)!, access)
  }
  /** `payload`: the body, or a function that reads it (called once the key matched, so an unreadable body tells a wrong URL nothing). */
  async incoming(projectId: string, id: string, key: string, payload: unknown, req?: SignedRequest): Promise<{ runId: string }> {
    const notFoundHook = () => new SepareError(404, 'not_found', 'Hook not found', { hint: 'Check the URL; a rotated key stops the old URL' })
    const row = this.store.automation(String(projectId ?? ''), String(id ?? ''))
    const given = sha256(String(key ?? ''))
    const stored = row?.hookKeyHash ? Buffer.from(row.hookKeyHash, 'hex') : Buffer.alloc(32)
    const match = timingSafeEqual(given, stored.length === 32 ? stored : Buffer.alloc(32))
    if (!row || !match || !row.enabled || row.activeVersion === null) throw notFoundHook()
    const def = this.#def(row, row.activeVersion)
    const startsRuns = row.triggerType === 'incoming'
    if (!startsRuns && !incomingWaits(def)) throw notFoundHook()
    const project = this.app.project(row.projectId)
    assertWritable(this.app.admin, project.id)
    const body: unknown = typeof payload === 'function' ? payload() : payload
    // TES-589: a signed hook verifies the sender's HMAC of the raw body (after the key matched, so a wrong URL learns nothing).
    const sig = def.trigger.type === 'incoming' ? (def.trigger as { signature?: SignatureConfig }).signature : undefined
    let dedupeKey: string | null = null
    let seen: string | null = null
    if (sig) {
      const secret = row.hookSigningSecret ? unseal(row.hookSigningSecret) : null
      if (!secret) {
        throw new SepareError(401, 'hook_signature_unverifiable', 'This hook requires a signature, but it has no readable signing secret', {
          hint: `A project member sets it: POST /v1/projects/${project.id}/automations/${row.id}/hook-secret (MCP rotate_automation_hook_key { signingSecret: true }), then gives it to the sender`,
        })
      }
      if (!req) throw new SepareError(401, 'hook_signature_missing', 'This hook requires a signed request', { hint: 'POST the raw body with the signature header' })
      const v = verifySignature(sig, secret, req, this.engine.now())
      // The digest the server computed (hashed: no MAC material is stored), so rewriting the header (hex case, padding,
      // extra signatures) does not make a replay look new.
      seen = sha256(v.digest).toString('hex').slice(0, 40)
      dedupeKey = `sig:${seen}`
    }
    if (Buffer.byteLength(JSON.stringify(body ?? null)) > 64 * 1024) throw new SepareError(413, 'too_large', 'Incoming hook bodies are limited to 64 KB', { hint: 'Send ids and let the automation query the rest' })
    if (seen) {
      // TES-589 review: the same signed request counts once (a replay, or the sender's retry of a delivery that arrived).
      // The seen list is its own table, kept HOOK_SEEN_DAYS whatever the run retention, and records requests the trigger
      // filter refused too (they may wake waiting runs); a new signing secret clears it. Marking is atomic, so two
      // copies sent at once cannot both pass.
      const nowMs = this.engine.now()
      this.store.pruneHookSeen(project.id, row.id, new Date(nowMs - HOOK_SEEN_DAYS * 864e5).toISOString())
      if (!this.store.markHookSeen(project.id, row.id, seen, new Date(nowMs).toISOString())) {
        return { runId: this.store.hookSeenRun(project.id, row.id, seen) ?? this.store.runByDedupe(project.id, row.id, dedupeKey!) ?? '', duplicate: true } as { runId: string }
      }
    }
    // 0.10: the hook also resumes this automation's runs waiting for an incoming event (waitFor).
    const hookDs = this.app.dataset(project, def.trigger.dataset)
    const waiting = this.store.waitsOf(project.id).filter((w) => w.eventType === 'incoming' && w.automationId === row.id)
    const resumed = waiting.length ? this.triggers.matchWaits(project, hookDs, waiting, () => [{ scope: { type: 'incoming', body: body ?? null, input: body ?? null, dataset: hookDs.name, at: new Date(this.engine.now()).toISOString() }, summary: 'incoming hook' }]) : 0
    if (!startsRuns) return { runId: '', resumed } as { runId: string }
    const t = def.trigger as { input?: Record<string, unknown> }
    if (t.input) {
      const issues = checkJsonSchema(t.input, body ?? {})
      if (issues.length) throw new SepareError(422, 'invalid_input', `The body does not match the hook's input schema: ${issues[0].path} ${issues[0].message}`, { details: issues, hint: 'Send a JSON body that matches the automation\'s trigger.input (its owner sees it with get_automation)' })
    }
    const ds = this.app.dataset(project, def.trigger.dataset)
    const scope = { type: 'incoming', body: body ?? null, input: body ?? null, dataset: ds.name, at: new Date(this.engine.now()).toISOString() }
    const enq = { project, automation: row, def, version: row.activeVersion, dataset: ds.name, triggerType: 'incoming', summary: sig ? `incoming hook (signed, ${sig.scheme})` : 'incoming hook', scope, startedBy: 'hook', dedupeKey }
    if (def.trigger.filter) {
      if (!evaluateCondition(def.trigger.filter, { trigger: scope, steps: {}, vars: {}, automation: { id: def.id, version: row.activeVersion }, run: { id: '', attempt: 1, dryRun: false, depth: 0 } }, { view: this.app.content.view(ds, 'published'), identity: null }, scope)) {
        if (resumed) return { runId: '', resumed } as { runId: string }
        throw new SepareError(422, 'trigger_filter_false', 'The trigger filter is false for this body; nothing ran', { hint: 'Nothing to do when this body should not start a run; otherwise change the body or the automation\'s trigger.filter' })
      }
    }
    const r = this.engine.enqueue(enq)
    if (!r) {
      const prior = dedupeKey ? this.store.runByDedupe(project.id, row.id, dedupeKey) : null // the same signed request, at the same time
      if (prior) return { runId: prior, duplicate: true } as { runId: string }
      if (seen) this.store.forgetHookSeen(project.id, row.id, seen) // nothing ran: the sender's retry may try again
      throw new SepareError(429, 'automation_queue_full', 'Too many runs are queued for this automation', { hint: 'Send it again later; the queue drains as runs finish' })
    }
    if (seen) this.store.setHookSeenRun(project.id, row.id, seen, r.id)
    return { runId: r.id, ...(resumed ? { resumed } : {}) } as { runId: string }
  }

  // ---------------------------------------------------------------- secrets (HTTP: /v1/projects/:pid/automation-secrets)
  listSecrets(ctx: unknown) {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    return this.secrets.list(project.id)
  }
  /**
   * TES-450: `hosts` (optional) are the hosts the secret may be sent to. With a value they are set by whoever knows the
   * value; without one (changing the hosts of a stored secret) they need project admin, else an editor could send a
   * secret they cannot read to their own server.
   */
  putSecret(ctx: unknown, name: string, value: unknown, hosts?: unknown) {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id)
    const list = hosts === undefined ? undefined : checkSecretHosts(hosts)
    if (value === undefined && list) {
      if (!can(access, 'admin')) throw new SepareError(403, 'forbidden', 'Changing the hosts of a stored secret needs project admin, or the value', { details: { required: ['admin'] }, hint: 'Enter the value again together with the hosts, or ask a project admin' })
      if (!this.secrets.setHosts(project.id, name, list)) throw new SepareError(404, 'not_found', `Secret ${name} not found`, { hint: 'Create it with a value first' })
      this.#audit(access, project, 'automation_secret.updated', name, { name, hosts: list })
      return { name, status: 'updated' as const }
    }
    const r = this.secrets.put(project.id, name, value, access.author, list)
    this.#audit(access, project, `automation_secret.${r}`, name, { name, ...(list ? { hosts: list } : {}) })
    return { name, status: r }
  }
  deleteSecret(ctx: unknown, name: string) {
    const { project, access } = this.#ctx(ctx)
    this.#need(access, 'automations:write')
    assertWritable(this.app.admin, project.id) // TES-450: like putSecret
    if (!this.secrets.remove(project.id, name)) throw new SepareError(404, 'not_found', `Secret ${name} not found`, { hint: 'GET /v1/projects/<project>/automation-secrets lists the secrets' })
    this.#audit(access, project, 'automation_secret.deleted', name, { name })
  }
}

const services = new WeakMap<App, AutomationServiceImpl>()
/** The app's automation service (installs the commit, release and schema hooks on first use). */
export function automations(app: App): AutomationServiceImpl {
  let s = services.get(app)
  if (!s) services.set(app, (s = new AutomationServiceImpl(app)))
  return s
}
