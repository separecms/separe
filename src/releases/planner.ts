// TES-981: whose right a planned publish runs with. The scheduler publishes as the system, so at the due time it asks
// whether whoever planned it may still publish: a person (still a member, not disabled), a project token, a personal
// agent token or an account connection (capped to its person), an AI agent (on, its owner still in place) together with
// who started its run, or an automation (its credential and the person who turned it on). When they may not, nothing is
// published and the plan waits for a person (kind publish_waiting of the task queue, ./waiting-tasks.ts).
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { resolveAccess } from '../auth/permissions.ts'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { credentialFromRef } from '../mcp/credential.ts'
import { agentOfProject } from '../ai/agents.ts'
import { agentsStopped } from '../ai/kill.ts'
import { ownerProblem } from '../ai/custom-agents.ts'
import { RunStore } from '../ai/runtime/store.ts'
import { automations } from '../automations/service.ts'
import { agents } from '../agent/index.ts'
import type { Planner, Waiting, WaitingCode } from './store.ts'

const MESSAGES: Record<WaitingCode, string> = {
  planner_removed: 'Whoever planned this has no access to the project any more',
  planner_disabled: 'The account of whoever planned this is disabled',
  planner_not_allowed: 'Whoever planned this may not publish it',
  credential_revoked: 'The token or connection that planned this was revoked or has expired',
  agent_off: 'The AI agent that planned this is turned off or was deleted',
  automation_off: 'The automation that planned this was deleted, or it is paused because of who turned it on',
}
export const WAITING_CODES = Object.keys(MESSAGES) as WaitingCode[]
const HINT = 'Nothing was published. Someone who may publish it decides in the Inbox: publish it now, plan it again or cancel it. With your own right to publish it: publish the document or the release, move it with reschedule_calendar_entry, or cancel it (cancel_schedule, sanity.action.release.unschedule)'

export interface WaitingView extends Waiting { message: string; hint: string }
/** What the API says about a plan that waits: since when, why, and what to do (never who by name). */
export const waitingView = (w: Waiting | null): WaitingView | null => (w ? { ...w, message: MESSAGES[w.code] ?? MESSAGES.planner_not_allowed, hint: HINT } : null)

/** The automation whose own credential this token is (it gets a new one each time it is turned on), or null. */
const automationOfToken = (app: App, projectId: string, tokenId: string): string | null =>
  (stmt(app.admin.db, 'SELECT id FROM automations WHERE project_id = ? AND run_as = ? AND run_as_owned = 1').get(projectId, tokenId) as { id: string } | undefined)?.id ?? null

/** Who is responsible for what `access` plans now. */
export function plannerOf(app: App, access: Access): Planner {
  const id = access.author
  const tag = access.agent
  if (tag?.via === 'automation' && tag.automation) return { id, automation: tag.automation }
  const by = tag?.aiRunId ? new RunStore(app.admin.db).get(tag.aiRunId)?.starterAs : null
  if (!by || by.id === id) return { id }
  const automation = by.kind === 'token' ? automationOfToken(app, access.projectId, by.id) : null
  return automation ? { id, automation, agent: true } : { id, starter: { kind: by.kind, id: by.id } }
}

type Found = Access | WaitingCode

function person(app: App, projectId: string, id: string): Found {
  const user = app.admin.userById(id)
  if (user?.status === 'disabled') return 'planner_disabled'
  return (user && app.identity.userAccess(projectId, user)) || 'planner_removed'
}

function credential(app: App, projectId: string, id: string): Found {
  const token = app.admin.tokens(projectId).find((t) => t.id === id)
  if (token) {
    const row = stmt(app.admin.db, 'SELECT expires_at FROM api_tokens WHERE id = ? AND project_id = ?').get(id, projectId) as { expires_at: string | null } | undefined
    if (row?.expires_at && row.expires_at <= nowIso()) return 'credential_revoked'
    if (token.agentId) {
      const agent = agentOfProject(app, projectId, token.agentId)
      if (!agent || !agent.enabled || agentsStopped(app, projectId) || ownerProblem(app, agent)) return 'agent_off'
    }
  }
  const a = credentialFromRef(app, { kind: id.startsWith('pat_') ? 'personal' : 'token', id }, projectId)?.access(projectId)
  return a?.perms.size ? a : token?.actsAsAgentId ? 'agent_off' : 'credential_revoked'
}

/** An automation publishes with its credential as it is now, while the person who turned it on has access. */
function automation(app: App, projectId: string, id: string): Found[] {
  const row = automations(app).store.automation(projectId, id)
  if (!row || row.paused || !row.runAs) return ['automation_off']
  const token = app.admin.tokens(projectId).find((t) => t.id === row.runAs)
  if (!token || token.agentId || token.actsAsAgentId) return ['automation_off']
  const own = row.runAsOwned ? resolveAccess({ kind: 'token', token, via: 'automation' }, projectId, () => undefined, app.identity.aiContext?.(projectId)) : credential(app, projectId, token.id)
  return row.enabledBy ? [own, person(app, projectId, row.enabledBy)] : [own]
}

/**
 * Everybody whose right a plan needs, as they are now (each must be able to publish it), or why one of them cannot act at
 * all. Null: the server itself planned it (`system`, `system:…`), which needs nobody's right.
 */
export function plannerAccess(app: App, projectId: string, p: Planner): Access[] | WaitingCode | null {
  if (p.id === 'system' || p.id.startsWith('system:')) return null
  const found: Found[] = []
  if (p.automation) found.push(...automation(app, projectId, p.automation))
  if (!p.automation || p.agent) found.push(p.id.startsWith('usr_') || app.admin.userById(p.id) ? person(app, projectId, p.id) : credential(app, projectId, p.id))
  if (p.starter) found.push(p.starter.kind === 'user' ? person(app, projectId, p.starter.id) : credential(app, projectId, p.starter.id))
  const why = found.find((x) => typeof x === 'string')
  return why ?? (found as Access[])
}

/**
 * TES-985: the people a plan stops with when they leave: whoever planned it (also through a personal token or a
 * connection that acts as them), who started the agent run, and who turned the automation on.
 */
export function plannerPeople(app: App, projectId: string, p: Planner): string[] {
  const out = new Set<string>()
  const add = (id: string | null | undefined) => { if (id) out.add(id) }
  if (p.automation) add(automations(app).store.automation(projectId, p.automation)?.enabledBy)
  for (const id of [...(!p.automation || p.agent ? [p.id] : []), ...(p.starter ? [p.starter.id] : [])]) add(id.startsWith('usr_') ? id : credentialPerson(app, id))
  return [...out]
}

/** The person a personal token or a connection (an OAuth grant) acts as; null for the project's own tokens. */
export function credentialPerson(app: App, id: string): string | null {
  if (id.startsWith('pat_')) return agents(app).credentials.personal(id)?.userId ?? null
  return (stmt(app.admin.db, 'SELECT user_id FROM oauth_grants WHERE api_token_id = ?').get(id) as { user_id: string } | undefined)?.user_id ?? null
}
