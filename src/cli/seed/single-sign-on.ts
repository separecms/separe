// TES-582: Organization settings › Single sign-on in the demo: set up as far as it goes without a provider, and off. The
// provider is an address that never answers (RFC 2606), so nobody can sign in with it and nobody is kept out; the page
// shows a finished provider and domain, a domain that waits for its TXT record, and the test as the next step.
import type { App } from '../../server/context.ts'
import { encryptSecret, secretKeyMaterial } from '../../lib/secrets.ts'
import { randomSecret } from '../../lib/ids.ts'

export function seedSingleSignOn(app: App, organizationId: string): void {
  if (!secretKeyMaterial() || app.sso.ofOrganization(organizationId)) return // a connection somebody made stays as it is
  const c = app.sso.create(organizationId)
  app.sso.update(c.id, { draft: { provider: 'okta', issuer: 'https://id.example.com', clientId: 'separe-demo', clientSecret: encryptSecret(randomSecret(24)) } })
  app.sso.verifyDomain(app.sso.addDomain(c.id, 'example.com').id, 'admin')
  app.sso.addDomain(c.id, 'example.org')
}
