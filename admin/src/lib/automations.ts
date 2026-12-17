// TES-281: automations in the Studio: the HTTP client (src/server/routes/automations.ts, automation-secrets.ts, and in
// 0.10 the approval task and alert routes), query keys and TanStack Query hooks. The wire types are the shared contract
// in src/automations/definition/types.ts.
import { cronWords } from './cron'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { tasksApi } from './tasks' // 0.17 (WS-C): approval steps live in the Tasks queue
import { api } from './api'
import type {
  Automation, AutomationDefinition, AutomationTask, DefinitionDiff, DryRunInput, Run, RunInput, RunStatus, StepTypeMeta, TaskDecision, TriggerTypeMeta, ValidationResult,
} from '@separecms/automations'
import { plural } from './format'
import { sentenceCase } from './labels'
import { TONE_DOT, type Tone } from '@/lib/tone'
import { fullDate } from '@/lib/time'

export type {
  Automation, AutomationDefinition, AutomationSettings, AutomationTask, DefinitionChange, DryRunInput, Expr, FieldChange, Run, RunInput, RunStatus, SecretRef, SideEffect, Step, StepRun,
  StepStatus, StepTypeMeta, TaskDecision, Trigger, TriggerType, TriggerTypeMeta, ValidationIssue, ValidationResult, Value,
} from '@separecms/automations'

export interface AutomationVersion { version: number; savedBy: string; savedAt: string; definition: AutomationDefinition; /** TES-774: "From the template …", "Restored from version n" */ note?: string | null }
/** TES-774: one parameter of a template, with this project's options and default (src/automations/templates.ts). */
export interface TemplateParam {
  name: string; title: string; description?: string
  kind: 'type' | 'formType' | 'field' | 'emails' | 'role' | 'duration' | 'locale' | 'locales' | 'secret' | 'text'
  value: unknown; options?: { value: string; label: string }[]; of?: string
}
/** TES-774: a template (a workflow recipe that makes an automation; "team" ones also add AI agents). */
export interface AutomationTemplate {
  id: string; title: string; description: string; steps: string[]; kind: 'automation' | 'team'; category?: string
  modules: string[]; available: boolean; missingModules?: string[]
  agents: { slug: string; name: string; role: string; description: string; exists: boolean }[]
  automation: { id: string; title: string; exists: boolean } | null
  params?: TemplateParam[]
}
export interface TemplateResult {
  installed: boolean; dryRun?: boolean
  automation: { id: string; title: string; status: 'created' | 'exists'; enabled: false } | null
  definition?: AutomationDefinition; validation?: ValidationResult; next: string[]; test?: Run; params?: TemplateParam[]
}
export interface RestoreResult extends DefinitionDiff { restored: boolean; from: number; dryRun?: boolean; draftVersion?: number; automation?: AutomationRecord }
/** `hint`: the last characters of a long value, so people can tell secrets apart. */
export interface SecretInfo { name: string; hint?: string | null; /** TES-450: the hosts it may be sent to (besides its own URL's host) */ hosts?: string[]; createdAt?: string; updatedAt?: string; usedBy?: string[] }
/** What the engine adds to a stored automation: the run-as credential, the next schedule fire and the incoming hook. */
export interface AutomationExtras {
  runAs?: string | null
  nextFireAt?: string | null
  /** url has ":key" in place of the key, except in the enable() answer that created the key (then `key` is set, once). */
  incoming?: { url: string; key?: string; /** TES-589: once, on the enable that created it */ signingSecret?: string; /** TES-589: a signed trigger: never the secret */ signature?: { scheme: string; header: string; secretSet: boolean } }
  /** 0.10 failure alert state (WS-K): open on the N-th failed run in a row, acknowledged by a person, resolved by a success. */
  alert?: AutomationAlert | null
}
export type AutomationRecord = Automation & AutomationExtras
export interface AutomationAlert {
  state: 'open' | 'acknowledged' | 'resolved'
  since: string
  failures: number
  acknowledgedBy?: string | null
  acknowledgedAt?: string | null
  /** The last failure and its run. */
  error?: { code?: string; message: string } | null
  lastRunId?: string | null
  lastFailureAt?: string | null
}
/** GET …/automation-alerts rows: the alert plus the automation it belongs to. */
export type AlertRow = AutomationAlert & { automationId: string; title?: string }
export type TaskStatus = AutomationTask['status']
/** What the task API adds to the contract's AutomationTask (WS-F): whether the caller may decide, and the step's allowAgents. */
export type TaskRecord = AutomationTask & { canDecide?: boolean; allowAgents?: boolean }
export interface TaskFilter { status?: TaskStatus[]; mine?: boolean; runId?: string; /** TES-301: server-side filter */ documentId?: string; limit?: number; cursor?: string }
export interface TaskPage { tasks: TaskRecord[]; nextCursor?: string; total?: number }
/** What a plugin step's meta may carry about its plugin (WS-K); the palette groups plugin steps under this title. */
export type PluginStepMeta = StepTypeMeta & { plugin?: string | { name: string; title?: string }; pluginTitle?: string }
/** TES-364: page / pageSize / sort / order page the list (the answer then has `total`). */
export interface RunFilter { status?: RunStatus[]; documentId?: string; page?: number; pageSize?: number; sort?: string; order?: 'asc' | 'desc' }
export interface RunPage { runs: Run[]; total?: number }

