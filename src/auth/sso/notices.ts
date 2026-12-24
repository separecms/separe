// TES-582: who hears about single sign-on by email. Mails go out after the change and never fail it.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import { noticeAdministrators } from '../credential-power.ts'
import { securityNoticeEmail, ssoConfirmEmail } from '../../email/templates.ts'
import { emergencyReady } from './reach.ts'

const nameOf = (app: App, oid: string) => app.identity.orgs.get(oid)?.name ?? oid
export const settingsUrl = (app: App, organizationId: string) => `${app.config.publicUrl}/admin/organizations/${encodeURIComponent(organizationId)}/settings/single-sign-on`

const sending = new Set<Promise<unknown>>()
/** The notices on their way: the command line waits for them before its process ends. */
export const noticesSent = (): Promise<unknown> => Promise.allSettled([...sending])
/** A security notice to the administrators of the organization, the person who did it left out. */
export function tellAdministrators(app: App, organizationId: string, event: string, detail: string, o: { by?: User | null; except?: string; url?: string } = {}): void {
  const p: Promise<unknown> = Promise.resolve(noticeAdministrators(app, { organizations: [organizationId] }, event, detail, o.except, o.by ?? null, { url: o.url ?? settingsUrl(app, organizationId), label: 'Open Single sign-on' }))
    .catch((e) => console.error('[separe] single sign-on notice', (e as Error).message)).finally(() => sending.delete(p))
  sending.add(p)
}

/** The person's own notice that an identity of the provider now opens their account. */
export function tellLinked(app: App, user: User, organizationId: string): void {
  const org = nameOf(app, organizationId)
  void app.identity.mailer.send(securityNoticeEmail({
    to: user.email, event: `Your account opens with the single sign-on of ${org}`,
    detail: `Your Separe account is connected to your sign-in at ${org}. From now on you can sign in there; nothing else about your account changed.`,
    url: `${app.config.publicUrl}/admin/account/security`, buttonLabel: 'Open Account › Security',
    ifNotYou: `If this was not you, disconnect it in Account › Security and tell an administrator of ${org}.`,
    details: app.identity.details({ to: user.email, by: user.email, request: true }),
  })).catch((e) => console.error('[separe] single sign-on notice', (e as Error).message))
}

/** The link that proves the address of a first sign-in. Only the mail has the ticket; it works in the browser that signed in. */
export function sendConfirmation(app: App, organizationId: string, email: string, ticket: string, expiresInMs: number): void {
  const base = app.config.publicUrl.replace(/\/$/, '')
  void app.identity.mailer.send(ssoConfirmEmail({ to: email, url: `${base}/admin/sign-in/sso#confirm=${ticket}`, expiresInMs, organization: nameOf(app, organizationId), host: new URL(base).host,
    details: app.identity.details({ to: email, request: true }) }), { source: 'account', sensitive: true })
    .catch((e) => console.error('[separe] single sign-on confirmation: send', (e as Error).message))
}

/**
 * An emergency administrator signed in the old way while their organization requires single sign-on: recorded for the
 * organization and mailed to its administrators, the person included (they are the first to know when it was not them).
 */
export function noteEmergencySignIn(app: App, user: User): void {
  for (const c of app.sso.connections()) {
    if (!c.enabled || !c.required || !c.join.emergency.includes(user.id) || !emergencyReady(app, c.organizationId, user.id)) continue
    app.activity.record({ action: 'organization.sso_emergency_sign_in', organizationId: c.organizationId, projectId: null, actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { email: user.email } })
    tellAdministrators(app, c.organizationId, `${user.email} signed in to ${nameOf(app, c.organizationId)} without single sign-on`,
      `${user.email} is an emergency administrator of ${nameOf(app, c.organizationId)} and signed in with their own sign-in and second factor. If nobody expected this, look at Single sign-on and at the activity log.`, { by: user })
  }
}
