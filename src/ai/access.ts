// 0.37 (TES-372): who may use AI where, with which models, within which budget.
// Every AI entry point asks aiProvider(app, access, feature) for its model instead of agents(app).provider:
//
//   - 0.54: the AI module is off (instance, organization or project)                       404 module_disabled
//   - no LLM for the project (none in Server admin › AI, or none of the project's models left)  409 llm_not_configured
//   - TES-864: the project uses the connection of an organization that is suspended      423 organization_suspended
//   - the project may not use the server's models (not asked on the organization's connection; instance admins are exempt; automations never are)          403 ai_disabled
//   - the caller lacks ai:use (role not in settings.ai.roles, token without ai:use)        403 ai_forbidden
//   - the period's spend reached settings.ai.budget (day, week or month, UTC; 0 = unlimited), or the cap of the organization's connection 402 ai_budget_exceeded
//
// The provider it returns logs every call in the AI log (src/ai/log.ts): the principal, feature, models, tokens, cost,
// latency, status and the request and response bodies; refused and over-budget attempts are logged too.
import type { App } from '../server/context.ts'
import type { Access, AiAccessContext } from '../auth/permissions.ts'
import { can, isSuperadmin, resolveAccess } from '../auth/permissions.ts'
import { agents } from '../agent/index.ts'
import { ChainProvider, LLM_HINT, transcriptionPerMinute, transcriptionUnavailable, type ChatEvent, type ChatRequest, type LlmProvider, type LlmRequest, type LlmUsage, type TranscribeRequest, type TranscribeResult } from './provider.ts'
import { chainModelKeys, llmStatus, providerForProjectModels, providerForPurpose, type AiPurpose } from './instance.ts'
import { mayUseConnection, organizationConnection, paidFor, payerOf, projectConnection } from './connection.ts' // TES-864
import { organizationSuspended } from '../organizations/access.ts'
import { callErrorBody, callErrorLog, providerFacts } from './provider-errors.ts'
import { SepareError } from '../lib/errors.ts'
import { moduleDisabled, moduleEnabled } from '../modules.ts' // 0.54: the AI module
import { normalizeAiSettings, type ProjectAiSettings } from './settings.ts'
import { recordAiUsage, type AiCallRecord, type AiFeature } from './log.ts'
import { overBudget, overOrganizationBudget } from './budget.ts'

export type { AiFeature, AiCallRecord } from './log.ts'
export type { ProjectAiSettings } from './settings.ts'
export { recordAiUsage } from './log.ts'

/** Extra facts for the AI log of the calls a provider makes. */
export interface AiCallOptions {
  /** feature "plugin": the plugin's name (logged as plugin:<name>). */
  plugin?: string | null
  dataset?: string | null
  conversationId?: string | null
  messageId?: string | null
  automationRunId?: string | null
  /** Small facts for the log row (action name, documents); never prompt text. */
  details?: Record<string, unknown> | null
  /** TES-819: a call without a project (serverAiProvider): the organization it is made for, or null for the server's own. */
  organizationId?: string | null
  /** TES-1000: the feature the call is logged as, when another one decides its model (a spoken message to the assistant). */
  logAs?: AiFeature
  /** TES-1000: false: the log keeps the call's facts and never what was sent or answered (transcribe only). */
  bodies?: false
}

/** The project's AI settings, normalized (defaults applied). */
export function projectAiSettings(app: App, projectId: string): ProjectAiSettings {
  return normalizeAiSettings(app.admin.project(projectId)?.settings.ai)
}

/** An instance admin acting as themselves (a session, or an instance-level MCP credential). */
export const isInstanceAdmin = (a: Pick<Access, 'principal'>) => isSuperadmin(a.principal)

/** TES-520: the purpose a feature's calls are made for. Features not listed (action, automation, plugin) use the default chain. */
const FEATURE_PURPOSE: Partial<Record<AiFeature, AiPurpose>> = { assistant: 'assistant', agent: 'assistant', translate: 'translation', transcribe: 'transcription' }

/**
 * TES-520: the model chain a project uses for a purpose, before governance. In order: the project's own models
 * (settings.ai.models), else the chain for the purpose (Use for) of the organization's connection or, without one, of
 * Server admin › AI, else that connection's default chain (TES-864: src/ai/connection.ts decides whose). No purpose: the project's models, else the default chain. A provider set in code (tests, an embedding host)
 * replaces all of them. Null without an LLM.
 */
