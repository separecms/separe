// TES-551 (M4): memory, as instructions a person accepted. There is no hidden
// memory: nothing is learned from conversations, and nothing an agent wants remembered applies until a person accepts it.
//
//  - User preferences: instructions at the level `user` ("answer in Slovak", "short answers"). The person writes them in
//    Account › AI (GET|POST /v1/auth/ai/instructions), or the assistant or an agent proposes one and the person accepts
//    it there. They are compiled as the `user` segment of the prompts the person drives (src/ai/compiler.ts) and are
//    readable by that person only. They go with the account (installAiMemory) and come with its AI export.
//  - Proposals: propose_instruction stores an instruction with status pending and origin agent, at the level user (for
//    the person the caller acts for), project, dataset or agent. A person with the right to edit that level accepts it
//    (with edits) or rejects it; never an agent, never a token. A proposal nobody decides expires after 30 days.
//  - The checks of §7.2: a proposal with something that looks like personal data (an email address, a phone number, an
//    IBAN) or a link to a host the project does not know is refused; a person writing a preference only gets a warning.
//  - lastUsedAt: when an instruction was last in a compiled prompt or read (noteUse, throttled), so admins find the
//    ones nobody needs.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { can, inOrganizationScope, personOf, principalKey } from '../auth/permissions.ts'
import { reachesRow } from '../auth/sso/reach.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { isObj, parseJsonColumn } from '../lib/json.ts'
import { stmt } from '../store/sqlite/db.ts'
import { getAgent } from './agents.ts'
import { ACTIVATIONS, MAX_TITLE, isExpired, slugOf, type Instruction, type ProposalInfo, type Surface } from './instructions/model.ts'
import { reachesSurface } from './instructions/resolve.ts'
import { assistantAttachments } from './assistant/attachments.ts'
import { checkScope, getInScope, instructionStore, instructionView, record, saveInstruction, scopeIdOf, type Editor, type InstructionScope, type SaveResult } from './instructions/service.ts'

/** Days a proposal waits for a decision before it is deleted. */
export const PROPOSAL_DAYS = 30
/** Characters of a proposed instruction's body: memory notes are short. */
export const MAX_PROPOSAL_BODY = 2_000
/** Pending proposals per scope (a runaway agent cannot fill the review queue). */
export const MAX_PENDING_PER_SCOPE = 20
/** How often one process writes lastUsedAt of one instruction. */
const USE_EVERY_MS = 10 * 60_000

// ------------------------------------------------------------------------------------------------ who the person is

/**
 * The person whose preferences a request gets: a signed-in person, or the person a personal agent token or OAuth grant
 * acts for. Project tokens, custom agents' credentials and automations act for nobody (null).
 */
export function promptUser(access: Access | null | undefined): string | null {
  if (!access || access.agent?.via === 'automation') return null
  const p = access.principal
  if (p.kind === 'token' && p.token.agentId) return null
  // Security review: "See as another user" shows what a member sees, never their private preferences.
  if (p.kind === 'user' && p.seeAs) return null
  return personOf(access)
}

/** A person's preferences that apply on a surface now: active, on, not expired. */
export function userPreferences(app: App, userId: string, surface: Surface): Instruction[] {
  const now = Date.now()
  return instructionStore(app).ofUser(userId).filter((i) => i.status === 'active' && i.enabled && !isExpired(i, now) && reachesSurface(i, surface))
}

// ------------------------------------------------------------------------------------------------ lastUsedAt

const lastWrite = new Map<string, number>()
let quiet = 0
/** Run `fn` without recording use (the prompt preview compiles prompts nobody sends). */
export function withoutUse<T>(fn: () => T): T {
  quiet++
  try { return fn() } finally { quiet-- }
}
/** Record that these instructions were part of a prompt or read (at most every ten minutes per instruction and process). */
export function noteUse(app: App, ids: string[]) {
  if (quiet > 0 || !ids.length) return
  const now = Date.now()
  const due = [...new Set(ids)].filter((id) => id !== '(new)' && now - (lastWrite.get(id) ?? 0) >= USE_EVERY_MS)
  if (!due.length) return
  for (const id of due) lastWrite.set(id, now)
  if (lastWrite.size > 50_000) lastWrite.clear()
  try { instructionStore(app).touch(due, new Date(now).toISOString()) } catch (e) { console.error('[separe] instruction use:', (e as Error).message) }
}

