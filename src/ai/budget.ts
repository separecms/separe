// 0.38 (TES-383): a project's AI budget, like OpenRouter's key limits: a limit in USD per period (settings.ai.budget =
// { limitUsd, period } or null). Periods reset on UTC boundaries:
//
//   day    every day at 00:00 UTC
//   week   every Monday at 00:00 UTC
//   month  the 1st of every month at 00:00 UTC
//
// TES-864: the budget caps the server's money. While the project uses the organization's connection the organization pays:
// nothing is limited, those calls do not count toward the budget, and the state shows what the project spent on that
// connection (`paidBy: "organization"`).
//
// A limit of 0 (or no budget) means unlimited. Every model call first checks the current period's spend (src/ai/access.ts,
// the assistant's turns): once it reached the limit, the call fails with 402 ai_budget_exceeded, whose details and hint
// say the period and when it resets.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { spendByProjectSince, spendSince } from './log.ts'
import { projectPayer, type AiPayer } from './connection.ts'

export const BUDGET_PERIODS = ['day', 'week', 'month'] as const
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number]
export interface AiBudget { limitUsd: number; period: BudgetPeriod }

const DAY = 86_400_000

/** The current period's first moment and the next reset (both UTC, ISO). */
export function periodBounds(period: BudgetPeriod, now: Date = budgetClock.now()): { start: string; resetsAt: string } {
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate()
  if (period === 'month') return { start: new Date(Date.UTC(y, m, 1)).toISOString(), resetsAt: new Date(Date.UTC(y, m + 1, 1)).toISOString() }
  const today = Date.UTC(y, m, d)
  if (period === 'day') return { start: new Date(today).toISOString(), resetsAt: new Date(today + DAY).toISOString() }
  const monday = today - ((now.getUTCDay() + 6) % 7) * DAY // getUTCDay: 0 = Sunday
  return { start: new Date(monday).toISOString(), resetsAt: new Date(monday + 7 * DAY).toISOString() }
}

/** Tests move the clock. */
export const budgetClock = { now: () => new Date() }

/** Is there a cap? A limit of 0 (or no budget) is unlimited. */
export const budgetLimit = (b: AiBudget | null): number | null => (b && b.limitUsd > 0 ? b.limitUsd : null)

/** The spend of the budget's period against its limit, as every view shows it. */
export interface BudgetState {
  period: BudgetPeriod
  /** The current period: from `start` until `resetsAt` (UTC). */
  start: string
  resetsAt: string
  spentUsd: number
  calls: number
  /** null = unlimited (no budget, or a limit of 0). */
  limitUsd: number | null
  remainingUsd: number | null
  over: boolean
  /** TES-864: who pays for the project's calls now, and so whose spend this is. */
  paidBy: 'organization' | 'instance'
}

const PERIOD_WORD: Record<BudgetPeriod, string> = { day: 'today', week: 'this week', month: 'this month' }
export const periodLabel = (p: BudgetPeriod) => PERIOD_WORD[p]

function stateOf(budget: AiBudget | null, spent: { usd: number; calls: number }, bounds: { start: string; resetsAt: string }, payer: AiPayer): BudgetState {
  const limit = payer ? null : budgetLimit(budget)
  return {
    period: budget?.period ?? 'month', start: bounds.start, resetsAt: bounds.resetsAt, spentUsd: spent.usd, calls: spent.calls, limitUsd: limit,
    remainingUsd: limit === null ? null : Math.max(0, Math.round((limit - spent.usd) * 1e6) / 1e6), over: limit !== null && spent.usd >= limit,
    paidBy: payer ?? 'instance',
  }
}

/** The project's spend in the budget's current period (the month when there is no budget). */
export function budgetState(app: App, projectId: string, budget: AiBudget | null, now: Date = budgetClock.now(), payer: AiPayer = projectPayer(app, projectId)): BudgetState {
  const bounds = periodBounds(budget?.period ?? 'month', now)
  return stateOf(budget, spendSince(app, projectId, bounds.start, payer), bounds, payer)
}

/** Every project's budget state at once (Server admin › AI › Projects): one query per period and payer. */
export function budgetStates(app: App, budgets: Map<string, AiBudget | null>, now: Date = budgetClock.now()): Map<string, BudgetState> {
  const byPeriod = new Map<string, Map<string, { usd: number; calls: number }>>()
  const out = new Map<string, BudgetState>()
  for (const [pid, b] of budgets) {
    const period = b?.period ?? 'month'
    const bounds = periodBounds(period, now)
    const payer = projectPayer(app, pid)
    const key = `${period}:${payer ?? 'instance'}`
    if (!byPeriod.has(key)) byPeriod.set(key, spendByProjectSince(app, bounds.start, payer))
    out.set(pid, stateOf(b, byPeriod.get(key)!.get(pid) ?? { usd: 0, calls: 0 }, bounds, payer))
  }
  return out
}

/** `402 ai_budget_exceeded` with the period, the spend, the limit and the reset time. */
export function budgetExceeded(projectId: string, s: BudgetState): SepareError {
  const reset = s.resetsAt.replace('T', ' ').replace(/:00\.000Z$/, ' UTC')
  return new SepareError(402, 'ai_budget_exceeded', `This project spent its AI budget for ${PERIOD_WORD[s.period]} (${s.spentUsd.toFixed(2)} of ${(s.limitUsd ?? 0).toFixed(2)} USD per ${s.period}); it resets at ${reset}`, {
    details: { period: s.period, spentUsd: s.spentUsd, limitUsd: s.limitUsd, periodStart: s.start, resetsAt: s.resetsAt },
    hint: `AI resumes at ${reset} (the next ${s.period === 'day' ? 'day' : s.period === 'week' ? 'Monday' : 'month'}), or an instance admin raises the limit in Server admin › AI › Projects (PATCH /v1/projects/${projectId}/ai { "budget": { "limitUsd": <USD>, "period": "${s.period}" } }; 0 = unlimited)`,
  })
}

/**
 * The error to throw when the project is over its budget now, else null. `payer: null` asks about the server's money even
 * while the organization's connection pays: a plugin's own services (image providers) are never the organization's.
 */
export function overBudget(app: App, projectId: string, budget: AiBudget | null, payer?: AiPayer): SepareError | null {
  if (budgetLimit(budget) === null) return null
  const s = budgetState(app, projectId, budget, undefined, payer)
  return s.over ? budgetExceeded(projectId, s) : null
}
