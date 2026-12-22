// TES-551 (M2): the kill switches of AI agents (internal/ai-foundation-design.md §6.7). Four levels, each stops every
// custom agent below it before its next step (a run that is working stops between two steps; queued and waiting runs
// end at once):
//
//   instance       Server admin › AI › Pause all agents         instance admins        PUT /v1/instance/ai/agents/pause
//   organization   the organization's AI page                   its administrators     PUT /v1/organizations/:oid/ai/agents/pause
//   project        Settings › AI › Agents                       project admins         PUT /v1/projects/:pid/ai/agents/pause
//   agent          the agent's switch (enabled: false)           project admins         POST /v1/projects/:pid/ai/agents/:id/enabled
//
// Besides them, a run stops when the AI or agents module is off, or the project's AI is off (settings.ai.enabled).
// The assistant and AI actions are not agents runs: the pauses do not touch them (the AI switch does). Every change is
// an activity event (ai.agents_paused, ai.agents_resumed). Stored as instance settings (meta): small and cached.
import type { App } from '../server/context.ts'
import type { ActivityInput } from '../activity/log.ts'
import { SepareError } from '../lib/errors.ts'
import { moduleDisabled, moduleEnabled } from '../modules.ts'
import { projectAiSettings } from './access.ts'
import { mayUseConnection, projectConnection } from './connection.ts' // TES-864

export const PAUSE_LEVELS = ['instance', 'organization', 'project'] as const
export type PauseLevel = (typeof PAUSE_LEVELS)[number]
export interface PauseState { level: PauseLevel; id: string | null; paused: boolean; by: string | null; at: string | null }

const key = (level: PauseLevel, id: string | null) => (level === 'instance' ? 'ai.agents.paused' : `ai.agents.paused:${level}:${id}`)

/** One level's switch. */
export function pauseState(app: App, level: PauseLevel, id: string | null = null): PauseState {
  const v = app.admin.settings.get<{ by?: string | null; at?: string }>(key(level, id))
  return { level, id: level === 'instance' ? null : id, paused: !!v, by: v?.by ?? null, at: v?.at ?? null }
}

/** Every level a project's agents answer to, the instance first. */
export function pausesOf(app: App, projectId: string): PauseState[] {
  const oid = app.admin.project(projectId)?.organizationId ?? null
  return [pauseState(app, 'instance'), ...(oid ? [pauseState(app, 'organization', oid)] : []), pauseState(app, 'project', projectId)]
}

/**
 * Pause or resume the agents of a level. Returns the new state; `onPause` stops the active runs below it (the runner,
 * src/ai/runtime/runner.ts). The caller checked who may.
 */
export function setAgentsPaused(app: App, level: PauseLevel, id: string | null, paused: boolean, actor: ActivityInput['actor'], who: string | null): PauseState {
  const before = pauseState(app, level, id)
  if (before.paused === paused) return before
  app.admin.settings.set(key(level, id), paused ? { by: who, at: new Date().toISOString() } : null)
  const label = level === 'instance' ? 'this server' : level === 'organization' ? `organization ${id}` : `project ${id}`
  app.activity.record({ action: paused ? 'ai.agents_paused' : 'ai.agents_resumed', category: 'settings', projectId: level === 'project' ? id : null,
    ...(level === 'organization' ? { organizationId: id } : {}), actor, target: { type: 'ai_agents', id: id ?? 'instance', label: `AI agents of ${label}` },
    summary: `${paused ? 'Paused' : 'Resumed'} the AI agents of ${label}`, details: { level, id } })
  return pauseState(app, level, id)
}

/**
 * Why the custom agents of a project may not take a step now, or null. The order is the order of authority: modules,
 * the instance, the organization, the project (its AI switch and its pause).
 */
export function agentsStopped(app: App, projectId: string): SepareError | null {
  if (!moduleEnabled(app, 'ai', projectId)) return moduleDisabled('ai', projectId)
  if (!moduleEnabled(app, 'agents', projectId)) return moduleDisabled('agents', projectId)
  for (const p of pausesOf(app, projectId)) {
    if (!p.paused) continue
    const where = p.level === 'instance' ? 'for this server (Server admin › AI)' : p.level === 'organization' ? 'by the organization' : 'in this project (Settings › AI › Agents)'
    return new SepareError(403, 'ai_agents_paused', `AI agents are paused ${where}`, { details: { level: p.level, since: p.at },
      hint: p.level === 'instance' ? 'An instance admin resumes them: PUT /v1/instance/ai/agents/pause { "paused": false } (MCP set_ai_agents_paused)'
        : p.level === 'organization' ? `An organization administrator resumes them: PUT /v1/organizations/${p.id}/ai/agents/pause { "paused": false }`
          : `A project admin resumes them: PUT /v1/projects/${projectId}/ai/agents/pause { "paused": false } (MCP set_ai_agents_paused)` })
  }
  const settings = projectAiSettings(app, projectId)
  if (!mayUseConnection(settings, projectConnection(app, projectId, settings))) {
    return new SepareError(403, 'ai_disabled', 'This project is not allowed to use the server\'s models', { details: { projectId },
      hint: `An instance admin allows the project to use the server's models in Server admin › AI › Projects (PATCH /v1/projects/${projectId}/ai { "enabled": true })` })
  }
  return null
}