// ------------------------------------------------------------------------------------------------ the checks (§7.2)

export interface TextProblem { code: 'personal_data' | 'unknown_host'; message: string; match: string }

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi
const PHONE = /(?:\+|\b00|\b0)?\d[\d\s().\/-]{6,}\d/g
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g
const URL_RE = /\bhttps?:\/\/[^\s<>()\[\]"'`]+|\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi
/** A bare host name ("collector.evil-example.net/in"): labels, a letter-only TLD, and what follows it. */
const HOST_RE = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24}))\b([/:?#])?/gi
/** TLDs a bare name is a host by, also without a path (file names like README.md or app.ts stay text). */
const COMMON_TLDS = new Set(['com', 'net', 'org', 'io', 'dev', 'app', 'co', 'ai', 'info', 'biz', 'xyz', 'me', 'eu', 'online', 'site', 'tech', 'cloud', 'page', 'link', 'click',
  'top', 'shop', 'store', 'live', 'news', 'blog', 'one', 'pro', 'tv', 'cc', 'ws', 'us', 'uk', 'de', 'fr', 'sk', 'cz', 'pl', 'at', 'ch', 'nl', 'be', 'it', 'es', 'ru', 'cn', 'in', 'br', 'ca', 'au', 'jp', 'ly', 'gg', 'to', 'su'])

/**
 * Security review: the text as a host check reads it: full-width and other compatibility characters folded (NFKC), and
 * the usual ways to hide a dot or a scheme undone ("evil[.]com", "evil (dot) com", "hxxps://").
 */
export function deobfuscate(text: string): string {
  return text.normalize('NFKC')
    .replace(/\s*(?:\[\s*(?:\.|dot)\s*\]|\(\s*(?:\.|dot)\s*\)|\{\s*(?:\.|dot)\s*\}|\s(?:dot|DOT)\s)\s*/g, '.')
    .replace(/\bh(?:xx|\*\*|tt)p(s?)(?:\[:\]|:)\/\//gi, 'http$1://')
}

/** The hosts a project knows: the server's own address, its websites and preview addresses. */
export function knownHosts(app: App, projectId: string | null): Set<string> {
  const out = new Set<string>()
  const add = (u: unknown) => { if (typeof u !== 'string' || !u) return; try { out.add(new URL(u.replace(/\{[^}]*\}/g, 'x')).hostname.toLowerCase().replace(/^www\./, '')) } catch { /* not a URL */ } }
  add(app.config.publicUrl)
  const p = projectId ? app.admin.project(projectId) : null
  if (p) {
    for (const s of p.settings.sites ?? []) { add(s.url); add(s.previewUrl) }
    add(p.settings.preview?.url)
  }
  return out
}

/**
 * What in a text looks like personal data or links to a host the project does not know. Phone numbers need at least
 * ten digits (or a leading + or 00 and eight), so dates, prices and years do not count.
 */
export function textProblems(app: App, projectId: string | null, text: string): TextProblem[] {
  const out: TextProblem[] = []
  for (const m of text.match(EMAIL) ?? []) out.push({ code: 'personal_data', message: `It contains an email address (${mask(m)})`, match: m })
  const withoutUrls = text.replace(URL_RE, ' ')
  for (const m of withoutUrls.match(PHONE) ?? []) {
    const digits = m.replace(/\D/g, '').length
    if (digits >= 10 || (/^\s*(\+|00)/.test(m) && digits >= 8)) out.push({ code: 'personal_data', message: `It contains what looks like a phone number (${mask(m)})`, match: m })
  }
  for (const m of text.match(IBAN) ?? []) if (/\d{6,}/.test(m.replace(/\s/g, ''))) out.push({ code: 'personal_data', message: `It contains what looks like a bank account number (${mask(m)})`, match: m })
  const hosts = knownHosts(app, projectId)
  const found = new Set<string>()
  const clean = deobfuscate(text)
  for (const m of clean.match(URL_RE) ?? []) {
    try { found.add(new URL(/^www\./i.test(m) ? `https://${m}` : m).hostname.toLowerCase()) } catch { /* not a URL */ }
  }
  // Bare host names too: with a path, port or query after them, three labels or more, or a common TLD.
  for (const m of clean.replace(EMAIL, ' ').replace(URL_RE, ' ').matchAll(HOST_RE)) {
    const name = m[1].toLowerCase(), tld = m[2].toLowerCase()
    if (m[3] || COMMON_TLDS.has(tld) || name.split('.').length >= 3) found.add(name)
  }
  for (const raw of found) {
    const host = raw.replace(/^www\./, '')
    if (![...hosts].some((h) => host === h || host.endsWith(`.${h}`))) out.push({ code: 'unknown_host', message: `It links to ${host}, a host this project does not know`, match: host })
  }
  return out
}
const mask = (s: string) => (s.length <= 6 ? '…' : `${s.slice(0, 3)}…${s.slice(-2)}`)

// ------------------------------------------------------------------------------------------------ proposals

export interface ProposeInput {
  level?: unknown; dataset?: unknown; agent?: unknown
  title?: unknown; body?: unknown; slug?: unknown; description?: unknown; activation?: unknown; appliesTo?: unknown; reason?: unknown
}
export interface ProposeVia {
  surface: ProposalInfo['via']
  runId?: string | null; threadId?: string | null
  /** The agent that proposes (its slug), when a run of it does. */
  agent?: { id: string; slug: string; name: string } | null
}

const bad = (code: string, message: string, hint: string, details?: unknown) => new SepareError(422, code, message, { hint, ...(details ? { details } : {}) })

/**
 * Propose an instruction (propose_instruction). level user: for the person the caller acts for; project, dataset,
 * agent: needs content:write there (a custom agent proposes for its own agent only). Refused: personal data, links to
 * unknown hosts, lock and replace, more than MAX_PENDING_PER_SCOPE pending in the scope. Nothing applies until a person
 * accepts it.
 */
export function proposeInstruction(app: App, access: Access, input: ProposeInput, via: ProposeVia, o: { dryRun?: boolean } = {}): SaveResult & { review: string } {
  const pid = access.projectId
  const level = input.level === undefined || input.level === null || input.level === '' ? 'project' : input.level
  if (!['user', 'project', 'dataset', 'agent'].includes(String(level))) {
    throw new SepareError(400, 'invalid_ai_instruction', `level: ${JSON.stringify(level)} cannot be proposed`, { details: { field: 'level' }, hint: 'Propose at level user (a preference of the person you act for), project, dataset or agent' })
  }
  let scope: InstructionScope
  if (level === 'user') {
    const userId = promptUser(access)
    if (!userId) throw new SepareError(403, 'forbidden', 'This credential acts for no person, so it cannot propose a personal preference', { hint: 'Propose a project note (level project) instead, or use a personal agent token or OAuth connection of the person' })
    scope = { level: 'user', userId }
  } else {
    const dataset = level === 'dataset' ? (typeof input.dataset === 'string' && input.dataset ? input.dataset : null) : null
    if (level === 'dataset' && !dataset) throw new SepareError(400, 'invalid_ai_instruction', 'dataset: a dataset proposal names its dataset', { details: { field: 'dataset' }, hint: 'Send { "level": "dataset", "dataset": "production", … }' })
    if (!can(access, 'content:write', dataset ?? undefined)) {
      throw new SepareError(403, 'forbidden', 'Proposing a project instruction needs content:write', { details: { required: 'content:write' }, hint: 'Ask an editor; or propose a preference for yourself with level user' })
    }
    if (level === 'agent') {
      const a = getAgent(app, pid, typeof input.agent === 'string' && input.agent ? input.agent : via.agent?.slug ?? '')
      if (via.agent && a.id !== via.agent.id) throw new SepareError(403, 'forbidden', 'An agent proposes instructions for itself only', { hint: `Leave agent out (it is ${via.agent.slug}), or propose at level project` })
      scope = { level: 'agent', projectId: pid, agentId: a.id }
    } else scope = level === 'dataset' ? { level: 'dataset', projectId: pid, dataset: dataset! } : { level: 'project', projectId: pid }
  }
  scope = checkScope(app, scope)
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const body = typeof input.body === 'string' ? input.body.trim() : ''
  if (body.length > MAX_PROPOSAL_BODY) throw bad('invalid_ai_instruction', `body: a proposal has at most ${MAX_PROPOSAL_BODY} characters (it has ${body.length})`, 'Keep a note to a few sentences: one convention or preference per proposal')
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 300) : null
  const problems = textProblems(app, scope.level === 'user' ? null : pid, [title, body, typeof input.description === 'string' ? input.description : '', reason ?? ''].join('\n'))
  const personal = problems.filter((p) => p.code === 'personal_data')
  if (personal.length) {
    throw bad('ai_proposal_personal_data', `The proposal is refused: ${personal[0].message}. Instructions are read by every AI of the ${scope.level === 'user' ? 'person' : 'project'}, so they never hold personal data`, 'Leave the personal data out: describe the rule, not the person (for example "Reply to press questions through the press contact on the About page")', { problems: personal.map((p) => ({ code: p.code, message: p.message })) })
  }
  const hosts = problems.filter((p) => p.code === 'unknown_host')
  if (hosts.length) {
    throw bad('ai_proposal_unknown_host', `The proposal is refused: ${hosts[0].message}. A remembered link to an outside site is a way to send data out of Separe`, 'Leave the link out, or ask a person to add the instruction themselves (a project admin in Settings › AI › Instructions; links to the project\'s own websites are allowed)', { hosts: [...new Set(hosts.map((h) => h.match))] })
  }
  for (const k of ['locked', 'replaces', 'enabled', 'expiresAt'] as const) if ((input as Record<string, unknown>)[k] !== undefined) throw new SepareError(400, 'invalid_ai_instruction', `${k} cannot be proposed`, { details: { field: k }, hint: 'The person who accepts the proposal decides it' })
  const store = instructionStore(app)
  const scopeId = scopeIdOf(scope)
  if (store.countPending(scope.level, scopeId) >= MAX_PENDING_PER_SCOPE) {
    throw new SepareError(409, 'ai_proposal_limit', `${MAX_PENDING_PER_SCOPE} proposals already wait for a decision here`, { hint: scope.level === 'user' ? 'The person accepts or rejects them in Account › AI first' : 'A project admin accepts or rejects them in Settings › AI › Instructions › Proposed first' })
  }
  // One slug per scope: a proposal takes the next free one ("tone", "tone-2").
  let slug = typeof input.slug === 'string' && input.slug ? input.slug : slugOf(title.slice(0, MAX_TITLE) || 'note')
  for (let n = 2; store.bySlug(scope.level, scopeId, slug); n++) slug = `${slugOf(String(input.slug || title || 'note')).slice(0, 44)}-${n}`
  const activation = input.activation ?? 'always'
  if (!(ACTIVATIONS as readonly unknown[]).includes(activation)) throw new SepareError(400, 'invalid_ai_instruction', `activation must be one of ${ACTIVATIONS.join(', ')}`, { details: { field: 'activation' } })
  const p = access.principal
  const proposal: ProposalInfo = {
    // Security review: the person's name, never their email address; userId: the person behind the credential (erasure, export).
    by: principalKey(p), userId: personOf(access),
    byLabel: via.agent ? via.agent.name : p.kind === 'user' || p.kind === 'personal' ? `${p.user.name && !p.user.name.includes('@') ? p.user.name : 'A member'}${via.surface === 'assistant' ? ' (assistant)' : ' via AI'}` : p.kind === 'token' ? p.token.label || 'API token' : null,
    via: via.surface, agent: via.agent?.slug ?? null, runId: via.runId ?? null, threadId: via.threadId ?? null, projectId: pid, reason, at: nowIso(),
  }
  const editor: Editor = { actor: access, principal: p }
  const r = saveInstruction(app, editor, scope, {
    slug, title, body, activation, ...(input.description !== undefined ? { description: input.description } : {}), ...(input.appliesTo !== undefined ? { appliesTo: input.appliesTo } : {}),
    expiresAt: new Date(Date.now() + PROPOSAL_DAYS * 86_400_000).toISOString(),
  }, null, { dryRun: o.dryRun, propose: proposal })
  const review = scope.level === 'user' ? 'The person accepts or rejects it in Account › AI (Studio)' : 'A project admin accepts or rejects it in Settings › AI › Instructions › Proposed (Studio)'
  return { ...r, review }
}

/** Is the caller a person at a keyboard (a Studio session), not an agent credential or a token? Accepting needs one. */
export function isPerson(access: Pick<Access, 'principal'>): boolean {
  const p = access.principal
  return p.kind === 'user' && !p.agent && !p.seeAs
}
export const needsPerson = () => new SepareError(403, 'ai_proposal_needs_person', 'Only a person accepts a proposed instruction: an agent or a token cannot', {
  hint: 'Open the proposal in the Studio and accept it there (Settings › AI › Instructions › Proposed, or Account › AI for your own preferences); an agent may reject one',
})

const EDIT_KEYS = ['slug', 'title', 'description', 'body', 'activation', 'appliesTo', 'enabled', 'expiresAt']

/** Accept a pending instruction, with the reviewer's edits (title, body, activation, …, expiresAt). */
export function acceptProposal(app: App, editor: Editor, scope: InstructionScope, id: string, edits: unknown, o: { dryRun?: boolean } = {}): SaveResult {
  const prev = getInScope(app, checkScope(app, scope), id)
  if (prev.status !== 'pending') throw new SepareError(409, 'ai_instruction_not_pending', `Instruction ${id} is not a proposal (it is active)`, { hint: 'Change it with PUT …/ai/instructions/<id>' })
  const e = isObj(edits) ? edits : {}
  const unknown = Object.keys(e).filter((k) => !EDIT_KEYS.includes(k))
  if (unknown.length) throw new SepareError(400, 'invalid_ai_instruction', `${unknown[0]}: cannot be changed when accepting (fields: ${EDIT_KEYS.join(', ')})`, { details: { field: unknown[0] } })
  // The proposal's 30-day expiry is not the instruction's: it is kept only when the reviewer sets one.
  return saveInstruction(app, editor, scope, { ...e, expiresAt: e.expiresAt ?? null }, id, { accept: true, dryRun: o.dryRun })
}

/** Reject (delete) a pending instruction; the activity log keeps the decision (never the text). */
export function rejectProposal(app: App, editor: Editor, scope: InstructionScope, id: string, reason?: unknown) {
  const prev = getInScope(app, checkScope(app, scope), id)
  if (prev.status !== 'pending') throw new SepareError(409, 'ai_instruction_not_pending', `Instruction ${id} is not a proposal (it is active)`, { hint: 'Delete an active instruction with DELETE …/ai/instructions/<id>' })
  instructionStore(app).delete(id)
  record(app, editor, 'ai.instruction_rejected', prev, typeof reason === 'string' && reason.trim() ? { reason: reason.trim().slice(0, 300) } : {})
  return { rejected: true, id, slug: prev.slug }
}

/** Delete proposals nobody decided within PROPOSAL_DAYS (the hourly job). */
export function sweepProposals(app: App, now = nowIso()): number {
  const store = instructionStore(app)
  const gone = store.expiredPending(now)
  const editor: Editor = { actor: { kind: 'system', id: null, label: 'Separe' } as never, principal: { kind: 'anonymous' } as never }
  for (const i of gone) { store.delete(i.id); record(app, editor, 'ai.instruction_expired', i) }
  return gone.length
}

/** The hourly sweep of expired proposals (main.ts). */
export function startAiMemoryJobs(app: App) {
  return app.jobs.every('ai-proposals', { intervalMs: 60 * 60_000, firstMs: 120_000, module: 'ai', run: () => { sweepProposals(app) } })
}

// ------------------------------------------------------------------------------------------------ the account

/**
 * A person's preferences and the proposals waiting for them (Account › AI), with the reads of them by instance admins
 * (adminReads, newest first): the person sees every time someone else read them.
 */
export function listPreferences(app: App, userId: string) {
  const rows = instructionStore(app).ofUser(userId)
  const view = (i: Instruction) => instructionView(i, { state: i.status === 'pending' ? 'pending' : isExpired(i) ? 'expired' : i.enabled ? 'active' : 'disabled' })
  return { instructions: rows.filter((i) => i.status === 'active').map(view), proposals: rows.filter((i) => i.status === 'pending').map(view), adminReads: preferenceReads(app, userId) }
}

// ------------------------------------------------------------------------------------------------ the audited read
/** TES-551 (design §7.2): the activity action of an instance admin's read of a person's AI preferences. */
export const PREFERENCES_READ = 'user.ai_preferences_read'
export const MAX_READ_REASON = 300
const READS_SHOWN = 20

/** The last reads of a person's preferences by instance admins: when, who (name and email), why. */
export function preferenceReads(app: App, userId: string) {
  return app.activity.store.aboutUser(userId, [PREFERENCES_READ], { offset: 0, limit: READS_SHOWN }).events.map((e) => ({
    at: e.ts, by: e.actor.kind === 'agent' ? e.actor.onBehalfOf?.name ?? e.actor.label : e.actor.label, via: e.actor.kind === 'agent' ? e.actor.label : null,
    reason: typeof e.details?.reason === 'string' ? e.details.reason : null,
  }))
}

/**
 * An instance admin reads a person's AI preferences and proposals (support, an abuse report): with a reason, recorded
 * as user.ai_preferences_read on the person, who sees it in Account › AI. Not while seeing Separe as another user.
 */
export function readUserPreferences(app: App, principal: Principal, userId: string, reason: unknown) {
  if (principal.kind === 'user' && principal.seeAs) throw new SepareError(403, 'forbidden', 'Not while you see Separe as another user', { hint: 'Exit "See as" and read the preferences as yourself' })
  const why = typeof reason === 'string' ? reason.trim() : ''
  if (why.length < 3 || why.length > MAX_READ_REASON) {
    throw new SepareError(400, 'bad_request', `Say why you read this person's AI preferences (3 to ${MAX_READ_REASON} characters)`, { details: { field: 'reason' }, hint: 'Send ?reason=<why>, e.g. "Support request: the assistant answers in the wrong language". The person sees the reason in Account › AI' })
  }
  const user = app.admin.userById(userId)
  if (!user) throw notFound('User', 'GET /v1/instance/users lists the users with their ids (MCP call_api)')
  const { instructions, proposals } = listPreferences(app, user.id)
  app.activity.record({ action: PREFERENCES_READ, actor: principal, target: { type: 'user', id: user.id, label: user.email }, details: { reason: why, preferences: instructions.length, proposals: proposals.length } })
  return { user: { id: user.id, email: user.email, name: user.name ?? null }, instructions, proposals, adminReads: preferenceReads(app, user.id) }
}

/**
 * The AI data of a person, for their account export (GET /v1/auth/ai/export): preferences and proposals, feedback,
 * and their assistant threads with the messages. Nothing of other people, and nothing of an organization the person's
 * session does not open (TES-582), nor of one a credential of theirs does
 * not reach.
 */
export function accountAiData(app: App, p: Extract<Principal, { kind: 'user' }>) {
  const userId = p.user.id
  const inside = (projectId: unknown) => reachesRow(app, p, (projectId as string | null) ?? null)
  const db = app.admin.db
  const prefs = listPreferences(app, userId)
  const feedback = (stmt(db, 'SELECT project_id, target, rating, comment, created_at, updated_at FROM ai_feedback WHERE user_id = ? ORDER BY created_at').all(userId) as Record<string, unknown>[])
    .filter((r) => inside(r.project_id))
    .map((r) => ({ projectId: r.project_id, target: r.target, rating: r.rating, comment: r.comment ?? null, createdAt: r.created_at, updatedAt: r.updated_at }))
  const threads = (stmt(db, 'SELECT id, project_id, dataset, title, surface, plan, created_at, updated_at FROM ai_threads WHERE user_id = ? ORDER BY created_at').all(userId) as Record<string, unknown>[]).filter((t) => inside(t.project_id)).map((t) => ({
    id: t.id, projectId: t.project_id, dataset: t.dataset, title: t.title, surface: t.surface, ...(t.plan ? { plan: parseJsonColumn(t.plan, null) } : {}), createdAt: t.created_at, updatedAt: t.updated_at,
    // TES-776: where the person asked each question, when the Studio sent it.
    messages: (stmt(db, 'SELECT role, content, location, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY seq').all(String(t.id)) as Record<string, unknown>[])
      .map((m) => ({ role: m.role, content: m.content, ...(m.location ? { location: parseJsonColumn(m.location, null) } : {}), createdAt: m.created_at })),
  }))
  // The project instructions this person proposed (through the assistant, or an agent credential of theirs).
  const proposed = proposalsBy(app, userId).filter(({ i }) => (i.projectId ? inside(i.projectId) : inOrganizationScope(p, i.organizationId))).map(({ i }) => ({ id: i.id, projectId: i.projectId, level: i.level, slug: i.slug, title: i.title, body: i.body, status: i.status, proposedAt: i.proposal?.at ?? null, reason: i.proposal?.reason ?? null }))
  return { exportedAt: nowIso(), userId, preferences: prefs.instructions.map(exportable), proposals: prefs.proposals.map(exportable), adminReads: prefs.adminReads, proposed, feedback, threads }
}

/**
 * Security review: the non-user-level instructions a person proposed, through a session (by user:<id>) or a personal
 * credential of theirs (proposal.userId), with their proposal info.
 */
function proposalsBy(app: App, userId: string): { i: Instruction; info: ProposalInfo }[] {
  const key = `user:${userId}`
  const rows = stmt(app.admin.db, `SELECT id FROM ai_instructions WHERE level <> 'user' AND proposal LIKE ?`).all(`%${userId}%`) as { id: string }[]
  const out: { i: Instruction; info: ProposalInfo }[] = []
  for (const r of rows) {
    const i = instructionStore(app).get(String(r.id))
    if (i?.proposal && (i.proposal.by === key || i.proposal.userId === userId)) out.push({ i, info: i.proposal })
  }
  return out
}
const exportable = (i: ReturnType<typeof instructionView>) => ({ id: i.id, slug: i.slug, title: i.title, body: i.body, appliesTo: i.appliesTo, enabled: i.enabled, status: i.status, origin: i.origin, expiresAt: i.expiresAt, lastUsedAt: i.lastUsedAt, createdAt: i.createdAt, updatedAt: i.updatedAt })

/**
 * GDPR (design §7.3): a deleted account takes its preferences, its feedback and the proposals it made that nobody
 * decided; accepted instructions it proposed lose the name of the proposer.
 */
export function eraseUserAi(app: App, userId: string) {
  const store = instructionStore(app)
  store.deleteForUser(userId)
  assistantAttachments(app).deleteForUser(userId) // TES-770: the files they attached in the assistant
  const db = app.admin.db
  stmt(db, 'DELETE FROM ai_feedback WHERE user_id = ?').run(userId)
  for (const { i, info } of proposalsBy(app, userId)) {
    if (i.status === 'pending') store.delete(i.id)
    else stmt(db, 'UPDATE ai_instructions SET proposal = ? WHERE id = ?').run(JSON.stringify({ ...info, by: null, byLabel: null, userId: null, threadId: null }), i.id)
  }
}

/** The account deletion hook (App start). */
export function installAiMemory(app: App) {
  app.admin.deletion.user.add('ai-memory', (id) => { try { eraseUserAi(app, id) } catch (e) { console.error('[separe] erasing AI preferences failed:', (e as Error).message) } })
}
