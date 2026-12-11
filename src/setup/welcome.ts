// TES-778: a person's first minutes in the Studio. The welcome dialog (by role), the optional "Connect your agent" step
// and the "what is where" tour are the Studio's (admin/src/components/onboarding/); this file keeps what the person has
// seen, per person on the server, so the welcome never repeats on another device. One row per person in the admin
// `meta` table (`onboarding:person:<userId>`, read one by one like the checklist's rows; no migration).
//
// Who sees the welcome: every account created after this feature first ran on the server (`welcome.since`, stored at
// the first start), anyone whose welcome was reset (by themselves from Help, or by a project admin in Settings ›
// Members), and a person who accepts an invitation and has not seen it yet. Accounts that existed before the upgrade
// start as "seen". Routes: src/server/routes/onboarding.ts. Guide: docs/guides/studio.md#your-first-minutes.
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'

/** When the server first ran with the welcome: accounts created before it start as having seen it. */
export const WELCOME_SINCE_KEY = 'welcome.since'
const key = (userId: string) => `onboarding:person:${userId}`

export const WELCOME_STATUSES = ['done', 'skipped'] as const
export const AGENT_STATUSES = ['connected', 'skipped'] as const
type Status = (typeof WELCOME_STATUSES)[number]
type AgentStatus = (typeof AGENT_STATUSES)[number]
/** At most this many tour step ids are kept (the Studio's tour has five). */
const MAX_STEPS = 20
const STEP_ID = /^[a-z][a-z0-9-]{0,39}$/

/** The stored row. Every field is optional: an empty object is "nothing seen yet". */
interface Stored {
  /** The welcome is due again (a reset, an invitation). Cleared when the person finishes or skips it. */
  pending?: true
  welcome?: Status; welcomeAt?: string
  tour?: Status; tourAt?: string
  agent?: AgentStatus; agentAt?: string
  /** The tour steps the person has seen. */
  steps?: string[]
  resetAt?: string
  /** Who reset it: the person themselves, or the id of the admin. */
  resetBy?: string
}

/** What GET /v1/auth/onboarding answers. */
export interface WelcomeState {
  /** Should the Studio open the welcome now? */
  due: boolean
  welcome: { status: Status | null; at: string | null }
  tour: { status: Status | null; at: string | null; seen: string[] }
  agent: { status: AgentStatus | null; at: string | null }
  resetAt: string | null
}

const read = (app: Pick<App, 'admin'>, userId: string): Stored | undefined => app.admin.settings.get<Stored>(key(userId))

/** Stores `welcome.since` on the first start, and erases a deleted account's row with the account. */
export function installWelcome(app: App) {
  // Compare-and-set: of several processes starting at once, the first one's time stays. A database that refuses writes
  // at start (a read-only check) leaves it for the next start.
  try { if (app.admin.settings.get(WELCOME_SINCE_KEY) === undefined) app.admin.settings.compareAndSet(WELCOME_SINCE_KEY, null, JSON.stringify(new Date().toISOString())) } catch { /* next start */ }
  const deleteUser = app.admin.deleteUser.bind(app.admin)
  app.admin.deleteUser = (id) => { try { app.admin.settings.delete(key(id)) } catch { /* the account goes anyway */ } deleteUser(id) }
}

/** The person's state. With no row, the welcome is due for an account created since the server has had it. */
export function welcomeState(app: Pick<App, 'admin'>, user: Pick<User, 'id' | 'createdAt'>): WelcomeState {
  const s = read(app, user.id)
  const since = app.admin.settings.get<string>(WELCOME_SINCE_KEY)
  const fresh = !s && (!since || Date.parse(user.createdAt) >= Date.parse(since))
  return {
    due: s?.pending === true || fresh,
    welcome: { status: s?.welcome ?? null, at: s?.welcomeAt ?? null },
    tour: { status: s?.tour ?? null, at: s?.tourAt ?? null, seen: s?.steps ?? [] },
    agent: { status: s?.agent ?? null, at: s?.agentAt ?? null },
    resetAt: s?.resetAt ?? null,
  }
}

const bad = (message: string, hint: string) => new SepareError(400, 'bad_request', message, { hint })

/**
 * PATCH /v1/auth/onboarding: `welcome` and `tour` ("done" or "skipped"), `agent` ("connected" or "skipped"), `seen`
 * (tour step ids to add). `null` puts a field back to "not yet". Finishing or skipping the welcome ends `pending`.
 * Everything is checked before anything is stored.
 */
export function updateWelcome(app: Pick<App, 'admin'>, user: Pick<User, 'id' | 'createdAt'>, body: Record<string, unknown>): WelcomeState {
  const allowed = ['welcome', 'tour', 'agent', 'seen']
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k))
  if (unknown.length) throw bad(`Unknown field: ${unknown.join(', ')}`, 'Send welcome, tour ("done" or "skipped"), agent ("connected" or "skipped") or seen (tour step ids)')
  const status = (name: 'welcome' | 'tour', v: unknown) => {
    if (v !== undefined && v !== null && !(WELCOME_STATUSES as readonly unknown[]).includes(v)) throw bad(`${name} must be "done", "skipped" or null`, `PATCH { "${name}": "done" } after the person finished it, "skipped" when they closed it`)
  }
  status('welcome', body.welcome); status('tour', body.tour)
  if (body.agent !== undefined && body.agent !== null && !(AGENT_STATUSES as readonly unknown[]).includes(body.agent)) throw bad('agent must be "connected", "skipped" or null', 'PATCH { "agent": "connected" } after the first call of the person\'s agent arrived')
  if (body.seen !== undefined && (!Array.isArray(body.seen) || body.seen.some((x) => typeof x !== 'string' || !STEP_ID.test(x)))) throw bad('seen must be a list of tour step ids', 'Step ids are lowercase words with dashes, such as "nav-content"')
  const now = new Date().toISOString()
  const s: Stored = { ...(read(app, user.id) ?? {}) }
  const set = <K extends 'welcome' | 'tour' | 'agent'>(k: K, v: unknown) => {
    if (v === undefined) return
    if (v === null) { delete s[k]; delete s[`${k}At`] } else { (s as Record<string, unknown>)[k] = v; s[`${k}At`] = now }
  }
  set('welcome', body.welcome); set('tour', body.tour); set('agent', body.agent)
  if (body.welcome) delete s.pending
  if (Array.isArray(body.seen)) s.steps = [...new Set([...(s.steps ?? []), ...(body.seen as string[])])].slice(0, MAX_STEPS)
  app.admin.settings.set(key(user.id), s)
  return welcomeState(app, user)
}

/** Start over: the welcome and the tour show again at the next visit (Help › Welcome and tour, Settings › Members). */
export function resetWelcome(app: Pick<App, 'admin'>, userId: string, by: string) {
  app.admin.settings.set(key(userId), { pending: true, resetAt: new Date().toISOString(), resetBy: by } satisfies Stored)
}

/** An accepted invitation: the welcome is due unless the person has already finished or skipped it. */
export function welcomeOnInvite(app: Pick<App, 'admin'>, userId: string) {
  const s = read(app, userId)
  if (!s?.welcome) app.admin.settings.set(key(userId), { ...(s ?? {}), pending: true } satisfies Stored)
}