/** Lists come back either bare or in an envelope ({ automations: [...] }); accept both. */
const list = <T>(key: string) => (r: unknown): T[] => (Array.isArray(r) ? r as T[] : ((r as Record<string, T[]> | null)?.[key] ?? []))
/** Single records may be wrapped too ({ automation: {...} }). */
const one = <T>(key: string) => (r: unknown): T => ((r && typeof r === 'object' && key in (r as object)) ? (r as Record<string, T>)[key] : r as T)
const enc = encodeURIComponent

function realAutomationsApi(pid: string) {
  const base = `/v1/projects/${pid}/automations`
  const runs = `/v1/projects/${pid}/automation-runs`
  const secrets = `/v1/projects/${pid}/automation-secrets`
  const alerts = `/v1/projects/${pid}/automation-alerts`
  const runQuery = (f: RunFilter = {}) => ({ status: f.status?.join(','), documentId: f.documentId, page: f.page, pageSize: f.pageSize, sort: f.sort, order: f.order })
  return {
    list: () => api(base).then(list<AutomationRecord>('automations')),
    get: (id: string) => api(`${base}/${enc(id)}`).then(one<AutomationRecord>('automation')),
    save: (definition: AutomationDefinition, opts: { ifVersion?: number; dryRun?: boolean } = {}) =>
      api(`${base}/${enc(definition.id)}`, { method: 'PUT', body: { definition, ...opts } }).then(one<AutomationRecord>('automation')),
    remove: (id: string) => api(`${base}/${enc(id)}`, { method: 'DELETE' }),
    enable: (id: string, version?: number) => api(`${base}/${enc(id)}`, { method: 'PATCH', body: { enabled: true, ...(version ? { version } : {}) } }).then(one<AutomationRecord>('automation')),
    disable: (id: string) => api(`${base}/${enc(id)}`, { method: 'PATCH', body: { enabled: false } }).then(one<AutomationRecord>('automation')),
    /** A new incoming-hook key; the URL with the key comes back once and the old URL stops working. */
    rotateHookKey: (id: string) => api<{ incoming: { url: string; key: string } }>(`${base}/${enc(id)}/hook-key`, { method: 'POST', body: {} }).then((r) => r.incoming),
    /** TES-589: the signing secret of a signed incoming trigger: the sender's (secret) or a new one; returned once. */
    setHookSecret: (id: string, secret?: string) => api<{ signing: { secretSet: boolean; secret?: string; scheme: string | null; header: string | null } }>(`${base}/${enc(id)}/hook-secret`, { method: 'POST', body: secret ? { secret } : {} }).then((r) => r.signing),
    versions: (id: string) => api(`${base}/${enc(id)}/versions`).then(list<AutomationVersion>('versions')),
    // TES-774: rollback (a new draft version) and templates. The readable diff is @separecms/automation-diff, as on the server.
    restore: (id: string, version: number, opts: { dryRun?: boolean; ifVersion?: number } = {}) =>
      api<RestoreResult>(`${base}/${enc(id)}/versions/${version}/restore`, { method: 'POST', body: opts }),
    templates: () => api(`${base}/templates`).then(list<AutomationTemplate>('templates')),
    fromTemplate: (tid: string, body: { params?: Record<string, unknown>; id?: string; title?: string; dryRun?: boolean; test?: DryRunInput }) =>
      api<TemplateResult>(`${base}/templates/${enc(tid)}`, { method: 'POST', body }),
    validate: (definition: AutomationDefinition) => api<ValidationResult>(`${base}/validate`, { method: 'POST', body: { definition } }),
    stepTypes: () => api(`${base}/step-types`).then(list<StepTypeMeta>('stepTypes')),
    triggerTypes: () => api(`${base}/trigger-types`).then(list<TriggerTypeMeta>('triggerTypes')),
    /** Dry run of an unsaved definition (what the builder shows), or of the saved draft by id. */
    dryRun: (definition: AutomationDefinition, input: DryRunInput) => api(`${base}/dry-run`, { method: 'POST', body: { definition, ...input } }).then(one<Run>('run')),
    dryRunSaved: (id: string, input: DryRunInput) => api(`${base}/dry-run`, { method: 'POST', body: { id, ...input } }).then(one<Run>('run')),
    run: (id: string, input: RunInput) => api(`${base}/${enc(id)}/run`, { method: 'POST', body: input }).then(one<Run>('run')),
    runs: (id: string, f?: RunFilter) => api<RunPage>(runs, { query: { ...runQuery(f), automationId: id } }).then((r): RunPage => ({ runs: list<Run>('runs')(r), total: (r as RunPage)?.total })),
    allRuns: (f?: RunFilter) => api<RunPage>(runs, { query: runQuery(f) }).then((r): RunPage => ({ runs: list<Run>('runs')(r), total: (r as RunPage)?.total })),
    getRun: (runId: string) => api(`${runs}/${enc(runId)}`).then(one<Run>('run')),
    retry: (runId: string, fromStep?: string) => api(`${runs}/${enc(runId)}/retry`, { method: 'POST', body: fromStep ? { fromStep } : {} }).then(one<Run>('run')),
    cancel: (runId: string) => api(`${runs}/${enc(runId)}/cancel`, { method: 'POST', body: {} }).then(one<Run>('run')),
    secrets: () => api(secrets).then(list<SecretInfo>('secrets')),
    putSecret: (name: string, value: string | undefined, hosts?: string[]) => api(`${secrets}/${enc(name)}`, { method: 'PUT', body: { ...(value ? { value } : {}), ...(hosts ? { hosts } : {}) } }),
    deleteSecret: (name: string) => api(`${secrets}/${enc(name)}`, { method: 'DELETE' }),
    // 0.17: approval steps are tasks of the Tasks queue (kind automation_step, ids step:<taskId>); an assignee needs no
    // automations:* permission to list and decide their own tasks.
    tasks: (f: TaskFilter = {}) => {
      const st = f.status ?? []
      const view = !st.length ? 'all' : st.every((x) => x === 'open') ? 'open' : st.includes('open') ? 'all' : 'closed'
      return tasksApi(pid).list({ kind: ['automation_step'], status: view, mine: f.mine, documentId: f.documentId, limit: 500 }).then((r): TaskPage => {
        const rows = r.tasks.map((t) => t.details as unknown as TaskRecord).filter((t) => (!st.length || st.includes(t.status)) && (!f.runId || t.runId === f.runId))
        return { tasks: f.limit !== undefined ? rows.slice(0, f.limit) : rows, total: rows.length }
      })
    },
    /** The badge count: open tasks of every kind the caller may decide. */
    openTaskCount: () => tasksApi(pid).list({ status: 'open', limit: 500 }).then((r) => r.tasks.filter((t) => t.canDecide).length),
    getTask: (taskId: string) => tasksApi(pid).get(`step:${taskId}`).then((t) => t.details as unknown as TaskRecord),
    decide: (taskId: string, decision: TaskDecision) => tasksApi(pid).decide(`step:${taskId}`, decision.decision === 'approved' ? 'approve' : 'reject', { ...(decision.comment !== undefined ? { comment: decision.comment } : {}), ...(decision.input !== undefined ? { input: decision.input } : {}) })
      .then((t) => t.details as unknown as AutomationTask),
    // 0.10 failure alerts (WS-K).
    alerts: (state?: AutomationAlert['state']) => api(alerts, { query: { state } }).then(list<AlertRow>('alerts')),
    acknowledgeAlert: (automationId: string) => api(`${alerts}/${enc(automationId)}/acknowledge`, { method: 'POST', body: {} }),
  }
}
export type AutomationsApi = ReturnType<typeof realAutomationsApi>