export function providerFor(app: App, projectId: string, purpose?: AiPurpose | null, s: ProjectAiSettings = projectAiSettings(app, projectId)): LlmProvider | null {
  const svc = agents(app)
  if (svc.hasOverride) return svc.provider
  const c = projectConnection(app, projectId, s)
  return c.source === 'project' ? providerForProjectModels(app, s.models) : providerForPurpose(app, purpose, c.organizationId)
}
const baseProvider = (app: App, projectId: string, s: ProjectAiSettings, feature?: AiFeature) => providerFor(app, projectId, feature ? FEATURE_PURPOSE[feature] : null, s)

/** What resolveAccess needs to grant `ai:use` in a project (src/auth/permissions.ts). */
export function aiAccessContext(app: App, projectId: string): AiAccessContext {
  const s = projectAiSettings(app, projectId)
  let provider = false
  try { provider = moduleEnabled(app, 'ai', projectId) && !!baseProvider(app, projectId, s) } catch { provider = false } // 0.54: no AI while the module is off
  return { enabled: mayUseConnection(s, projectConnection(app, projectId, s)), roles: s.roles, provider }
}

// TES-551 (M2): an agent run's model calls are gated like automations (AI on, the budget): who may start a run was checked when it started.
// TES-819 (4): a digest's summary is written by the server on its schedule, for nobody's ai:use: gated the same way.
const isAutomation = (access: Access, feature: AiFeature) => feature === 'automation' || feature === 'agent' || feature === 'digest' || access.agent?.via === 'automation'
/** The feature a call is logged as: the server's own runs as automation, a digest's summary as itself. */
const logFeature = (access: Access, feature: AiFeature): AiFeature => (feature !== 'digest' && isAutomation(access, feature) ? 'automation' : feature)

export interface AiStatus {
  /** The project has an LLM (Server admin › AI, the project's models). */
  available: boolean
  /** This caller may use it now (also within the budget). */
  canUse: boolean
  /** Why not: module_disabled (0.54) | llm_not_configured | ai_disabled | ai_forbidden | ai_budget_exceeded. */
  reason: string | null
  message: string | null
  hint: string | null
  model: string | null
  provider: string | null
  /** Can the project's models see images? true, false or null (unknown); false without an LLM. */
  canSeeImages: boolean | null
  /** TES-457: can a model of the project transcribe audio (feature "transcribe": the Transcription chain)? */
  canTranscribe: boolean
  /** TES-457: the model it transcribes with (feature "transcribe"), or null. */
  transcriptionModel: string | null
}

/** Why `access` cannot use AI for `feature` right now (an error to throw), or null. */
function refusal(app: App, access: Access, feature: AiFeature, s: ProjectAiSettings, base: LlmProvider | null): SepareError | null {
  const pid = access.projectId
  // 0.54: the AI module (instance, organization or project) comes first: while it is off nothing calls a model.
  if (!moduleEnabled(app, 'ai', pid)) return moduleDisabled('ai', pid)
  const conn = projectConnection(app, pid, s)
  const unusable = organizationUnusable(app, conn.organizationId, !!base) // TES-864
  if (unusable) return unusable
  const allowed = mayUseConnection(s, conn)
  if (!base) {
    if (conn.source === 'project') {
      return new SepareError(409, 'llm_not_configured', 'None of the connections this project\'s models use is set up in Server admin › AI any more', { details: { models: s.models!.map((m) => `${m.provider}/${m.model}`) },
        hint: `An instance admin chooses the project's models again in Server admin › AI › Projects (PATCH /v1/projects/${pid}/ai { "models": null } follows the server's models)` })
    }
    return new SepareError(409, 'llm_not_configured', 'This server has no LLM configured', { hint: LLM_HINT })
  }
  if (isAutomation(access, feature)) {
    if (!allowed) return disabled(pid, 'AI steps of automations run only in projects allowed to use the server\'s models')
  } else if (!isInstanceAdmin(access) && !can(access, 'ai:use')) {
    if (!allowed) return disabled(pid)
    const key = access.customRole ? `${access.customRole.name} (${access.customRole.id})` : access.role ?? (access.principal.kind === 'token' ? 'this token' : 'none')
    return new SepareError(403, 'ai_forbidden', `AI is not allowed for ${access.principal.kind === 'token' || access.principal.kind === 'organization' ? 'this token' : `the role ${key}`} in this project`, {
      details: { required: 'ai:use', role: access.customRole?.id ?? access.role ?? null, roles: s.roles },
      hint: access.principal.kind === 'token' || access.principal.kind === 'organization'
        ? `Give the token the ai:use permission (PATCH /v1/projects/${pid}/tokens/<id>), or a role listed in the project's AI roles`
        : `A project admin adds the role to the AI roles in Settings › AI (PATCH /v1/projects/${pid}/ai { "roles": [...] }; MCP update_settings section "ai")`,
    })
  }
  // Plugins also call services of their own (ctx.llm.record), which the organization's connection does not pay for.
  return overBudget(app, pid, s.budget, feature === 'plugin' ? null : undefined)
}

