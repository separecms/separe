// TES-864: whose AI connection a project uses, decided in this one place. Three levels, the nearest first:
//
//   project        the project's own models (settings.ai.models; an instance admin sets them, on the server's connections)
//   organization   the organization's connection (Organization settings › AI): its key, its models, its money
//   instance       the server's connection (Server admin › AI)
//
// settings.ai.connection is the project admin's choice: `auto` (the order above), `organization` (the organization's
// connection, also when the project has models of its own) or `instance` (never the organization's). A choice names the
// level, never a connection's id, and nothing is copied into the project: a project that moves to another organization
// uses that organization's connection from its next call, and one whose organization removes the connection falls back to
// the server's, which still needs the permission to use the server's models (settings.ai.enabled).
//
// Who pays follows from it: calls on an organization's connection are the organization's (ai_calls.paid_by), do not need
// that permission and count toward the organization's spending cap (src/ai/budget.ts).
import type { App } from '../server/context.ts'
import { agents } from '../agent/index.ts'
import { organizationOfProject } from '../lib/switches.ts'
import { organizationHasLlm } from './instance.ts'
import { ChainProvider, type LlmProvider } from './provider.ts'
import { readProjectAiSettings, type ProjectAiSettings } from './settings.ts'

export type AiConnectionSource = 'project' | 'organization' | 'instance'
export interface EffectiveConnection {
  source: AiConnectionSource
  /** The organization whose connection it is (source "organization"), else null. */
  organizationId: string | null
}

/** Who pays for a call: null is the server. */
export type AiPayer = 'organization' | null

/** The organization's connection, when it has one. A provider set in code (tests, an embedding host) replaces every connection. */
export function organizationConnection(app: App, organizationId: string | null | undefined): string | null {
  return organizationId && !agents(app).hasOverride && organizationHasLlm(app, organizationId) ? organizationId : null
}

/** The connection a project uses now. */
export function projectConnection(app: App, projectId: string, s: Pick<ProjectAiSettings, 'models' | 'connection'> = readProjectAiSettings(app, projectId)): EffectiveConnection {
  if (agents(app).hasOverride) return { source: 'instance', organizationId: null }
  if (s.connection === 'organization' || (s.connection === 'auto' && !s.models)) {
    const organizationId = organizationConnection(app, organizationOfProject(app, projectId))
    if (organizationId) return { source: 'organization', organizationId }
  }
  return { source: s.models ? 'project' : 'instance', organizationId: null }
}

/** May the project use a model at all: on the organization's connection always, on the server's with its permission. */
export const mayUseConnection = (s: Pick<ProjectAiSettings, 'enabled'>, c: EffectiveConnection): boolean => s.enabled || c.source === 'organization'

/** Who pays for the calls the project makes now. */
export const projectPayer = (app: App, projectId: string): AiPayer => (projectConnection(app, projectId).organizationId ? 'organization' : null)

/** Who pays for a call of this provider (a chain knows whose connection it was built from). */
export function payerOf(p: LlmProvider | null | undefined): AiPayer {
  return paidFor(p).paidBy
}

/** Who pays, for the AI log: the organization is the one whose key answered, also when the project moved away meanwhile. */
export function paidFor(p: LlmProvider | null | undefined): { paidBy: AiPayer; payerId: string | null } {
  const chain = p && 'inner' in p ? (p as { inner: LlmProvider }).inner : p
  const payerId = chain instanceof ChainProvider ? chain.organizationId ?? null : null
  return { paidBy: payerId ? 'organization' : null, payerId }
}

/** The projects of an organization and whose connection each uses (GET /v1/organizations/:oid/ai). */
export function connectionsOfProjects(app: App, organizationId: string): { id: string; name: string; connection: ProjectAiSettings['connection']; source: AiConnectionSource }[] {
  return app.identity.orgs.projectIds(organizationId).flatMap((id) => {
    const p = app.admin.project(id)
    if (!p) return []
    const s = readProjectAiSettings(app, id)
    return [{ id, name: p.name, connection: s.connection, source: projectConnection(app, id, s).source }]
  }).sort((a, b) => a.name.localeCompare(b.name))
}

/** What a transfer does to the project's AI connection, for the dry run (POST /v1/projects/:pid/transfer). */
export function transferAiEffects(app: App, projectId: string, targetOrganizationId: string): string[] {
  const s = readProjectAiSettings(app, projectId)
  const now = projectConnection(app, projectId, s).source === 'organization'
  const then = s.connection !== 'instance' && (s.connection === 'organization' || !s.models) && !!organizationConnection(app, targetOrganizationId)
  const name = app.identity.orgs.get(targetOrganizationId)?.name ?? 'the target organization'
  if (then) return [`AI calls ${now ? 'stop using the AI connection of the current organization and ' : ''}use the AI connection of "${name}".`]
  if (now) return [`AI calls stop using the AI connection of the current organization. "${name}" has none, so the project falls back to the server's${s.enabled ? '.' : ', which it is not allowed to use: AI stops until an instance admin allows it.'}`]
  return []
}