const cache = new Map<string, AutomationsApi>()
export function automationsApi(pid: string): AutomationsApi {
  let a = cache.get(pid)
  if (!a) cache.set(pid, (a = realAutomationsApi(pid)))
  return a
}

// ---------------------------------------------------------------- query keys and hooks

export const autoKeys = {
  all: (pid: string) => ['automations', pid] as const,
  list: (pid: string) => ['automations', pid, 'list'] as const,
  one: (pid: string, id: string) => ['automations', pid, 'one', id] as const,
  versions: (pid: string, id: string) => ['automations', pid, 'versions', id] as const,
  templates: (pid: string) => ['automations', pid, 'templates'] as const,
  stepTypes: (pid: string) => ['automations', pid, 'step-types'] as const,
  triggerTypes: (pid: string) => ['automations', pid, 'trigger-types'] as const,
  secrets: (pid: string) => ['automations', pid, 'secrets'] as const,
  runs: (pid: string, id: string | null, f?: RunFilter) => ['automations', pid, 'runs', id ?? '*', f ?? {}] as const,
  run: (pid: string, runId: string) => ['automations', pid, 'run', runId] as const,
  tasks: (pid: string, f?: TaskFilter) => ['automations', pid, 'tasks', f ?? {}] as const,
  task: (pid: string, taskId: string) => ['automations', pid, 'task', taskId] as const,
  taskCount: (pid: string) => ['automations', pid, 'task-count'] as const,
  alerts: (pid: string) => ['automations', pid, 'alerts'] as const,
}
export const invalidateAutomations = (qc: QueryClient, pid: string) => qc.invalidateQueries({ queryKey: autoKeys.all(pid) })

