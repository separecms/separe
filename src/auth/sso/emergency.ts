// TES-582: while an organization requires single sign-on, at least one of its administrators can still sign in the old
// way: an own sign-in (a password, or a link by email where the server sends them) and a second factor. The people of
// the organization cannot take the last one away by accident. An instance admin can (an account that was taken over has
// to be stopped at once): Single sign-on then says that nobody is left, and `separe-server organizations sso off` helps.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { SsoConnection } from './store.ts'
import { SepareError } from '../../lib/errors.ts'
import { magicLinkUsable, passwordSignInEnabled } from '../sign-in-methods.ts'
import { emergencyReady } from './reach.ts'

/** What an emergency administrator lacks, or null when they are ready. */
export function emergencyProblem(app: App, organizationId: string, userId: string): 'unknown' | 'not_administrator' | 'inactive' | 'two_factor' | 'no_sign_in' | null {
  const u = app.admin.userById(userId)
  if (!u) return 'unknown'
  if (u.status !== 'active') return 'inactive'
  if (app.identity.orgs.role(organizationId, userId) !== 'administrator') return 'not_administrator'
  const password = passwordSignInEnabled(app) && !!app.admin.userByEmail(u.email)?.passwordHash
  if (!password && !magicLinkUsable(app)) return 'no_sign_in'
  return emergencyReady(app, organizationId, userId) ? null : 'two_factor'
}
export const readyEmergency = (app: App, c: Pick<SsoConnection, 'organizationId' | 'join'>, except?: string): string[] =>
  c.join.emergency.filter((id) => id !== except && !emergencyProblem(app, c.organizationId, id))

/** 409 when the change would take the last ready emergency administrator of an organization that requires single sign-on. */
export function assertNotLastEmergency(app: App, user: Pick<User, 'id'>, organizationId?: string): void {
  for (const c of app.sso.connections()) {
    if (!c.required || !c.enabled || (organizationId && c.organizationId !== organizationId)) continue
    if (!c.join.emergency.includes(user.id) || emergencyProblem(app, c.organizationId, user.id) || readyEmergency(app, c, user.id).length) continue
    const name = app.identity.orgs.get(c.organizationId)?.name ?? c.organizationId
    throw new SepareError(409, 'sso_last_emergency', `This is the last administrator of "${name}" who can sign in without single sign-on`, {
      details: { organizationId: c.organizationId, userId: user.id }, hint: 'Choose another emergency administrator with two-factor authentication first (Organization settings › Single sign-on), or stop requiring single sign-on' })
  }
}
