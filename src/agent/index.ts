// WS-D composition: one AgentService per App (activity + review queue, OAuth, agent actions, rate limits).
// Created by registerAgents() (src/server/routes/agents.ts) so the commit listener is in place before any request.
import type { App } from '../server/context.ts'
import { OAUTH_RATE_LIMIT } from './oauth.ts'
import type { Ctx } from '../content/service.ts'
import type { AgentTag, ApiToken, PreparedWrite } from '../store/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { AgentStore, type Proposal } from './store.ts'
import type { Doc } from '../query/index.ts'
import { approvalFor, isPerson, stampOf } from '../ai/provenance.ts'
import { OAuthServer } from './oauth.ts'
import { AgentActions } from './actions.ts'
import { RateLimiter, perMinute } from '../lib/rate-limit.ts'
import type { LlmProvider } from '../ai/provider.ts'
import { currentProvider } from '../ai/instance.ts' // 0.21 (WS-W): Server admin › AI, with the environment as an override
import { CredentialStore, type PersonalToken } from './credentials.ts'
import { principalKey, type Access, type Principal } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { documentRef } from '../activity/content.ts'
import { docName } from '../activity/summary.ts'
import { baseOf, isDraftId } from '../lib/names.ts'
import { addChange, changedFields, isGone } from './draft-change.ts' // TES-931
import { clearApprovals } from '../inbox/rules.ts'


export class AgentService {
  app: App
  store: AgentStore
  oauth: OAuthServer
  actions: AgentActions
  limiter = new RateLimiter()
  /** Set by setProvider (tests and embedders); undefined = the configured provider. */
  #override: LlmProvider | null | undefined
  /** WS-O: personal agent tokens, project token policies, approval requests */
  credentials: CredentialStore

  constructor(app: App) {
    this.app = app
    this.store = new AgentStore(app.admin.db)
    this.oauth = new OAuthServer(app)
    this.credentials = new CredentialStore(app.admin.db)
    this.actions = new AgentActions(app, () => this.provider)
    // 0.34 (TES-365): agent actions are activity events (agent_activity folded into the activity log).
    this.actions.onUsage = (ctx, u) => {
      // TES-472: one document by its title (and type, so type-scoped readers of other types do not see it).
      const one = u.documents.length === 1 ? u.documents[0].replace(/^drafts\./, '') : null
      const ref = one ? documentRef(app, ctx, one) : null
      app.activity.record({
        action: 'agent.action', category: 'agents', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access,
        target: one ? { type: 'document', id: one, label: ref!.label } : { type: 'documents', id: null, label: `${u.documents.length} documents` }, docType: ref?.type ?? null,
        summary: `Ran the agent action ${u.action}${u.dryRun ? ' (dry run)' : ''}${u.documents.length ? ` on ${one ? docName(ref!.label, one) : `${u.documents.length} documents`}` : ''}`,
        details: { action: u.action, model: u.model, provider: u.provider, usage: u.usage, dryRun: u.dryRun, agent: { label: this.label(ctx.access.author, u.tag) },
          documents: u.documents.slice(0, 200).map((id) => ({ id: id.replace(/^drafts\./, ''), action: u.action })) },
      })
    }
    app.content.listen({ name: 'agent', drafts: true, inTransaction: false, run: (ctx, w) => this.onCommit(ctx, w) })
  }