export const ACTIVE_RUN: RunStatus[] = ['queued', 'running', 'waiting']
export const isActive = (s?: RunStatus) => !!s && ACTIVE_RUN.includes(s)
/** Poll every 1.5 s while a run is open and active (run updates are polled, not pushed). */
export const RUN_POLL_MS = 1500

export const useAutomations = (pid: string, enabled = true) =>
  useQuery({ queryKey: autoKeys.list(pid), queryFn: () => automationsApi(pid).list(), enabled, staleTime: 10_000 })
export const useAutomation = (pid: string, id: string) =>
  useQuery({ queryKey: autoKeys.one(pid, id), queryFn: () => automationsApi(pid).get(id), retry: (n, e: any) => e?.status !== 404 && n < 2 })
export const useStepTypes = (pid: string) =>
  useQuery({ queryKey: autoKeys.stepTypes(pid), queryFn: () => automationsApi(pid).stepTypes(), staleTime: 5 * 60_000 })
export const useTriggerTypes = (pid: string) =>
  useQuery({ queryKey: autoKeys.triggerTypes(pid), queryFn: () => automationsApi(pid).triggerTypes(), staleTime: 5 * 60_000 })
export const useVersions = (pid: string, id: string, enabled = true) =>
  useQuery({ queryKey: autoKeys.versions(pid, id), queryFn: () => automationsApi(pid).versions(id), enabled })
export const useTemplates = (pid: string, enabled = true) =>
  useQuery({ queryKey: autoKeys.templates(pid), queryFn: () => automationsApi(pid).templates(), enabled, retry: false })
export const useSecrets = (pid: string, enabled = true) =>
  useQuery({ queryKey: autoKeys.secrets(pid), queryFn: () => automationsApi(pid).secrets(), enabled })