/**
 * TES-864: why the organization's connection in use cannot answer: the organization is suspended (its key is not used, and
 * the server does not pay in its place), or the stored key or settings do not work. Null for the server's connection.
 */
function organizationUnusable(app: App, organizationId: string | null, works: boolean): SepareError | null {
  const org = organizationId ? app.identity.orgs.get(organizationId) : null
  if (!org) return null
  if (org.suspendedAt) return organizationSuspended(org)
  if (works) return null
  const problem = llmStatus(app, org.id).problem
  return new SepareError(409, 'llm_not_configured', 'The AI connection of the organization does not work', { details: { organizationId: org.id, ...(problem ? { code: problem.code } : {}) },
    hint: 'An administrator of the organization checks the connection in Organization settings › AI and enters the key again' })
}

/**
 * TES-934: may this caller use AI in the project, leaving out whether it can answer now (no model, a spent budget)? The
 * same rule as the ai:use permission (src/auth/permissions.ts), which nobody holds while the project has no model.
 */
export function aiAllowed(app: App, access: Access): boolean {
  if (isInstanceAdmin(access) || can(access, 'ai:use')) return true
  const pid = access.projectId
  return resolveAccess(access.principal, pid, (uid) => app.identity.grantFor(pid, uid, access.organizationId), { ...aiAccessContext(app, pid), provider: true }).perms.has('ai:use')
}

// TES-823: `enabled` is the server's permission to use its models (the AI module is the on/off of AI itself).
const disabled = (pid: string, why = 'This project is not allowed to use the server\'s models') => new SepareError(403, 'ai_disabled', why, {
  details: { projectId: pid },
  hint: `An instance admin allows the project to use the server's models in Server admin › AI › Projects (PATCH /v1/projects/${pid}/ai { "enabled": true }; MCP update_settings section "ai"), or an administrator of its organization adds an AI connection in Organization settings › AI`,
})

/** Can `access` use AI in its project now? Never throws (status routes, ctx.llm.available, tool lists). */
export function aiStatus(app: App, access: Access, feature: AiFeature = 'action'): AiStatus {
  const s = projectAiSettings(app, access.projectId)
  let base: LlmProvider | null = null
  try { base = baseProvider(app, access.projectId, s, feature) } catch { base = null }
  const err = refusal(app, access, feature, s, base)
  const on = err?.code !== 'module_disabled' // 0.54: while the AI module is off the project has no model at all
  return { available: on && !!base, canUse: !err, reason: err?.code ?? null, message: err?.message ?? null, hint: err?.hint ?? null, model: on ? base?.model ?? null : null, provider: on ? base?.name ?? null : null, canSeeImages: on && base ? base.canSeeImages ?? null : false,
    canTranscribe: on && !!base && base.canTranscribe === true, transcriptionModel: on && base?.canTranscribe ? base.transcriptionModel ?? base.model : null }
}

/**
 * The LLM `access` may use for `feature` in its project: the project's chain wrapped so that every call checks the
 * budget and is logged. Throws module_disabled (0.54), llm_not_configured, ai_disabled, ai_forbidden or ai_budget_exceeded (with hints);
 * refusals with a configured LLM are logged (status refused or budget).
 */
