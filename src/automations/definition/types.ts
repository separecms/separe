// TES-281 automations: the shared contract between workstreams E (engine), M (definition + agent surface) and
// S (Studio). Written by the lead before the workstreams start.
// Design: internal/automations.md. Every value in a step's `with` is literal JSON or an expression object.
import type { DefinitionDiff } from './diff.ts' // TES-774
import type { AutomationCondition } from './values.ts' // TES-857
export type { DefinitionChange, DefinitionDiff, FieldChange } from './diff.ts'

/** A GROQ-lite expression evaluated against the run scope ($trigger, $steps, $vars, $automation, $run, $identity). */
export interface Expr { expr: string }
/** A reference to an encrypted project secret; resolved only inside the runner, never logged or returned. */
export interface SecretRef { secret: string }
export type Value = null | boolean | number | string | Value[] | { [k: string]: Value } | Expr | SecretRef
/**
 * TES-857: a condition: rules `{ field, op, value }` in all / any / not groups (the Studio's condition builder; `field`
 * is an expression, `value` may hold `{{ … }}` placeholders), or GROQ text for power users and agents.
 */
export type Condition = string | AutomationCondition
export type { AutomationCondition, ConditionRule, AutomationConditionOp, Recipients } from './values.ts'

// ------------------------------------------------------------------ triggers

export type TriggerType =
  | 'content.changed' | 'content.matches' | 'schedule' | 'date.relative' | 'form.submitted' | 'submission.status' | 'submission.assigned'
  | 'release.published' | 'asset.uploaded' | 'schema.changed' | 'manual' | 'incoming' | 'mcp'

export interface TriggerBase {
  type: TriggerType
  /** Dataset the trigger listens to; defaults to the project's default dataset. */
  dataset?: string
  /** Condition on the trigger scope ($trigger.*); the run starts only when it is true. */
  filter?: Condition
}
export interface ContentChangedTrigger extends TriggerBase {
  type: 'content.changed'
  /** Default ['published']. 'created'|'updated' apply to drafts when perspective is 'drafts'. */
  events?: ('created' | 'updated' | 'published' | 'unpublished' | 'deleted')[]
  types?: string[]
  perspective?: 'published' | 'drafts'
  /** Ignore writes made by this automation (default true). */
  ignoreOwnWrites?: boolean
}
export interface ContentMatchesTrigger extends TriggerBase {
  type: 'content.matches'
  /** Condition on the document (its own fields); fires once when a document starts matching (edge-triggered). */
  condition: Condition
  types?: string[]
  /** Also fire when a document stops matching. */
  onExit?: boolean
  /** Cancel this automation's waiting runs for the document when it stops matching. */
  cancelOnExit?: boolean
}
export interface ScheduleTrigger extends TriggerBase { type: 'schedule'; cron?: string; everyMinutes?: number; timezone?: string }
export interface DateRelativeTrigger extends TriggerBase {
  type: 'date.relative'
  types: string[]
  /** Path of a date/datetime field, e.g. "eventDate" or "publishedAt". */
  field: string
  /** ISO-8601 duration, negative = before: "-P1D", "PT2H". */
  offset: string
  condition?: Condition
  timezone?: string
}
export interface FormSubmittedTrigger extends TriggerBase { type: 'form.submitted'; form?: string }
export interface SubmissionStatusTrigger extends TriggerBase { type: 'submission.status'; form?: string; to?: string[] }
/** TES-486: a submission gets an assignee (`assignees` limits it to these user ids). */
export interface SubmissionAssignedTrigger extends TriggerBase { type: 'submission.assigned'; form?: string; assignees?: string[] }
export interface EventTrigger extends TriggerBase { type: 'release.published' | 'asset.uploaded' | 'schema.changed' }
export interface ManualTrigger extends TriggerBase {
  type: 'manual'
  /** Where the Studio offers the button. */
  on?: ('document' | 'selection' | 'automation')[]
  types?: string[]
  /** JSON Schema of extra input asked from the user. */
  input?: Record<string, unknown>
}
export interface IncomingTrigger extends TriggerBase { type: 'incoming'; input?: Record<string, unknown> }
export interface McpTrigger extends TriggerBase { type: 'mcp'; input?: Record<string, unknown>; description?: string }
export type Trigger =
  | ContentChangedTrigger | ContentMatchesTrigger | ScheduleTrigger | DateRelativeTrigger | FormSubmittedTrigger
  | SubmissionStatusTrigger | SubmissionAssignedTrigger | EventTrigger | ManualTrigger | IncomingTrigger | McpTrigger

// ------------------------------------------------------------------ steps