/** Run history of one automation (id) or of the project (null); refreshes while any listed run is active. */
export const useRuns = (pid: string, id: string | null, f: RunFilter = {}) =>
  useQuery({
    queryKey: autoKeys.runs(pid, id, f), queryFn: () => (id ? automationsApi(pid).runs(id, f) : automationsApi(pid).allRuns(f)), placeholderData: (prev) => prev,
    refetchInterval: (q) => (q.state.data?.runs.some((r) => isActive(r.status)) ? RUN_POLL_MS * 2 : false),
  })
/** Open tasks badge: every 60 s and when the window regains focus. A server without the task API (before 0.10) answers
 *  404; the count is then 0 and polling stops, so the sidebar entry stays hidden for people without automations:read. */
export const TASK_POLL_MS = 60_000
export const useOpenTaskCount = (pid: string, enabled = true) =>
  useQuery({
    queryKey: autoKeys.taskCount(pid), queryFn: () => automationsApi(pid).openTaskCount().catch((e) => { if (e?.status === 404) return 0; throw e }),
    enabled, refetchInterval: TASK_POLL_MS, refetchOnWindowFocus: true, staleTime: 15_000, retry: false,
  })
export const useTasks = (pid: string, f: TaskFilter, enabled = true) =>
  useQuery({ queryKey: autoKeys.tasks(pid, f), queryFn: () => automationsApi(pid).tasks(f), enabled, refetchInterval: TASK_POLL_MS, refetchOnWindowFocus: true, retry: (n, e: any) => e?.status !== 404 && e?.status !== 403 && n < 2 })
export const useTask = (pid: string, taskId: string | null | undefined) =>
  useQuery({ queryKey: autoKeys.task(pid, taskId ?? ''), queryFn: () => automationsApi(pid).getTask(taskId!), enabled: !!taskId, retry: (n, e: any) => e?.status !== 404 && e?.status !== 403 && n < 2 })
/** Refreshes everything a decision changes: task lists, the badge, the run it resumes. */
export const invalidateTasks = (qc: QueryClient, pid: string) => qc.invalidateQueries({ queryKey: autoKeys.all(pid) })

export const useRun = (pid: string, runId: string | null) =>
  useQuery({
    queryKey: autoKeys.run(pid, runId ?? ''), queryFn: () => automationsApi(pid).getRun(runId!), enabled: !!runId,
    refetchInterval: (q) => (isActive(q.state.data?.status) ? RUN_POLL_MS : false),
  })

// ---------------------------------------------------------------- presentation helpers (shared by list, builder, editor)

export const RUN_STATUS: Record<RunStatus, { label: string; tone: Tone; dot: string }> = {
  queued: { label: 'Queued', tone: 'plain', dot: TONE_DOT.plain },
  running: { label: 'Running', tone: 'info', dot: `${TONE_DOT.info} animate-pulse motion-reduce:animate-none` },
  waiting: { label: 'Waiting', tone: 'violet', dot: TONE_DOT.violet },
  succeeded: { label: 'Succeeded', tone: 'ok', dot: TONE_DOT.ok },
  failed: { label: 'Failed', tone: 'bad', dot: TONE_DOT.bad },
  cancelled: { label: 'Cancelled', tone: 'muted', dot: TONE_DOT.muted },
  timed_out: { label: 'Timed out', tone: 'warn', dot: TONE_DOT.warn },
}

/** The cron expression of a schedule trigger, for the title of its summary in words. */
export const triggerCron = (t: AutomationDefinition['trigger'] | undefined): string | undefined => (t?.type === 'schedule' && t.cron ? t.cron : undefined)

/** The schema's type and field titles a trigger's summary reads. */
export type LabelSchema = { types?: { name: string; title?: string; fields?: { name: string; title?: string }[] }[] }

