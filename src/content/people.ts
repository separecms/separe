// TES-476: who a person value names, for the reader of a document. Person values ({ _type: "userRef", id } fields,
// such as the Notion-style `owner`, and extra properties of kind "person", which hold the id) are stored as user ids.
// get_document { format: "text" } and the rows of a view (query_view, the Studio's databases) add `people`: one entry per id in the answer.
// What a caller learns follows the profile rules of 0.62 (ProfileService.viewerInProject):
//  - people in the project (Studio sessions, personal agent credentials) and admins see the names members see, with the
//    avatar when members may see it; an id whose account is gone, or who left the project, is "Former member";
//  - a project token is a `public` viewer: a person's display name and avatar only when the project profile is public
//    and those fields are public, never the account name; otherwise "Member" for every id, members and non-members
//    alike, so a token cannot use person values to find out who works on the project (no `former` for tokens).
// Never an email (TES-218, 0.76: emails are for Studio sessions). GROQ keeps the stored ids (`->` reads a public profile).
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import type { Project, User } from '../store/types.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { moduleEnabled } from '../modules.ts'
import { profiles } from '../profiles/service.ts'
import { pickerEmails } from '../identity/member-view.ts'

/** TES-538: what a person whose account is gone is called, as an author, in a mention, as a person value. */
export const FORMER_MEMBER = 'Former member'
/** A member without a name (the account has only an email, which agents never get). */
export const UNNAMED_MEMBER = 'Member'

export interface PersonLabel {
  name: string
  /** The profile picture (profiles module on, when the caller may see it). */
  avatar?: string
  /** The account is gone, or the person is no longer a member of the project (never for a project token). */
  former?: true
}

export interface People {
  /** The label of one id (cached). */
  label(id: string): PersonLabel
  /** Add every person id found in `value` (user references at any depth up to 4). */
  collect(value: unknown): void
  /** The labels of every id seen so far, for the answer (undefined when none). */
  map(): Record<string, PersonLabel> | undefined
}

/**
 * User references in a value: { _type: "userRef", id } at any depth up to 4 (arrays, objects). TES-482 (N3): and the
 * people mentioned in rich text ({ _type: "mention", user } in a block's children).
 */
export function userRefIds(value: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 4 || value === null || typeof value !== 'object') return out
  if (Array.isArray(value)) { for (const x of value) userRefIds(x, out, depth + 1); return out }
  const o = value as Record<string, unknown>
  if (o._type === 'userRef' && typeof o.id === 'string' && o.id) { out.add(o.id); return out }
  if (o._type === 'mention' && o._ref === undefined && typeof o.user === 'string' && o.user) { out.add(o.user); return out }
  for (const v of Object.values(o)) if (isObj(v) || Array.isArray(v)) userRefIds(v, out, depth + 1)
  return out
}

/** TES-985: the value with one person in the place of another (null: taken out); a list keeps each person once. */
export function replacePerson(v: unknown, from: string, to: string | null): unknown {
  if (Array.isArray(v)) {
    const had = new Set(v.filter((x) => isObj(x) && x._type === 'userRef').map((x) => (x as Obj).id))
    return v.map((x) => (isObj(x) && x._type === 'userRef' && x.id === from && to !== null && had.has(to) ? undefined : replacePerson(x, from, to))).filter((x) => x !== undefined)
  }
  if (!isObj(v)) return v
  if (v._type === 'userRef') return v.id !== from ? v : to === null ? undefined : { ...v, id: to }
  const out: Obj = {}
  for (const [k, x] of Object.entries(v)) { const y = replacePerson(x, from, to); if (y !== undefined) out[k] = y }
  return out
}

/** A name that is an email address (some accounts are named so) is never shown: emails are for Studio sessions. */
const looksLikeEmail = (name: string, email: string) => name.trim().toLowerCase() === email.toLowerCase() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name.trim())

/** Only people (and their agents) and API tokens of the project get names; anonymous readers of a public dataset do not. */
export const seesPeople = (p: Principal): boolean => p.kind !== 'anonymous'

/** The person labels of one project, for one answer, as `access` may see them. */
export function people(app: App, project: Project, access: Access): People {
  const seen = new Map<string, PersonLabel>()
  const svc = profiles(app) // the viewer rules hold whether or not the profiles module is on
  const on = moduleEnabled(app, 'profiles', project.id)
  const shown = (n: unknown, email: string): string | undefined => (typeof n === 'string' && n.trim() && !looksLikeEmail(n, email) ? n.trim() : undefined)
  const label = (id: string): PersonLabel => {
    const hit = seen.get(id)
    if (hit) return hit
    const user = app.admin.userById(id)
    const viewer = svc.viewerInProject(access, id)
    let out: PersonLabel
    if (viewer === 'public') {
      // A project token: the public profile only (the module on, a member whose project profile is public), its
      // display name when that field is public, never the account name. Anything else is the same neutral label.
      const member = user && app.identity.store.grant(project.id, user.id) ? user : null
      const view = on && member ? svc.projectView(project, member, 'public') : null
      const display = view && view.name ? shown(svc.store.account(member!.id).data.displayName, member!.email) : undefined
      const avatar = view?.avatar?.url
      out = { name: display ?? UNNAMED_MEMBER, ...(avatar ? { avatar } : {}) }
    } else if (!user || !app.identity.userAccess(project.id, user)) out = { name: FORMER_MEMBER, former: true }
    else {
      // The name this viewer sees (the profile's display name when visible, else the account name); the avatar when visible.
      const view = on ? svc.accountView(user, viewer) : null
      const avatar = view?.avatar?.url
      out = { name: shown(view?.name, user.email) ?? shown(user.name, user.email) ?? UNNAMED_MEMBER, ...(avatar ? { avatar } : {}) }
    }
    seen.set(id, out)
    return out
  }
  return {
    label,
    collect: (value) => { for (const id of userRefIds(value)) label(id) },
    map: () => (seen.size ? Object.fromEntries(seen) : undefined),
  }
}

/**
 * The people a caller may mention in a project: its members and the administrators of its organization, kept when
 * `mayRead` says they can read the thing mentioned in. Emails as the members list shows them (TES-865: admins and
 * editors in the Studio, or every Studio session when the project shows them); everyone else, agents and tokens
 * included, gets ids and the names of `people()` (never an email).
 */
export function mentionable(app: App, project: Project, access: Access, mayRead: (u: User) => boolean): { id: string; name: string; email?: string }[] {
  const emails = pickerEmails(access, project.settings) // TES-865 (src/identity/member-view.ts)
  const users = new Map<string, User>()
  for (const m of app.admin.members(project.id)) users.set(m.id, m)
  const oid = app.identity.orgs.ofProject(project.id)
  if (oid) for (const m of app.identity.orgs.members(oid)) {
    if (m.role !== 'administrator' || users.has(m.userId)) continue
    const u = app.admin.userById(m.userId)
    if (u) users.set(u.id, u)
  }
  const labels = emails ? null : people(app, project, access)
  return [...users.values()].filter(mayRead)
    .map((u) => (labels ? { id: u.id, name: labels.label(u.id).name } : { id: u.id, name: u.name || u.email, email: u.email }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}