export function aiProvider(app: App, access: Access, feature: AiFeature, opts: AiCallOptions = {}): LlmProvider {
  const s = projectAiSettings(app, access.projectId)
  const base = baseProvider(app, access.projectId, s, feature)
  const err = refusal(app, access, feature, s, base)
  if (err) {
    if (base && err.code !== 'module_disabled') logRefusal(app, access, feature, opts, err)
    throw err
  }
  return new GovernedProvider(app, base!, access, logFeature(access, feature), opts, () => {
    const now = projectAiSettings(app, access.projectId)
    const next = baseProvider(app, access.projectId, now, feature)
    // `access` was resolved when the work began: its ai:use may come from an organization's connection that is gone now.
    const gone = !isInstanceAdmin(access) && !mayUseConnection(now, projectConnection(app, access.projectId, now)) ? disabled(access.projectId) : null
    return { provider: next, error: refusal(app, access, feature, now, next) ?? gone }
  })
}

/**
 * TES-819: the model of a call the server makes above projects, for an organization (`organizationId`) or for itself
 * (null): an organization's or the server's digest summary. The organization's connection when it has one (TES-864: its
 * money), else the server's default chain (Server admin › AI), with the AI
 * module on at that level. Above projects there is no project permission to use the server's models and no budget on them
 * (as for the assistant outside projects, TES-781): the server's money, spent where an organization administrator or an
 * instance admin turned it on. The organization's connection keeps its spending cap. Every call is in the AI log without
 * a project (with its organization). Throws module_disabled, llm_not_configured or ai_budget_exceeded.
 */
export function serverAiProvider(app: App, organizationId: string | null, access: Access, feature: AiFeature, opts: AiCallOptions = {}): LlmProvider {
  const err = serverAiRefusal(app, organizationId)
  if (err) throw err
  return new GovernedProvider(app, serverChain(app, organizationId, feature)!, { ...access, projectId: '' }, logFeature(access, feature), { ...opts, organizationId },
    () => ({ provider: serverChain(app, organizationId, feature), error: serverAiRefusal(app, organizationId) }))
}
/** Why serverAiProvider would refuse now (null: it would not). Never throws. */
export function serverAiRefusal(app: App, organizationId: string | null): SepareError | null {
  if (!moduleEnabled(app, 'ai', undefined, organizationId)) return moduleDisabled('ai')
  const chain = serverChain(app, organizationId)
  const connection = organizationConnection(app, organizationId)
  const unusable = organizationUnusable(app, connection, !!chain) ?? overOrganizationBudget(app, connection)
  if (unusable) return unusable
  if (!chain) return new SepareError(409, 'llm_not_configured', 'This server has no LLM configured', { hint: LLM_HINT })
  return null
}
function serverChain(app: App, organizationId: string | null, feature?: AiFeature): LlmProvider | null {
  const svc = agents(app)
  if (svc.hasOverride) return svc.provider
  try { return providerForPurpose(app, feature ? FEATURE_PURPOSE[feature] : null, organizationConnection(app, organizationId)) } catch { return null }
}

const refusedAs = (err: SepareError) => (err.code === 'ai_budget_exceeded' ? 'budget' as const : 'refused' as const)
function logRefusal(app: App, access: Access, feature: AiFeature, opts: AiCallOptions, err: SepareError) {
  recordAiUsage(app, { ...callMeta(access, logFeature(access, feature), opts), status: refusedAs(err), errorCode: err.code, errorMessage: err.message })
}

function callMeta(access: Access, feature: AiFeature, opts: AiCallOptions): Omit<AiCallRecord, 'status'> {
  return {
    projectId: access.projectId || null, organizationId: opts.organizationId ?? null, access, feature: opts.logAs ?? (feature === 'plugin' && opts.plugin ? `plugin:${opts.plugin}` : feature), plugin: opts.plugin ?? null,
    dataset: opts.dataset ?? null, conversationId: opts.conversationId ?? null, messageId: opts.messageId ?? null,
    automationRunId: opts.automationRunId ?? access.agent?.runId ?? null, details: opts.details ?? null,
  }
}

/** The request side of a call as the log keeps it (images as type and size: never their data). */
function requestBody(req: LlmRequest) {
  return {
    system: req.system,
    messages: [{ role: 'user', content: req.input, ...(req.images?.length ? { images: req.images.map((im) => ({ mediaType: im.mediaType, bytes: Math.floor(im.data.length * 3 / 4) })) } : {}) }],
    tools: [],
    responseFormat: { type: 'json_schema', schema: req.jsonSchema },
    maxTokens: req.maxTokens ?? null,
  }
}