/** One line describing a trigger, for lists and the trigger node. */
export function summarizeTrigger(t: AutomationDefinition['trigger'] | undefined, title?: string, /** TES-820: type and field titles instead of their names. */ schema?: LabelSchema): string {
  if (!t) return 'No trigger'
  const typeTitle = (name: string) => schema?.types?.find((x) => x.name === name)?.title || sentenceCase(name)
  const fieldTitle = (type: string, name: string) => schema?.types?.find((x) => x.name === type)?.fields?.find((f) => f.name === name)?.title || sentenceCase(name).toLowerCase()
  const types = 'types' in t && t.types?.length ? t.types.map(typeTitle).join(', ') : 'any type'
  const form = 'form' in t && t.form ? typeTitle(t.form) : ''
  switch (t.type) {
    case 'content.changed': return `When ${types === 'any type' ? 'a document' : types} is ${(t.events?.length ? t.events : ['published']).map((e) => (e === 'updated' ? 'changed' : e)).join(' or ')}`
    case 'content.matches': return `When ${types} starts to match ${typeof t.condition === 'string' ? t.condition || '…' : 'the rules'}`
    case 'schedule': return t.cron ? `${cronWords(t.cron) ?? `On schedule ${t.cron}`}${t.timezone ? ` (${t.timezone})` : ''}` : t.everyMinutes ? `Every ${plural(t.everyMinutes, 'minute')}` : 'On a schedule'
    case 'date.relative': return `${offsetWords(t.offset)} ${t.field ? `the ${fieldTitle(t.types?.[0] ?? '', t.field)} of ${types}` : `a date of ${types}`}`
    case 'form.submitted': return form ? `When form “${form}” is submitted` : 'When a form is submitted'
    case 'submission.status': return `When a submission${form ? ` of “${form}”` : ''} moves${t.to?.length ? ` to ${t.to.map((x) => sentenceCase(x).toLowerCase()).join(' or ')}` : ''}`
    case 'submission.assigned': return `When a submission${form ? ` of “${form}”` : ''} is assigned${t.assignees?.length ? ` to ${t.assignees.length === 1 ? 'one person' : `${t.assignees.length} people`}` : ''}`
    case 'release.published': return 'When a release is published'
    case 'asset.uploaded': return 'When a file is uploaded'
    case 'schema.changed': return 'When the schema changes'
    case 'manual': return `When someone clicks Run${t.on?.includes('document') ? ` on a ${types === 'any type' ? '' : `${types} `}document` : ''}`
    case 'incoming': return 'When another app sends data'
    case 'mcp': return 'When an AI agent asks for it'
    default: return title ?? (t as { type: string }).type
  }
}

/** "1 day before", "2 hours after", "On" (P0D), for a date trigger's offset. */
function offsetWords(offset: string | undefined): string {
  if (!offset) return 'On'
  const before = offset.startsWith('-')
  const d = parseDuration(before ? offset.slice(1) : offset)
  if (!d) return `${offset} from`
  if (d.n === 0) return 'On'
  return `${durationText(before ? offset.slice(1) : offset)} ${before ? 'before' : 'after'}`
}

/** Manual automations offered in the document editor for a type (on: ['document']). */
export function documentAutomations(list: Automation[] | undefined, type: string): Automation[] {
  return (list ?? []).filter((a) => {
    const t = a.draft?.trigger
    return a.enabled && t?.type === 'manual' && t.on?.includes('document') && (!t.types?.length || t.types.includes(type))
  })
}

/**
 * TES-491: manual automations the ⌘K palette offers: enabled, and started without a document (trigger.on lists
 * "automation", or no place at all). Document-only ones stay in the editor's menu.
 */
export function paletteAutomations(list: Automation[] | undefined): Automation[] {
  return (list ?? []).filter((a) => {
    const t = a.draft?.trigger
    return a.enabled && t?.type === 'manual' && (!t.on?.length || t.on.includes('automation'))
  })
}

