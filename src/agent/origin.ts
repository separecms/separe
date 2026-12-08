// WS-G (TES-208): who created a token or imposed a policy ceiling. Stored on api_tokens.origin and on each ceiling
// layer of an agent policy (`source`), so admins can see which agent credential a token's limits come from.
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import type { CredentialOrigin } from '../store/types.ts'
import { agents } from './index.ts'

/** The origin record for a principal, or null for anonymous callers. */
export function originOf(app: App, p: Principal): CredentialOrigin | null {
  if (p.kind === 'user') {
    // An instance-level MCP tool runs as the user, tagged with the agent credential that acts for them.
    if (p.agent?.tokenId) return clean({ kind: 'personal', id: p.agent.tokenId, label: p.agent.label ?? p.agent.tokenId, client: p.agent.client, userId: p.user.id })
    return { kind: 'user', id: p.user.id, label: p.user.name || p.user.email }
  }
  if (p.kind === 'token') {
    const t = p.token
    if (t.credential === 'personal') return clean({ kind: 'personal', id: t.id, label: t.label, userId: t.userId, client: agents(app).oauth.clientNameForPersonal(t.id) ?? undefined })
    return clean({ kind: 'token', id: t.id, label: t.label, client: agents(app).oauth.clientNameForToken(t.id) ?? undefined })
  }
  if (p.kind === 'personal') return clean({ kind: 'personal', id: p.credential.id, label: p.credential.label, userId: p.user.id, client: p.client })
  if (p.kind === 'organization') return { kind: 'token', id: p.token.id, label: p.token.label } // 0.18 (WS-O1): an organization token
  if (p.kind === 'instance') return { kind: 'token', id: p.token.id, label: p.token.label } // TES-475: an instance token
  return null
}

const clean = (o: CredentialOrigin): CredentialOrigin => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as unknown as CredentialOrigin

/** Short text for lists and audit entries: "Claude Code · MCP token (tok_…)". */
export function describeOrigin(o: CredentialOrigin | null | undefined): string {
  if (!o) return 'unknown'
  if (o.kind === 'user') return o.label
  const what = o.kind === 'personal' ? 'personal agent token' : 'API token'
  return `${o.client ? `${o.client} · ` : ''}${o.label} (${what} ${o.id})`
}