/** Which chain entry answered: its model key ("<connection id>/<model>") and kind. */
function answered(base: LlmProvider, req: LlmRequest, r: { provider?: string; model?: string; fallbackFrom?: unknown[] } | null, failedAt?: number) {
  if (!(base instanceof ChainProvider)) return { connectionId: null, provider: r?.provider ?? base.name, modelRequested: base.model }
  const candidates = req.images?.length ? base.visionOrder() : base.entries
  const idx = Math.min(failedAt ?? (Array.isArray(r?.fallbackFrom) ? r!.fallbackFrom.length : 0), Math.max(0, candidates.length - 1))
  const entry = candidates[idx]
  const keys = chainModelKeys(base)
  const key = entry && keys ? keys[base.entries.indexOf(entry)] : null
  return { connectionId: key ? key.split('/')[0] : null, provider: r?.provider ?? entry?.provider.name ?? base.name, modelRequested: candidates[0]?.provider.model ?? base.model }
}

/**
 * An LLM provider under the project's governance: checks the budget before each call and logs each call (ok, error,
 * refused, budget) with its bodies. `inner` is the project's chain. Calls through `chat` (the assistant, A1) are logged
 * by the caller with recordAiUsage.
 */
export class GovernedProvider implements LlmProvider {
  inner: LlmProvider
  readonly app: App
  readonly access: Access
  readonly feature: AiFeature
  readonly opts: AiCallOptions
  readonly #again: () => { provider: LlmProvider | null; error: SepareError | null }
  /** The id of the last call this provider logged. */
  lastCallId: string | null = null
  constructor(app: App, inner: LlmProvider, access: Access, feature: AiFeature, opts: AiCallOptions, again: () => { provider: LlmProvider | null; error: SepareError | null }) {
    this.#again = again
    this.app = app; this.inner = inner; this.access = access; this.feature = feature; this.opts = opts
  }
  get name() { return this.inner.name }
  get model() { return this.inner.model }
  get canSeeImages() { return this.inner.canSeeImages ?? null }
  get canReadPdf() { return this.inner.canReadPdf === true } // TES-770
  get canTranscribe() { return this.inner.canTranscribe === true }
  get transcriptionModel() { return this.inner.transcriptionModel ?? (this.inner.canTranscribe ? this.inner.model : null) }
  /** A1's streaming chat, when the provider offers it (logged by the caller). */
  get chat(): ((req: ChatRequest) => AsyncIterable<ChatEvent>) | undefined { const c = this.inner.chat; return typeof c === 'function' ? c.bind(this.inner) : undefined }

  /**
   * TES-864: long work (a translation job, an assistant turn) keeps its provider, so before each call an organization's
   * connection is looked up again: a project that moved away, a removed or replaced key and a suspended organization count
   * from the next call. The new connection answers when the caller may use it, else its refusal comes back. A provider on
   * the server's connection stays as it is while the project does not come under an organization's.
   */
  refresh(): SepareError | null {
    const { projectId } = this.access
    const now = projectId ? projectConnection(this.app, projectId).organizationId : organizationConnection(this.app, this.opts.organizationId)
    if (!now && !payerOf(this.inner)) return null
    const { provider, error } = this.#again()
    if (error) return error
    if (provider) this.inner = provider
    return null
  }

  /** Why the next call may not be made, or null. */
  #refused(): SepareError | null { return this.refresh() ?? this.#overBudget() }