export const durationLabel = (ms?: number | null) => ms == null ? '' : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`
export const runDuration = (r: Pick<Run, 'startedAt' | 'finishedAt'>) => r.finishedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : null

// ---------------------------------------------------------------- 0.10: waits, tasks, alerts, plugin steps

/** The trigger types a waitFor step can wait for. */
export const WAIT_EVENT_TYPES = ['content.changed', 'content.matches', 'form.submitted', 'submission.status', 'incoming', 'release.published'] as const

/** "Waiting for approval: <title>" / "Waiting for <event> until <time>" / the engine's reason, for a waiting run. */
export function waitingSummary(run: Pick<Run, 'waiting'>, opts: { taskTitle?: string; eventTitle?: string } = {}): string | null {
  const w = run.waiting
  if (!w) return null
  if (w.kind === 'approval') return `Waiting for approval${opts.taskTitle ? `: ${opts.taskTitle}` : ''}`
  if (w.kind === 'event') return `Waiting for ${opts.eventTitle ? opts.eventTitle.charAt(0).toLowerCase() + opts.eventTitle.slice(1) : 'an event'}${w.until ? ` until ${fullDate(w.until)}` : ''}`
  return w.reason || 'Waiting'
}

/** The plugin a step type belongs to: `plugin:<name>/<step>`, with the title the meta or the plugins list gives. */
export function pluginOf(meta: Pick<PluginStepMeta, 'type' | 'plugin' | 'pluginTitle'>): { name: string; title?: string } | null {
  const m = /^plugin:([^/]+)\//.exec(meta.type)
  if (!m) return null
  const p = meta.plugin
  const title = meta.pluginTitle ?? (p && typeof p === 'object' ? p.title : undefined)
  return { name: m[1], title }
}

export const TASK_STATUS: Record<TaskStatus, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'violet' },
  approved: { label: 'Approved', tone: 'ok' },
  rejected: { label: 'Rejected', tone: 'bad' },
  expired: { label: 'Expired', tone: 'warn' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
}

/** ISO 8601 durations as the forms edit them: a number and one unit (P7D, PT2H, PT30M). */
export type DurationUnit = 'M' | 'H' | 'D' | 'W'
export function parseDuration(v: unknown): { n: number; unit: DurationUnit } | null {
  if (typeof v !== 'string') return null
  const m = /^P(?:(\d+)W|(\d+)D|T(\d+)H|T(\d+)M)$/.exec(v)
  if (!m) return null
  if (m[1]) return { n: Number(m[1]), unit: 'W' }
  if (m[2]) return { n: Number(m[2]), unit: 'D' }
  if (m[3]) return { n: Number(m[3]), unit: 'H' }
  return { n: Number(m[4]), unit: 'M' }
}
export const formatDuration = (n: number, unit: DurationUnit) => (unit === 'H' || unit === 'M' ? `PT${n}${unit}` : `P${n}${unit}`)
export function durationText(v: unknown): string {
  const d = parseDuration(v)
  if (!d) return typeof v === 'string' ? v : ''
  const w = { M: 'minute', H: 'hour', D: 'day', W: 'week' }[d.unit]
  return `${d.n} ${w}${d.n === 1 ? '' : 's'}`
}

/** TES-857: a run's stored trigger summary ("published post hello-world") in words for the Studio ("Blog post
 *  published"); the stored text stays as it is for agents and in the tooltip. */
export function runTriggerWords(summary: string, schema: LabelSchema): string {
  const title = (t: string) => schema.types?.find((x) => x.name === t)?.title
  let m = /^(published|created|updated|deleted|unpublished|matched|unmatched) (\S+) \S+$/.exec(summary)
  if (m && title(m[2])) return `${title(m[2])} ${m[1] === 'updated' ? 'changed' : m[1]}`
  m = /^submission (\S+) \S+$/.exec(summary)
  if (m) return `${title(m[1]) ?? 'Form'} submitted`
  m = /^(\S+) \S+: (.+) → (.+)$/.exec(summary)
  if (m && title(m[1])) return `${title(m[1])}: ${m[2]} → ${m[3]}`
  m = /^(\S+) \S+ assigned to (.+)$/.exec(summary)
  if (m && title(m[1])) return `${title(m[1])} assigned`
  if (/^schedule /.test(summary)) return 'On schedule'
  m = /^(manual|agent) run by (.+)$/.exec(summary)
  if (m) return m[1] === 'agent' ? `Asked by ${m[2]}` : `Run by ${m[2]}`
  if (/^uploaded /.test(summary)) return 'File uploaded'
  return summary
}