  /**
   * The server's LLM: the environment when it sets one, else Server admin › AI (src/ai/instance.ts), read on every use so a
   * change applies without a restart. setProvider() overrides it.
   */
  get provider(): LlmProvider | null { return this.#override !== undefined ? this.#override : currentProvider(this.app) }

  /** 0.37: true while setProvider() overrides the configured LLM (every project then uses the override). */
  get hasOverride(): boolean { return this.#override !== undefined }

  /** Tests and embedders can swap the LLM provider (e.g. a mock; null = none). resetProvider() goes back to the configured one. */
  setProvider(p: LlmProvider | null) { this.#override = p }
  resetProvider() { this.#override = undefined }

  /** Requests per minute for a token: its own limit (set when it is created or edited), else unlimited (0). */
  tokenLimit(t: ApiToken): number {
    return t.rateLimit ?? 0
  }
  /** WS-O: requests per minute for a user-level credential: its own limit, else OAUTH_RATE_LIMIT for an OAuth connection, else unlimited. */
  personalLimit(t: PersonalToken): number {
    if (t.rateLimit != null) return t.rateLimit
    return t.kind === 'oauth' ? OAUTH_RATE_LIMIT : 0
  }

  /**
   * Take one request from a credential's per-minute budget: a project token or a user-level agent credential (other
   * principals have none: null). The one place the budget is spent: the HTTP middleware takes one per request, and
   * /mcp one more for every further call of a JSON-RPC batch. `refuse()` is the 429 for a spent budget.
   */
  takeRequest(p: Principal): { decision: ReturnType<RateLimiter['take']>; refuse: () => SepareError } | null {
    const of = p.kind === 'personal' ? { key: `pat:${p.credential.id}`, limit: this.personalLimit(p.credential), what: `Agent credential "${p.credential.label}"`, where: 'Account → Connections' }
      : p.kind === 'token' ? { key: `tok:${p.token.id}`, limit: this.tokenLimit(p.token), what: `Token "${p.token.label}"`, where: p.token.mcpServer ? 'the settings of the MCP server (Settings › API › MCP servers)' : p.token.credential === 'instance' ? 'Server admin › Security › API (a new token)' : 'Settings › API › Connections' }
      // TES-475: an instance token shares one budget with its per-project views (same key).
      : p.kind === 'instance' ? { key: `tok:${p.token.id}`, limit: p.token.rateLimit ?? 0, what: `Instance token "${p.token.label}"`, where: 'Server admin › Security › API (a new token)' }
      // TES-532: organization tokens, like project and instance tokens (one budget for every project they reach).
      : p.kind === 'organization' ? { key: `org:${p.token.id}`, limit: p.token.rateLimit ?? 0, what: `Organization token "${p.token.label}"`, where: 'Organization settings › API' } : null
    if (!of) return null
    const d = this.limiter.take(of.key, perMinute(of.limit))
    return { decision: d, refuse: () => new SepareError(429, 'rate_limited', `${of.what} is limited to ${d.limit} requests per minute`, {
      details: { limit: d.limit, retryAfter: d.retryAfter }, headers: { 'Retry-After': String(d.retryAfter) }, hint: `Retry after ${d.retryAfter}s, or raise the limit in ${of.where}` }) }
  }

  /**
   * WS-O: principals for secrets that are only valid on /mcp: OAuth access tokens (tso_…, one project or several) and
   * personal agent tokens (tsu_…). The user must be active; disabled users' credentials stop working at once.
   */
  resolveMcpSecret(secret: string): Principal | undefined {
    if (secret.startsWith('tso_')) return this.oauth.resolvePrincipal(secret)
    const pat = this.credentials.personalBySecret(secret)
    if (!pat) return
    const user = this.app.admin.userById(pat.userId)
    if (!user || user.status !== 'active') return
    return { kind: 'personal', user, credential: pat }
  }

  /** AI actions per minute for one person or credential. */
  actionLimit = 30

  /** Takes one agent action from the caller's per-minute budget (HTTP and MCP share it); 429 with Retry-After when spent. */
  /**
   * TES-549: AI calls of plugin background jobs (ctx.jobs) per project and plugin: their own bucket, so a bulk upload's
   * jobs never use up the uploader's interactive slot. Over it, the job is deferred (`defer`), not failed.
   */
  jobActionLimit = 10
  takeJobSlot(projectId: string, plugin: string) {
    const d = this.limiter.take(`job-ai:${projectId}:${plugin}`, perMinute(this.jobActionLimit))
    if (!d.ok) throw Object.assign(new SepareError(429, 'rate_limited', `Background AI calls of ${plugin} are limited to ${d.limit} per minute in a project`, { details: { retryAfter: d.retryAfter }, hint: 'The job runs again when the minute is over' }), { defer: Math.max(1, d.retryAfter) * 1000 })
  }

  takeActionSlot(access: Access) {
    const d = this.limiter.take(`action:${principalKey(access.principal) ?? 'anonymous'}`, perMinute(this.actionLimit))
    if (!d.ok) throw new SepareError(429, 'rate_limited', `Agent actions are limited to ${d.limit} per minute`, { details: { retryAfter: d.retryAfter }, headers: { 'Retry-After': String(d.retryAfter) } })
  }

  label(author: string, tag?: AgentTag | null): string {
    if (tag?.label) return tag.label
    const u = this.app.admin.userById(author)
    return u ? u.name || u.email : author
  }

  /** Agent tag for a token principal, with the OAuth client name when the token backs an OAuth grant. */
  tagFor(token: ApiToken, via: string): AgentTag {
    const client = this.oauth.clientNameForToken(token.id)
    // 0.121 (H): a one-project OAuth grant acts for the person who approved it (the activity log's onBehalfOf).
    return { kind: 'token', tokenId: token.id, label: token.label, via, ...(client ? { client, ...(token.createdBy ? { userId: token.createdBy } : {}) } : {}) }
  }

  /** Commit listener: review-queue bookkeeping for every write, and the review decisions (activity events). */
  onCommit(ctx: Ctx, w: PreparedWrite) {
    const pid = ctx.project.id
    const tag = w.agent ?? null
    // Drafts that disappear (publish / discard / delete) leave the review queue.
    for (const id of w.deletes) {
      if (!isDraftId(id)) continue
      const p = this.store.resolveProposal(ctx.ds.id, baseOf(id))
      if (!p) continue
      clearApprovals(this.app, pid, `review:${ctx.ds.name}:${baseOf(id)}`)
      const kind = w.kinds.get(id)
      const outcome = kind === 'publish' ? 'approved' : 'rejected'
      // 0.121 (H): the agent publishing or discarding its own draft is no review: the publish (or discard) event says it.
      if (tag?.tokenId && p.agent?.tokenId === tag.tokenId) continue
      const ref = documentRef(this.app, ctx, id, w.previous) // TES-472: the title, not the id
      this.app.activity.record({
        action: `agent.review_${outcome}`, category: 'agents', projectId: pid, dataset: ctx.ds.name, actor: ctx.access,
        target: { type: 'document', id: baseOf(id), label: ref.label }, docType: p.type, revision: w.transactionId,
        summary: `${outcome === 'approved' ? 'Approved' : 'Rejected'} the draft of ${docName(ref.label, baseOf(id))} (${p.type}) by ${p.actorLabel || 'an agent'}`,
        details: { kind: kind ?? 'delete', proposedBy: p.actorLabel, agent: p.agent, edits: p.edits, humanEdited: p.humanEdited, transactionId: w.transactionId },
      })
    }
    const drafts = w.upserts.filter((d) => isDraftId(d._id) && !ASSET_TYPES.has(d._type))
    if (!drafts.length || (tag && !tag.tokenId)) return
    const open = this.store.proposalsOf(ctx.ds.id, drafts.map((d) => baseOf(d._id)))
    if (!tag && !open.size) return
    const schema = this.app.schemas.get(pid)
    // An approval given under a rule was for the draft as it was then (TES-931).
    const forgetApprovals = (id: string) => clearApprovals(this.app, pid, `review:${ctx.ds.name}:${id}`)
    if (!tag) {
      for (const d of drafts) {
        const id = baseOf(d._id)
        const p = open.get(id)
        if (!p || !changedFields(schema, d._type, w.previous?.get(d._id) ?? null, d).size) continue
        forgetApprovals(id)
        // Nothing of the agent's change is left (undone by hand, or by the revert of its run): nothing to decide.
        if (p.change && isGone(p.change, d)) this.store.resolveProposal(ctx.ds.id, id)
        else this.store.markHumanEdit(ctx.ds.id, id)
      }
      return
    }
    // Drafts written by a token (directly, or through an agent action it called) are proposals for human review: what
    // the write changed against the draft before it, or against the published version when it made the draft.
    const actorLabel = this.label(w.author, tag)
    const raw = this.app.store.load(ctx.ds)
    const approved = !!approvalFor(tag)
    for (const d of drafts) {
      const id = baseOf(d._id)
      const p = open.get(id)
      const before = w.previous?.get(d._id) ?? (w.previous?.has(id) ? w.previous.get(id) : raw.get(id)) ?? null
      if (!before && w.kinds.get(d._id) === 'restore') continue // it brought a deleted document back: its content is not the agent's
      if (p) forgetApprovals(id)
      // A person approved this very change already (a proposal, a held call): it does not wait a second time, and what it
      // wrote over is settled too.
      if (approved) {
        if (!p?.change) continue
        const fields = { ...p.change.fields }
        for (const path of changedFields(schema, d._type, before, d).keys()) delete fields[path]
        if (!Object.keys(fields).length) this.store.resolveProposal(ctx.ds.id, id)
        else this.store.upsertProposal({ ...p, transactionId: w.transactionId, change: { ...p.change, fields } })
        continue
      }
      this.propose(ctx, { before, after: d, tag, actor: w.author, actorLabel, transactionId: w.transactionId,
        // TES-935: a write that changed the published version too says more than the draft review shows.
        draftOnly: !w.deletes.includes(id) && !w.upserts.some((x) => x._id === id) }, p ?? null)
    }
  }

  /**
   * TES-931, TES-936: a person keeps an agent's change in the draft; nothing is published. The review closes, and the
   * draft's AI-written content counts as reviewed (TES-560).
   */
  keepDraft(ctx: Ctx, id: string, more: Record<string, unknown> = {}) {
    const p = this.store.proposalsOf(ctx.ds.id, [id]).get(id)
    const draft = this.app.store.load(ctx.ds).get(`drafts.${id}`)
    const stamp = draft && stampOf(draft._ai)
    if (isPerson(ctx.access) && stamp && !stamp.reviewedAt) this.app.content.actions(ctx, [{ actionType: 'review', id, draftOnly: true }])
    if (!p) return
    this.store.resolveProposal(ctx.ds.id, id)
    clearApprovals(this.app, ctx.project.id, `review:${ctx.ds.name}:${id}`)
    const ref = documentRef(this.app, ctx, id)
    this.app.activity.record({
      action: 'agent.review_approved', category: 'agents', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access,
      target: { type: 'document', id, label: ref.label }, docType: p.type,
      summary: `Approved the change of ${p.actorLabel || 'an agent'} to ${docName(ref.label, id)} (kept in the draft)`,
      details: { kind: 'approve', proposedBy: p.actorLabel, agent: p.agent, edits: p.edits, humanEdited: p.humanEdited, ...more },
    })
  }

  /** Put an agent's change to a draft (`before` → `after`) in the review queue, joined with what of it waits there already. */
  propose(ctx: Ctx, c: { before: Doc | null; after: Doc; tag: AgentTag; actor: string; actorLabel: string; transactionId: string; draftOnly?: boolean }, open?: Proposal | null) {
    const id = baseOf(c.after._id)
    const p = open === undefined ? this.store.proposalsOf(ctx.ds.id, [id]).get(id) ?? null : open
    // A change that was not recorded (proposed by an earlier release) stays unknown.
    const change = p && !p.change ? null : addChange(p?.change ?? null, changedFields(this.app.schemas.get(ctx.project.id), c.after._type, c.before, c.after), !c.before, c.draftOnly ? c.transactionId : null)
    if (change && isGone(change, c.after)) { if (p) this.store.resolveProposal(ctx.ds.id, id); return }
    this.store.upsertProposal({ datasetId: ctx.ds.id, projectId: ctx.project.id, documentId: id, type: c.after._type, agent: c.tag, actor: c.actor, actorLabel: c.actorLabel, transactionId: c.transactionId, change })
  }
}

const services = new WeakMap<App, AgentService>()
export function agents(app: App): AgentService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new AgentService(app)))
  return s
}
