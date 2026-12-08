// TES-743 (F4): what a caller learns about the other members of a project. Project admins (and the instance admin) manage
// the members and see their accounts: status, whether a member is an instance admin, the second factor, when they last
// signed in, when the email was confirmed. Everyone else who may list the members (a person with content:read) gets
// what pickers, assignees and names need: id, name, role and joined date, plus the email for a person signed in to the
// Studio (pickers show it next to the name and search by it, and it names an account without a name). Agents acting
// for a non-admin get no emails (src/content/people.ts: emails are for Studio sessions).
import type { Access } from '../auth/permissions.ts'
import { can, isSuperadmin } from '../auth/permissions.ts'
import type { MemberRow } from '../store/sqlite/identity-store.ts'

/** Does the caller see the members' account details (status, instance admin, second factor, sign-ins)? */
export const seesMemberAccounts = (a: Access): boolean => can(a, 'admin') || isSuperadmin(a.principal)

/** Does the caller see the members' email addresses? */
export const seesMemberEmails = (a: Access): boolean =>
  seesMemberAccounts(a) || (a.principal.kind === 'user' && !a.principal.agent)

/** The member row as a caller without member management sees it (admins get the row as it is). */
export function memberForNonAdmin(m: MemberRow, emails: boolean) {
  return {
    id: m.id, name: m.name, names: m.names ?? null, ...(emails ? { email: m.email } : {}),
    role: m.role, roleId: m.roleId, roleName: m.roleName, roleSource: m.roleSource ?? null, joinedAt: m.joinedAt,
  }
}