  /** The refusal of the project's budget or its organization's cap, or null (a call without a project: serverAiRefusal, through refresh). */
  #overBudget(): SepareError | null {
    return this.access.projectId ? overBudget(this.app, this.access.projectId, projectAiSettings(this.app, this.access.projectId).budget) : null
  }

  async complete(req: LlmRequest) {
    const meta = callMeta(this.access, this.feature, this.opts)
    if (req.logDetails) meta.details = { ...(meta.details ?? {}), ...req.logDetails } // TES-551: what the compiler noted
    const err = this.#refused()
    if (err) {
      this.lastCallId = recordAiUsage(this.app, { ...meta, status: refusedAs(err), errorCode: err.code, errorMessage: err.message, modelRequested: this.inner.model })
      throw err
    }
    const started = Date.now()
    try {
      const { logDetails: _l, ...plain } = req
      const r = await this.inner.complete(plain)
      const who = answered(this.inner, req, r)
      const extra = r as unknown as { stopReason?: unknown; raw?: { usage?: unknown }; toolCalls?: unknown }
      const usage = r.usage as (LlmUsage & { cachedTokens?: number }) | undefined
      this.lastCallId = recordAiUsage(this.app, {
        ...meta, ...paidFor(this.inner), status: 'ok', latencyMs: Date.now() - started, usage: usage ?? null, provider: who.provider, connectionId: who.connectionId,
        modelRequested: who.modelRequested, modelAnswered: r.model ?? this.inner.model, fallback: Array.isArray(r.fallbackFrom) && r.fallbackFrom.length > 0,
        bodies: { request: requestBody(req), response: {
          output: r.output, toolCalls: extra.toolCalls ?? [], stopReason: extra.stopReason ?? 'end', usage: extra.raw?.usage ?? r.usage ?? null,
          model: r.model ?? null, provider: r.provider ?? null, ...(r.fallbackFrom?.length ? { fallbackFrom: r.fallbackFrom } : {}),
        } },
      })
      return r
    } catch (e) {
      const err = e as SepareError
      const who = answered(this.inner, req, null, providerFacts(e).attempts.length)
      this.lastCallId = recordAiUsage(this.app, {
        ...meta, ...paidFor(this.inner), status: err?.code === 'agent_refused' ? 'refused' : 'error', latencyMs: Date.now() - started, provider: who.provider, connectionId: who.connectionId,
        modelRequested: who.modelRequested, ...callErrorLog(e),
        bodies: { request: requestBody(req), response: { error: callErrorBody(e), stopReason: err?.code === 'agent_output_truncated' ? 'max_tokens' : err?.code === 'agent_refused' ? 'refusal' : 'error' } },
      })
      throw e
    }
  }

  /**
   * TES-457: speech to text under the project's governance: the budget before the call, one AI log row after it (the
   * file's type and size, never its bytes; the transcript is in the response body).
   */
  async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
    const meta = callMeta(this.access, this.feature, this.opts)
    const err = this.#refused()
    if (!err && (!this.inner.canTranscribe || typeof this.inner.transcribe !== 'function')) throw transcriptionUnavailable([{ provider: this.inner.name, model: this.inner.model }])
    if (err) {
      this.lastCallId = recordAiUsage(this.app, { ...meta, status: refusedAs(err), errorCode: err.code, errorMessage: err.message, modelRequested: this.inner.model })
      throw err
    }
    const started = Date.now()
    const request = { file: { mimeType: req.mimeType, bytes: req.bytes.byteLength, filename: req.filename }, language: req.language ?? null, prompt: req.prompt ? { chars: req.prompt.length } : null }
    try {
      const r = await this.inner.transcribe!(req)
      // TES-457: a call is never free in the log and the budget. A provider without a cost (a model with no price, a
      // self-hosted server) is counted at the default per-minute estimate of the seconds it heard (else the header's,
      // else the bytes at 128 kb/s), marked `costEstimated`.
      let estimated = false
      if (typeof r.usage?.costUsd !== 'number') {
        const seconds = r.duration ?? req.durationHint ?? req.bytes.byteLength / 16_000
        r.usage = { ...(r.usage ?? {}), costUsd: Math.round(transcriptionPerMinute(r.model).usd * (seconds / 60) * 1e6) / 1e6 }
        estimated = true
      }
      this.lastCallId = recordAiUsage(this.app, {
        ...meta, ...paidFor(this.inner), status: 'ok', latencyMs: Date.now() - started, usage: r.usage ?? null, provider: r.provider, modelRequested: r.model, modelAnswered: r.model,
        details: { ...(meta.details ?? {}), seconds: r.duration ?? null, segments: r.segments.length, ...(estimated ? { costEstimated: true } : {}) },
        bodies: this.opts.bodies === false ? null : { request, response: { text: r.text, language: r.language ?? null, duration: r.duration ?? null, segments: r.segments.length } },
      })
      return r
    } catch (e) {
      this.lastCallId = recordAiUsage(this.app, { ...meta, ...paidFor(this.inner), status: 'error', latencyMs: Date.now() - started, provider: this.inner.name, modelRequested: this.inner.model, ...callErrorLog(e),
        bodies: this.opts.bodies === false ? null : { request, response: { error: callErrorBody(e) } } })
      throw e
    }
  }
}
