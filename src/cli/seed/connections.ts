// TES-861: what the role matrix (test/role-matrix.ts) needs beyond the two teams. Freya of Acme Agency also writes
// drafts for the Demo site, so one person works in both organizations. Agents act for some people: personal agent
// tokens of Mira (editor), Leo (contributor) and Priya (admin), and Freya's OAuth grant over both of her organizations,
// made through the real consent flow. The secrets go back to the caller for the tests and are never printed; a person
// makes their own in Account › Connections.
import { createHash, randomBytes } from 'node:crypto'
import type { App } from '../../server/context.ts'
import type { Role } from '../../store/types.ts'
import { agents } from '../../agent/index.ts'

/** Freya Nilsson (an editor of the Acme website) is also a contributor in the Demo site: a person in both organizations. */
export const DEMO_CROSS_ORG = { key: 'freya', email: 'freya@example.com', demoRole: 'contributor' as Role } as const

/** The personal agent tokens of the Demo site's people (each acts with its person's role in the Demo organization). */
export const DEMO_PERSONAL_TOKENS: readonly { key: string; email: string; label: string }[] = [
  { key: 'mira', email: 'mira@example.com', label: 'Claude Code' },
  { key: 'leo', email: 'leo@example.com', label: 'Cursor' },
  { key: 'priya', email: 'priya@example.com', label: 'Claude Code' },
]

/** Freya's OAuth grant: the MCP client "Claude", every organization of hers, read and write drafts. */
export const DEMO_OAUTH_GRANT = { key: 'freya', email: 'freya@example.com', client: 'Claude', redirect: 'https://claude.ai/api/mcp/auth_callback', permissions: ['content:read', 'content:write'] } as const

export interface DemoConnections {
  /** The personal agent tokens' secrets by person key (tsu_…). */
  tokens: Record<string, string>
  /** Freya's OAuth access token (tso_…, valid for an hour) and the grant's client; null when the server has OAuth registration off. */
  oauth: { key: string; accessToken: string; clientId: string } | null
}

export async function seedConnections(app: App, { demoProjectId, demoOrganizationId }: { demoProjectId: string; demoOrganizationId: string }): Promise<DemoConnections> {
  const freya = app.admin.userByEmail(DEMO_CROSS_ORG.email)
  if (freya && !app.admin.membership(demoProjectId, freya.id)) app.identity.store.setMember(demoProjectId, freya.id, DEMO_CROSS_ORG.demoRole, null)
  const svc = agents(app)
  const tokens: Record<string, string> = {}
  for (const t of DEMO_PERSONAL_TOKENS) {
    const user = app.admin.userByEmail(t.email)
    if (!user) continue
    tokens[t.key] = svc.credentials.createPersonal({ userId: user.id, kind: 'pat', label: t.label, permissions: null, scope: 'organizations', organizations: [{ organizationId: demoOrganizationId, projects: null }] }).secret
  }
  return { tokens, oauth: freya ? await oauthGrant(app, freya.id) : null }
}

/** The consent flow in the server's own steps: register the client, ask, approve as Freya, exchange the code. */
async function oauthGrant(app: App, userId: string): Promise<DemoConnections['oauth']> {
  const oauth = agents(app).oauth
  if (!oauth.dcrEnabled) return null
  const g = DEMO_OAUTH_GRANT
  const client = oauth.register({ client_name: g.client, redirect_uris: [g.redirect], token_endpoint_auth_method: 'none' }, '127.0.0.1') as { client_id: string }
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const asked = await oauth.authorize({ response_type: 'code', client_id: client.client_id, redirect_uri: g.redirect, code_challenge: challenge, code_challenge_method: 'S256', scope: g.permissions.join(' '), resource: oauth.resource })
  if (!('redirect' in asked) || !asked.redirect) return null
  const requestId = new URL(asked.redirect, 'http://seed.local').searchParams.get('request')!
  const { redirectTo } = oauth.approve(requestId, userId, { organizations: '*', permissions: [...g.permissions] })
  const code = new URL(redirectTo).searchParams.get('code')!
  const t = oauth.token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: g.redirect, client_id: client.client_id, resource: oauth.resource }) as { access_token: string }
  return { key: g.key, accessToken: t.access_token, clientId: client.client_id }
}
