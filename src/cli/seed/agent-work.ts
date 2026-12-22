// TES-772, TES-773: agent work in the Demo site (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts). After the agents, goals and the delegation tree are seeded:
//
//   - the SEO reviewer has trust per action (edits act and notify, publishing only as proposals) and quiet hours at night;
//   - a second standing goal of it, "Every post has an excerpt", in mode Propose fixes (off, so it starts nothing);
//   - the Editor in chief's finished run has a replay: a dry run with other instructions, linked to it (history, no
//     model call ran);
//   - the project's agent suggestions hide an agent's change of a slug (URLs stay as people set them).
//
// Nothing here calls a model or writes content. Nothing is created while the agents module is off, or twice.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { moduleEnabled } from '../../modules.ts'
import { listAgents } from '../../ai/agents.ts'
import { updateCustomAgent } from '../../ai/custom-agents.ts'
import { createGoal } from '../../ai/goals/service.ts'
import { GoalStore } from '../../ai/goals/store.ts'
import { RunStore } from '../../ai/runtime/store.ts'
import { recordAiUsage } from '../../ai/log.ts'
import { readProjectAiSettings } from '../../ai/settings.ts'

export const DEMO_TRUST = { 'content.write': 'notify', 'content.publish': 'propose' } as const
export const DEMO_QUIET_HOURS = { from: '20:00', to: '07:00', timezone: 'Europe/Bratislava' }
export const DEMO_PROPOSE_GOAL = 'Every post has an excerpt'
export const DEMO_REPLAY_INSTRUCTIONS = 'Plan posts for editors new to structured content. Keep the outline to four sections and name one existing post to link from each.'
export const DEMO_SUGGESTION_RULE = { type: '*', field: 'slug', mode: 'hide', agent: '*' } as const
const REPLAY_MODEL = 'demo-model-large'

export function seedAgentWork(app: App, { projectId, owner }: { projectId: string; owner: User }) {
  if (!moduleEnabled(app, 'agents', projectId)) return
  const access = resolveAccess({ kind: 'user', user: owner }, projectId, () => 'owner')
  const agent = (slug: string) => listAgents(app, projectId).find((a) => a.slug === slug)

  // Trust per action and quiet hours of the SEO reviewer (it stays off).
  const reviewer = agent('seo-reviewer')
  if (reviewer && !Object.keys(reviewer.trust ?? {}).length) updateCustomAgent(app, access, reviewer, {
    // Publishing is a proposal instead of a held call, so it leaves the ask-first list (which would win over trust).
    trust: { ...DEMO_TRUST }, quietHours: DEMO_QUIET_HOURS, requireApproval: reviewer.requireApproval.filter((e) => e !== 'content.publish'),
  })

  // A goal whose automatic checks would start the fixes as proposals. Off: it is checked only on demand.
  const r2 = agent('seo-reviewer')
  if (r2 && !new GoalStore(app.admin.db).ofAgent(r2.id).some((g) => g.title === DEMO_PROPOSE_GOAL)) {
    createGoal(app, access, r2, {
      title: DEMO_PROPOSE_GOAL, check: { kind: 'query', types: ['post'], rules: [{ field: 'excerpt', op: 'empty' }, { field: 'excerpt', op: 'shorter_than', value: 40 }] },
      fix: 'Write an excerpt of one or two sentences from the post\'s first paragraphs, in its language.',
      schedule: { cron: '0 8 * * 1-5', timezone: 'Europe/Bratislava' }, events: ['document.published', 'goal.issues_found'], mode: 'propose', enabled: false,
    })
  }

  // Agent suggestions: an agent's change of a slug is dropped.
  const ai = readProjectAiSettings(app, projectId)
  if (!ai.suggestions.length) app.admin.updateProject(projectId, { settings: { ai: { ...ai, suggestions: [{ ...DEMO_SUGGESTION_RULE }] } } })

  // A replay of the Editor in chief's run: a dry run with other instructions and a larger model.
  const chief = agent('editor-in-chief')
  const runs = new RunStore(app.admin.db)
  const original = chief && runs.list(projectId, { agentId: chief.id }).find((r) => !r.parentRunId && r.status === 'succeeded')
  if (!chief || !original || runs.list(projectId, { replayOf: original.id }).length) return
  const replay = runs.createQueued({
    projectId, dataset: original.dataset ?? 'production', trigger: 'studio', starter: `user:${owner.id}`, userId: owner.id, starterAs: { kind: 'user', id: owner.id }, state: {},
    agentId: chief.id, agentVersion: chief.version, task: original.task ?? '', autonomy: chief.autonomy, dryRun: true, budgetUsd: 0.6, reservedUsd: 0.6,
    origin: { kind: 'replay', runId: original.id, mode: 'dry_run', model: { provider: 'demo', model: REPLAY_MODEL }, instructions: DEMO_REPLAY_INSTRUCTIONS },
  })
  const st = runs.startStep(replay.id, 'model', REPLAY_MODEL)
  const usage = { inputTokens: 2300, outputTokens: 310, costUsd: 0.004 }
  const callId = recordAiUsage(app, { projectId, principal: `agent:${chief.id}`, principalLabel: chief.name, feature: 'agent', dataset: 'production', agentId: chief.id, runId: replay.id, stepSeq: st.seq,
    provider: 'demo', modelRequested: REPLAY_MODEL, modelAnswered: REPLAY_MODEL, usage, latencyMs: 2100, status: 'ok', requestId: null, details: { agent: chief.slug, demo: true } })
  runs.addUsage(replay.id, usage)
  runs.finishStep(replay.id, st.seq, { status: 'ok', callId })
  runs.finishAny(replay.id, 'succeeded', { result: { answer: 'A four-section outline for editors new to structured content, each section linking one existing post ("Hello world", "Connect an AI agent", "Type for long articles", the handbook\'s "Content model"). A dry run: nothing was delegated or written.', proposals: [], writes: 0, toolCalls: 0, model: REPLAY_MODEL } })
}
