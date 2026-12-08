// TES-493: "See as another user" (docs/guides/access-control/members.md#see-as-another-user). An admin switches to a user from
// the user's page and uses the whole Studio as that person; the server applies that person's access to every request
// of this session (src/identity/see-as.ts). The Studio only starts it, shows the bar (components/app/SeeAs.tsx) and
// exits: both ends reload the page, so nothing fetched as one person is shown to the other.
import { api } from './api'
import { create } from '@/components/app/store'
import { storage } from './hooks'
import type { Me } from './types'
import { ORG_ROLE_INFO } from './organizations'

export interface SeeAsPerson { id: string; name: string; email: string }
/** GET /v1/see-as, and `seeAs` of /v1/auth/me (src/identity/see-as.ts seeAsView). */
export interface SeeAsState {
  id: string; admin: SeeAsPerson; user: SeeAsPerson; scope: 'instance' | 'organization' | 'project'
  project?: { id: string; name: string | null }; organization?: { id: string; name: string | null }
  readOnly: boolean; startedAt: string; expiresAt: string; secondsLeft: number
}

/** Who to see as, and where the admin's right comes from (instance admins need neither id). */
export interface SeeAsTarget { user: { id: string; name?: string | null; email: string }; projectId?: string; organizationId?: string; /** what the person is here, e.g. "Editor" */ role?: string | null }
/** The start dialog (rendered once by SeeAsHost). */
export const seeAsDialog = create<SeeAsTarget | null>(null)
export const openSeeAs = (t: SeeAsTarget) => seeAsDialog.set(t)

export const SEE_AS_MINUTES = [15, 30, 60, 120] as const
const RETURN_KEY = 'seeAsReturnTo'

export async function startSeeAs(t: SeeAsTarget, o: { minutes: number; allowChanges: boolean }): Promise<void> {
  await api('/v1/see-as', { body: { userId: t.user.id, projectId: t.projectId, organizationId: t.organizationId, minutes: o.minutes, allowChanges: o.allowChanges } })
  storage.set(RETURN_KEY, window.location.pathname + window.location.search)
  // A full load: every cache of this tab was filled as the admin. Open the project the admin was in, when there is one.
  window.location.assign(t.projectId ? `/admin/p/${encodeURIComponent(t.projectId)}` : '/admin/')
}

/** Exit and return to the page the mode was started from. */
export async function exitSeeAs(): Promise<void> {
  try { await api('/v1/see-as', { method: 'DELETE' }) } catch { /* ended already (time limit, signed out elsewhere): reload as whoever we are */ }
  leaveSeeAs()
}
/** The mode is over (exit, time limit): load the page the admin came from, as the admin. */
export function leaveSeeAs(): void {
  const back = storage.get<string | null>(RETURN_KEY, null)
  storage.set(RETURN_KEY, null)
  window.location.assign(back && back.startsWith('/admin') ? back : '/admin/')
}
export const setSeeAsChanges = (allow: boolean) => api<{ seeAs: SeeAsState }>('/v1/see-as', { method: 'PATCH', body: { allowChanges: allow } }).then((r) => r.seeAs)

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/**
 * The role of the person on the screen the admin is looking at: in the project of a project URL, in the organization
 * of an organization URL, "Instance admin" elsewhere when they are one. Null when the screen has no role to name.
 */
export function seeAsRoleLabel(me: Me, pathname: string): string | null {
  const pid = /^\/p\/([^/]+)/.exec(pathname)?.[1]
  if (pid) {
    const p = me.projects.find((x) => x.id === decodeURIComponent(pid))
    const custom = (p as { customRole?: { name: string } } | undefined)?.customRole?.name
    if (p) return custom ?? (p.role ? cap(String(p.role)) : null)
    return 'Not a member of this project'
  }
  const oid = /^\/organizations\/([^/]+)/.exec(pathname)?.[1]
  if (oid) {
    const o = me.organizations?.find((x) => x.id === decodeURIComponent(oid) || x.slug === decodeURIComponent(oid))
    if (!o) return 'Not in this organization'
    return o.role ? ORG_ROLE_INFO[o.role]?.title ?? cap(o.role) : 'Project member'
  }
  return me.user.isInstanceAdmin ? 'Instance admin' : null
}
