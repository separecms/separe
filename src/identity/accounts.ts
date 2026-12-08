// TES-673: creating an account with a password, the one way: POST /v1/instance/users and `separe-server users create`
// run the same checks, write the same activity entry and send the same notice about a new instance admin.
import type { App } from '../server/context.ts'
import type { ActivityInput } from '../activity/log.ts'
import type { User } from '../store/types.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isEmail } from '../email/mailer.ts'
import { noticeInstanceAdmins } from '../email/notices.ts'
import { hashPassword } from '../auth/password.ts'
import { requirePasswordSignIn } from '../auth/sign-in-methods.ts'
import { checkPassword } from './service.ts'

/**
 * The checks of a new account, before anything is written: a real address nobody has yet and, with a password, password
 * sign-in on (else nobody could use it) and the password rules. Returns the normalized address and the password
 * (null: the caller sends an invitation instead).
 */
export function checkNewAccount(app: App, b: { email?: unknown; password?: unknown }): { email: string; password: string | null } {
  const email = String(b.email ?? '').trim().toLowerCase()
  if (!isEmail(email)) throw badRequest('A valid email is required')
  if (app.admin.userByEmail(email)) throw new SepareError(409, 'user_exists', 'A user with that email exists', { hint: 'Use another address; a lost password is reset from the sign-in page or by an instance admin (Server admin › Users)' })
  if (b.password) requirePasswordSignIn(app, 'Setting a password') // TES-537: without a password the person gets an invitation
  return { email, password: b.password ? checkPassword(b.password) : null }
}

/**
 * Create the account checked by checkNewAccount: the user, the `user.created` activity entry and, for an instance
 * admin, the security notice to every instance admin (TES-596). `by` names who did it in that notice. `noticed`
 * settles when the notices were handed to the mail transport: a route does not wait for it, the CLI does.
 */
export async function createAccount(app: App, o: { email: string; password: string; name?: string; isInstanceAdmin?: boolean; actor: ActivityInput['actor']; by: string }): Promise<{ user: User; noticed: Promise<void> }> {
  const user = app.admin.createUser({ email: o.email, name: o.name ?? '', isInstanceAdmin: !!o.isInstanceAdmin, passwordHash: await hashPassword(o.password) })
  app.activity.record({ action: 'user.created', actor: o.actor, target: { type: 'user', id: user.id }, details: { email: o.email, instanceAdmin: !!o.isInstanceAdmin } })
  const noticed = user.isInstanceAdmin ? noticeInstanceAdmins(app, `${o.email} was made an instance admin`, `${o.by} created the account ${o.email} with instance admin rights on this server.`, o.by) : Promise.resolve()
  return { user, noticed }
}
