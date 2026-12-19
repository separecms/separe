// TES-743 (F4): what a caller learns about the other members of a project. Project admins (and the instance admin) manage
// the members and see their accounts: status, whether a member is an instance admin, the second factor, when they last
// signed in, when the email was confirmed. Everyone else who may list the members (a person with content:read) gets
// what pickers, assignees and names need: id, name, role and joined date.
// TES-865 (owner, 2026-12-19): emails are for project admins and for people signed in to the Studio who may publish
// (editors run the workflow: they assign, approve and contact). Viewers and contributors see names only, unless the
// project shows emails to every member (settings.members.showEmails). Agents acting for a non-admin get no emails
// (src/content/people.ts: emails are for Studio sessions).
import type { Access } from '../auth/permissions.ts'
import { can, isSuperadmin, personOf } from '../auth/permissions.ts'
import type { MemberRow } from '../store/sqlite/identity-store.ts'
import type { ProjectSettings } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'

/** Does the caller see the members' account details (status, instance admin, second factor, sign-ins)? */
export const seesMemberAccounts = (a: Access): boolean => can(a, 'admin') || isSuperadmin(a.principal)

/** A person signed in to the Studio (not an agent acting as the person, not a token). */
const studioPerson = (a: Access): boolean => a.principal.kind === 'user' && !a.principal.agent

/** TES-865: does the project show every member's email to every member signed in to the Studio? */
export const showsMemberEmails = (settings: Pick<ProjectSettings, 'members'> | undefined): boolean => settings?.members?.showEmails === true

/** Does the caller see the members' email addresses? `settings`: the project's (settings.members.showEmails). */
export const seesMemberEmails = (a: Access, settings: Pick<ProjectSettings, 'members'> | undefined): boolean =>
  seesMemberAccounts(a) || (studioPerson(a) && (can(a, 'content:publish') || showsMemberEmails(settings)))

/** The emails in people pickers (mentions): as the members list shows them, and only in a Studio session (agents never). */
export const pickerEmails = (a: Access, settings: Pick<ProjectSettings, 'members'> | undefined): boolean => studioPerson(a) && seesMemberEmails(a, settings)

/** TES-865: settings.members, as PATCH /v1/projects/:pid and the settings file store it (400 invalid_member_settings). */
export function checkMemberSettings(v: unknown): ProjectSettings['members'] | null | undefined {
  if (v === undefined || v === null) return v
  const invalid = (message: string) => new SepareError(400, 'invalid_member_settings', message, { hint: '{ "members": { "showEmails": true } } shows every member\'s email to every member; false (the default) shows them to admins and editors only' })
  if (typeof v !== 'object' || Array.isArray(v)) throw invalid('settings.members must be an object')
  const unknown = Object.keys(v).filter((k) => k !== 'showEmails')
  if (unknown.length) throw invalid(`Unknown settings.members field: ${unknown.join(', ')} (allowed: showEmails)`)
  const show = (v as { showEmails?: unknown }).showEmails
  if (show !== undefined && typeof show !== 'boolean') throw invalid('settings.members.showEmails must be true or false')
  return show === undefined ? {} : { showEmails: show }
}

/** TES-865: does the caller see this member's email? `emails`: seesMemberEmails; a person always sees their own. */
export const seesEmailOf = (a: Access, emails: boolean, memberId: string): boolean => emails || personOf(a) === memberId

/** The member row as a caller without member management sees it (admins get the row as it is). */
export function memberForNonAdmin(m: MemberRow, emails: boolean) {
  return {
    id: m.id, name: m.name, names: m.names ?? null, ...(emails ? { email: m.email } : {}),
    role: m.role, roleId: m.roleId, roleName: m.roleName, roleSource: m.roleSource ?? null, joinedAt: m.joinedAt,
  }
}
