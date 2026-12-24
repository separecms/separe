// TES-582: why a sign-in with an organization's provider was refused. The administrator reads the sentence in the
// activity log and in the test's result; the person reads one of the few answers in PERSON and a reference to pass on,
// never which claim failed. No imports: the activity log's sentences use this table too.

/** What the person is told (the Studio's sign-in page has the words). */
export type PersonCode = 'expired' | 'cancelled' | 'unavailable' | 'not_allowed' | 'other_browser' | 'failed' | 'rate_limited'

const R = {
  // The way back to Separe.
  state_unknown: ['expired', 'The answer belongs to no sign-in that Separe started, or to one that is long over'],
  state_used: ['expired', 'The answer of the provider was used already'],
  state_expired: ['expired', 'The sign-in took longer than 10 minutes'],
  other_browser: ['other_browser', 'The sign-in was started in another browser'],
  other_connection: ['expired', 'The answer of this organization\'s provider came with a sign-in that was started for another organization. Nothing was sent on. If it happens again, somebody may be trying to misuse sign-ins of your people'],
  settings_changed: ['expired', 'The provider settings changed while the person was signing in'],
  connection_off: ['unavailable', 'Single sign-on is off'],
  other_session: ['expired', 'The person who started the test is no longer signed in in this browser'],
  rate_limited: ['rate_limited', 'Too many sign-ins were started from this network'],
  // The provider.
  provider_denied: ['cancelled', 'The provider did not let the person in, or they cancelled. Check that they are assigned to the app at the provider'],
  provider_error: ['failed', 'The provider answered with an error'],
  provider_unreachable: ['unavailable', 'Separe could not reach the provider'],
  provider_settings: ['unavailable', 'The provider\'s published settings cannot be used: they are not valid, or they name another issuer'],
  client_refused: ['failed', 'The provider refused the client ID or the client secret. A secret may have expired: make a new one at the provider and save it here'],
  code_refused: ['failed', 'The provider refused the code of this sign-in. Check that the redirect address at the provider is exactly the one shown in Separe'],
  // The ID token.
  id_token: ['failed', 'The provider\'s ID token is missing or not valid'],
  algorithm: ['failed', 'The ID token is signed in a way Separe does not accept (only RS, PS, ES and EdDSA signatures)'],
  signature: ['failed', 'The signature of the ID token does not match the provider\'s keys'],
  issuer: ['failed', 'The ID token was issued by another provider or tenant'],
  audience: ['failed', 'The ID token was issued for another app'],
  nonce: ['failed', 'The ID token belongs to another sign-in'],
  token_expired: ['failed', 'The ID token has expired, or the clocks of the provider and this server differ'],
  // The address.
  google_no_workspace: ['not_allowed', 'This Google account does not belong to a Google Workspace'],
  google_other_workspace: ['not_allowed', 'This Google account belongs to another Google Workspace'],
  email_missing: ['not_allowed', 'The provider sent no email address. Allow the email scope for the app at the provider'],
  email_not_verified: ['not_allowed', 'Google does not say that the email address is verified'],
  address_unproven: ['not_allowed', 'The provider does not say that the address belongs to the person, and this server cannot send them a link to confirm it. Let the provider send the claim email_verified, or set up email sending (Server admin › Email)'],
  mail_limit: ['rate_limited', 'Too many links to confirm an address were sent for this person or to this address. Wait an hour, or let the provider send the claim email_verified'],
  domain_not_verified: ['not_allowed', 'The email address is not at one of the verified domains'],
  // The account.
  removed: ['not_allowed', 'The person was removed from the organization. Invite them to let them in again'],
  not_invited: ['not_allowed', 'Only invited people may join. Invite the person, or let everybody of your domains join'],
  no_seat: ['not_allowed', 'The organization has no free seat (its limit of members)'],
  account_disabled: ['not_allowed', 'The Separe account is disabled'],
  address_taken: ['not_allowed', 'The account with this address is connected to another person of the provider. If the address was given to somebody new, disconnect the old person in Single sign-on › People first'],
} as const satisfies Record<string, readonly [PersonCode, string]>

export type SsoReason = keyof typeof R
export const isSsoReason = (v: unknown): v is SsoReason => typeof v === 'string' && Object.hasOwn(R, v)
export const personCode = (r: SsoReason): PersonCode => R[r][0]
export const reasonText = (r: SsoReason): string => R[r][1]

/** A sign-in that does not go through. `detail`: the provider's own error code, for the administrator. */
export class SsoRefusal extends Error {
  reason: SsoReason
  detail: string | null
  constructor(reason: SsoReason, detail?: unknown) {
    super(R[reason][1])
    this.reason = reason
    this.detail = typeof detail === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(detail) ? detail : null
  }
}
