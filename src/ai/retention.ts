// 0.43 (TES-378): the daily AI retention job (main.ts). Both run on the same timer, whether or not anyone uses the
// assistant or the AI log routes: the AI log (calls and bodies) and the assistant's conversations (with their messages
// and proposals), each after its project's settings.ai.logRetentionDays (default 90). TES-551: the same pass prunes the
// AI runs of those projects, decided or expired action proposals older than a day, and marks runs whose process died
// (a lease that ran out while running) as failed.
import type { App } from '../server/context.ts'
import { pruneAiLog } from './log.ts'
import { assistant, pruneConversations } from './assistant/service.ts'
import { proposalStore } from './proposals.ts'

/** Action proposals (dry runs of AI actions) are kept this long after they were decided or expired. */
const ACTION_PROPOSAL_KEEP_MS = 86_400_000

/** One retention pass. Returns the AI log rows and the conversations deleted. */
export function pruneAi(app: App, now = Date.now()): { calls: number; conversations: number } {
  return { calls: pruneAiLog(app, now), conversations: pruneConversationsAndRuns(app, now) }
}

function pruneConversationsAndRuns(app: App, now = Date.now()): number {
  assistant(app).runs.sweepInterrupted(new Date(now).toISOString())
  proposalStore(app.admin.db).prune(new Date(now - ACTION_PROPOSAL_KEEP_MS).toISOString())
  return pruneConversations(app)
}

/** Daily: the first pass 90 seconds after start, then every `intervalMs`. Returns the stop function. */
export function startAiRetentionJob(app: App, intervalMs = 24 * 3600e3): () => void {
  // Two jobs: a failure of one never skips the other.
  const stopLog = app.jobs.every('ai-log-retention', { intervalMs, firstMs: 90_000, run: () => pruneAiLog(app) })
  const stopConversations = app.jobs.every('ai-conversation-retention', { intervalMs, firstMs: 90_000, run: () => pruneConversationsAndRuns(app) })
  return () => { stopLog(); stopConversations() }
}