export interface StepBase {
  /** Unique within the automation: ^[a-zA-Z][a-zA-Z0-9_]{0,63}$. Referenced as $steps.<id>. */
  id: string
  /** A registered step type, e.g. "content.patch", "if", "http.request", "plugin:<plugin>/<step>". */
  type: string
  title?: string
  with?: Record<string, Value>
  /** Next step id after this one (default: the next step in the same list). null ends the branch. */
  next?: string | null
  retry?: { attempts?: number; backoffSeconds?: number }
  timeoutSeconds?: number
  /** Overrides settings.onError for this step. "goto:<stepId>" jumps to a handler step. */
  onError?: 'stop' | 'continue' | `goto:${string}`
  disabled?: boolean
}
/** `if`: then/else are lists of step ids that run as a branch. */
export interface IfStep extends StepBase { type: 'if'; then?: string[]; else?: string[] }
/** `switch`: with.value is compared to each case key; `default` when none match. */
export interface SwitchStep extends StepBase { type: 'switch'; cases: Record<string, string[]>; default?: string[] }
/** `forEach`: with.items (array expr or query), body runs per item as $item; with.concurrency 1–10 (0.10, default 1). */
export interface ForEachStep extends StepBase { type: 'forEach'; body: string[] }
/** `parallel` (0.10): each entry of `branches` is a list of step ids; all branches run, the step ends when all have
 *  ended (output `{ branches: [{ status, error? }] }`). A failed branch fails the step unless onError says otherwise. */
export interface ParallelStep extends StepBase { type: 'parallel'; branches: string[][] }
export type Step = StepBase | IfStep | SwitchStep | ForEachStep | ParallelStep

// ------------------------------------------------------------------ automation

export interface AutomationSettings {
  /** Max runs of this automation at the same time (default 5). */
  concurrency?: number
  /** Whole-run timeout (default 3600, max 86400 plus waits). */
  timeoutSeconds?: number
  onError?: 'stop' | 'continue'
  /** Keep run logs this many days (default 30). */
  keepRunsDays?: number
  /** 0.10: tell people when runs fail. Sent once per failing streak (again after a success), never for dry runs. */
  alerts?: {
    /** Alert after this many failed runs in a row (default 1). */
    afterFailures?: number
    /** Project members with these roles or user ids get a Studio notification and an email. */
    notify?: { roles?: string[]; users?: string[]; email?: boolean }
    /** A webhook (secret-signed like the project's webhooks) receives { automation, run, error }. */
    webhook?: string
  }
}
export interface AutomationDefinition {
  /** ^[a-z0-9][a-z0-9-]{0,63}$ */
  id: string
  title: string
  description?: string
  trigger: Trigger
  steps: Step[]
  settings?: AutomationSettings
  /** Run-as: an agent credential id of this project. Absent = a credential created on first enable with the
   *  saver's permissions intersected with what the steps need (never more than the saver has). */
  runAs?: { credential?: string }
  /** Canvas layout only; ignored by the engine. */
  ui?: { positions?: Record<string, [number, number]>; notes?: { id: string; text: string; at: [number, number] }[] }
}

