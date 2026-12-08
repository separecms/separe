// TES-597: the shapes and words of an account recovery (src/auth/credential-recovery.ts), without its dependencies, so the
// identity service can write its notice and activity record.

/** What an account recovery revoked: personal agent tokens, and OAuth connections (apps). */
export interface AgentAccessRevoked { tokens: number; apps: number }

export const NOTHING_REVOKED: AgentAccessRevoked = { tokens: 0, apps: 0 }

/** A project, organization or instance token the person created (still active), with where to revoke it. */
export interface CreatedToken { kind: 'project' | 'organization' | 'instance'; id: string; label: string; prefix: string; where: string; createdAt: string; url: string }

/** What a recovery did and found: the agent credentials it revoked, and the other tokens the person created (kept). */
export interface Recovery { agentAccessRevoked: AgentAccessRevoked; createdTokens: CreatedToken[] }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const KIND: Record<CreatedToken['kind'], string> = { project: 'Project token', organization: 'Organization token', instance: 'Instance token' }

/** One sentence for a security notice ("" when nothing was revoked). */
export function revokedSentence(r: AgentAccessRevoked): string {
  const parts = [r.tokens ? plural(r.tokens, 'personal agent token', 'personal agent tokens') : '', r.apps ? plural(r.apps, 'connected app', 'connected apps') : ''].filter(Boolean)
  if (!parts.length) return ''
  return ` ${parts.join(' and ')} ${r.tokens + r.apps === 1 ? 'was' : 'were'} revoked: connect your agents again in Account › Connections.`
}

/** The security notice's part for the kept tokens the person created (undefined when none): a paragraph and one item each. */
export function createdTokensNotice(list: CreatedToken[]): { paragraph: string; list: { label: string; text: string; url: string; action: string }[] } | undefined {
  if (!list.length) return
  const shown = list.slice(0, 10)
  const more = list.length > shown.length ? ` ${list.length - shown.length} more are listed in Separe.` : ''
  return {
    paragraph: `${plural(list.length, 'token you created still works', 'tokens you created still work')}: they belong to a project, an organization or the server and were not revoked. Revoke any you do not know.${more}`,
    list: shown.map((t) => ({ label: `${KIND[t.kind]} "${t.label}"`, text: `${t.prefix}… in ${t.where}, created ${t.createdAt.slice(0, 10)}`, url: t.url, action: 'Review' })),
  }
}

/** The notice detail of a recovery: what was revoked (the kept tokens go in createdTokensNotice). */
export const recoverySentence = (r: Recovery) => revokedSentence(r.agentAccessRevoked)

/** Activity details for the counts (spread into the action's record). */
export const revokedDetails = (r: AgentAccessRevoked) => ({ agentTokensRevoked: r.tokens, appsRevoked: r.apps })

/** Activity details of a recovery: the counts and the kept tokens the person created (kind, id, label). */
export const recoveryDetails = (r: Recovery) => ({
  ...revokedDetails(r.agentAccessRevoked),
  ...(r.createdTokens.length ? { createdTokens: r.createdTokens.slice(0, 20).map((t) => ({ kind: t.kind, id: t.id, label: t.label })) } : {}),
})

/** The answer's part of a recovery. */
export const recoveryAnswer = (r: Recovery) => ({ agentAccessRevoked: r.agentAccessRevoked, createdTokens: r.createdTokens })