/** Stored record (GET). The definition is the draft; `active` is the enabled version, if any. */
export interface Automation {
  id: string
  projectId: string
  title: string
  enabled: boolean
  draft: AutomationDefinition
  draftVersion: number
  activeVersion: number | null
  /** True when the draft differs from the active version. */
  hasChanges: boolean
  /** Set when enabling needs a human (external or destructive steps under an agent credential policy). */
  approval?: { state: 'pending' | 'approved' | 'rejected'; requestedBy: string; at: string } | null
  lastRun?: { id: string; status: RunStatus; startedAt: string } | null
  stats?: { runs24h: number; failed24h: number }
  /**
   * TES-450: set when Separe paused the automation because the person who enabled it was removed from the project or
   * lost a permission its steps need. It stays disabled until a project admin enables it again (confirming run-as).
   */
  paused?: { code: string; message: string; at: string } | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

// ------------------------------------------------------------------ step type registry (metadata)

export type SideEffect = 'none' | 'content' | 'external'
/** TES-857: where the Studio's step catalogue lists a step type, by what a person wants to do. */
export type StepCategory = 'notify' | 'content' | 'flow' | 'ai' | 'connect' | 'advanced'
/** TES-857: where the trigger picker lists a trigger type. */
export type TriggerCategory = 'content' | 'forms' | 'time' | 'other'
export interface StepTypeMeta {
  type: string
  group: 'logic' | 'content' | 'ai' | 'people' | 'outbound' | 'plugin'
  /** In plain words, as the Studio's catalogue shows it ("Send an email"). */
  title: string
  /** TES-857: one sentence for people: what it does (the description is for agents). */
  summary?: string
  /** TES-857: the catalogue section (default: connect for plugin steps, advanced otherwise). */
  category?: StepCategory
  /** Agent-readable: what it does, when to use it, what it returns. */
  description: string
  sideEffect: SideEffect
  /** JSON Schema of `with` (values may also be Expr/SecretRef; the schema marks which fields accept secrets). */
  withSchema: Record<string, unknown>
  /** JSON Schema of the step output ($steps.<id>). */
  outputSchema: Record<string, unknown>
  /** Permissions the run-as credential needs for this step. */
  needs: string[]
  /** What a dry run does: 'run' (no side effects), 'simulate' (content dry run), 'skip' (external, mocked output). */
  dryRun: 'run' | 'simulate' | 'skip'
  /** Branch fields the step type uses (then/else/cases/default/body). */
  branches?: string[]
}
export interface TriggerTypeMeta {
  type: TriggerType
  /** In plain words, completing "When …" ("A form is submitted"). */
  title: string
  /** TES-857: one sentence for people. */
  summary?: string
  /** TES-857: the trigger picker's section. */
  category?: TriggerCategory
  description: string
  /** JSON Schema of the trigger object. */
  schema: Record<string, unknown>
  /** JSON Schema of $trigger in the run scope. */
  scopeSchema: Record<string, unknown>
}

// ------------------------------------------------------------------ validation

export interface ValidationIssue {
  /** JSON pointer-ish path: "steps[2].with.url", "trigger.filter". */
  path: string
  code: string
  message: string
  hint?: string
  level: 'error' | 'warning'
}
export interface ValidationResult { valid: boolean; issues: ValidationIssue[]; needs: string[]; sideEffects: SideEffect[] }

// ------------------------------------------------------------------ runs

export type RunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out'
export type StepStatus = 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'cancelled'
export interface StepRun {
  stepId: string
  type: string
  status: StepStatus
  attempt: number
  /** Resolved `with` (secrets redacted as "[secret:NAME]"; fields of types the viewer cannot read redacted). */
  input?: unknown
  output?: unknown
  error?: { code: string; message: string; hint?: string } | null
  /** forEach iterations: index of the item. */
  iteration?: number
  startedAt?: string
  finishedAt?: string
  durationMs?: number
  /** Dry runs: what would have happened ('simulated' content write, 'skipped' external call). */
  dryRun?: 'ran' | 'simulated' | 'skipped'
  /** TES-774: the earlier attempts of a retried step (each with its error and timing), oldest first. */
  retries?: { attempt: number; error: { code: string; message: string; hint?: string } | null; startedAt: string | null; finishedAt: string | null; durationMs: number | null }[]
  /** TES-774: a failed attempt waits for its retry: when the next attempt starts, and of how many. */
  retry?: { at: string; next: number; of: number }
  /** TES-774: the step failed and its onError handled it: the run continued, or jumped to `to`. */
  fallback?: { onError: 'continue' | 'goto'; to?: string }
  /** TES-845: a retry: the step ran in the run it retries and was not run again (its output, an if's decision, is kept). */
  kept?: true
}
export interface Run {
  id: string
  automationId: string
  version: number
  projectId: string
  status: RunStatus
  dryRun: boolean
  trigger: { type: TriggerType; summary: string; documentId?: string }
  /** The $trigger scope (redacted like StepRun.input). */
  scope?: unknown
  steps: StepRun[]
  /** explain (TES-774): a trigger filter that did not match (dry runs), with the checks and the values they read. */
  error?: { code: string; message: string; stepId?: string; explain?: unknown } | null
  /** For waits: the step id and until when. */
  waiting?: { stepId: string; until?: string; reason: string; kind?: 'delay' | 'approval' | 'event'; taskId?: string
    /** TES-774: a waitFor step: the event it waits for, its filter, and the events of that type whose filter was false. */
    event?: { type: string; filter: Condition | null; misses: { count: number; last: { at: string; summary: string | null; explain?: unknown } | null } | null } } | null
  /** TES-845: a retry: the run it retries and the step it started from. */
  retryOf?: { runId: string; stepId: string }
  /** Chain depth (automation writes triggering automations). */
  depth: number
  startedAt: string
  finishedAt?: string
  /** TES-774: dry runs: the steps whose side effects really ran (DryRunInput.perform) and whether the AI steps ran on the
   *  model (DryRunInput.ai), so Test again repeats the test as it was. */
  perform?: string[]
  ai?: boolean
  /** TES-589: dry runs: what the mocked AI steps would cost (the sum of their output.estimate). */
  aiEstimate?: { usd: number | null; maxUsd: number | null; inputTokens: number; outputTokens: number; priced: boolean; steps: number }
}

// ------------------------------------------------------------------ approval tasks (0.10)

/** A task created by an `approval` step. The run waits durably until it is decided, expires or is cancelled. */
export interface AutomationTask {
  id: string
  projectId: string
  automationId: string
  runId: string
  stepId: string
  title: string
  description?: string
  /** Who may decide: project roles and/or user ids. Owners and admins always may. */
  assignees: { roles?: string[]; users?: string[] }
  /** Optional JSON Schema of extra input asked when deciding (e.g. a reason, a corrected price). */
  form?: Record<string, unknown>
  /** Document the run is about, for the Studio link. */
  documentId?: string
  status: 'open' | 'approved' | 'rejected' | 'expired' | 'cancelled'
  dueAt?: string | null
  decidedBy?: string | null
  decidedAt?: string | null
  comment?: string | null
  input?: unknown
  createdAt: string
}
export interface TaskDecision { decision: 'approved' | 'rejected'; comment?: string; input?: unknown }

// ------------------------------------------------------------------ service (E implements, M and the routes use)

export interface DryRunInput {
  /** Sample $trigger payload, or a document to build it from (content triggers). */
  sample?: unknown
  documentId?: string
  /** Step ids whose side effects really run during the dry run (explicit opt-in per step). */
  perform?: string[]
  /** TES-774: $trigger.input for manual, mcp and incoming triggers (also with documentId). */
  input?: unknown
  /** TES-774: run the AI steps (ai.action, ai.saved_action, ai.classify, ai.extract) on the configured model instead of
   *  mocking them; their writes stay simulated. ai.agent stays mocked. */
  ai?: boolean
}
export interface RunInput { input?: unknown; documentId?: string; documentIds?: string[] }

export interface AutomationService {
  stepTypes(): StepTypeMeta[]
  triggerTypes(): TriggerTypeMeta[]
  list(ctx: unknown): Automation[]
  get(ctx: unknown, id: string): Automation
  validate(ctx: unknown, def: AutomationDefinition): ValidationResult
  /** Saves the draft (new version). dryRun validates only. */
  save(ctx: unknown, def: AutomationDefinition, opts?: { dryRun?: boolean; ifVersion?: number }): Automation
  remove(ctx: unknown, id: string): void
  enable(ctx: unknown, id: string, opts?: { version?: number }): Automation
  disable(ctx: unknown, id: string): Automation
  /** A new incoming-hook key (the old URL stops working); the URL with the key is returned once. */
  rotateHookKey(ctx: unknown, id: string): { url: string; key: string }
  /** TES-589: set (secret), make (no secret) or clear the signing secret of a signed incoming trigger; the secret is returned once. */
  setHookSecret(ctx: unknown, id: string, opts?: { secret?: unknown; clear?: boolean }): { secretSet: boolean; secret?: string; scheme: string | null; header: string | null }
  versions(ctx: unknown, id: string): { version: number; savedBy: string; savedAt: string; definition: AutomationDefinition; note?: string }[]
  /** TES-774: a readable diff of two versions (a number, 'draft' or 'active'). */
  diff(ctx: unknown, id: string, refs?: { from?: number | string; to?: number | string }): { id: string; from: number | null; to: number } & DefinitionDiff
  /** TES-774: roll back: an earlier version's definition saved as a new draft version. */
  restore(ctx: unknown, id: string, version: number, opts?: { dryRun?: boolean; ifVersion?: number }): { restored: boolean; from: number; dryRun?: boolean; automation?: Automation } & DefinitionDiff
  dryRun(ctx: unknown, idOrDef: string | AutomationDefinition, input: DryRunInput): Promise<Run>
  run(ctx: unknown, id: string, input: RunInput): Promise<Run>
  /** TES-364: `page` lists one page sorted (time, status, automation, finished) and adds `total`, instead of the cursor. */
  runs(ctx: unknown, filter: { automationId?: string; status?: RunStatus[]; documentId?: string; limit?: number; cursor?: string; page?: { offset: number; sort: 'time' | 'status' | 'automation' | 'finished'; order: 'asc' | 'desc' } }): { runs: Run[]; nextCursor?: string; total?: number }
  getRun(ctx: unknown, runId: string): Run
  retry(ctx: unknown, runId: string, opts?: { fromStep?: string }): Promise<Run>
  cancel(ctx: unknown, runId: string): Run
  /** 0.10 approval tasks. `mine` = tasks the caller may decide. */
  tasks(ctx: unknown, filter: { status?: AutomationTask['status'][]; mine?: boolean; runId?: string; documentId?: string; limit?: number; cursor?: string }): { tasks: AutomationTask[]; nextCursor?: string }
  getTask(ctx: unknown, taskId: string): AutomationTask
  /** Records the decision and resumes the waiting run. Agent credentials may decide only when the step allows agents. */
  decide(ctx: unknown, taskId: string, decision: TaskDecision): Promise<AutomationTask>
  /** Incoming hook (no ctx: the key authenticates; the automation's run-as credential applies). */
  incoming(projectId: string, id: string, key: string, body: unknown, req?: { raw: Buffer; header(name: string): string | undefined }): Promise<{ runId: string }>
}
