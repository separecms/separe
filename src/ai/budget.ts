// 0.38 (TES-383): a project's AI budget, like OpenRouter's key limits: a limit in USD per period (settings.ai.budget =
// { limitUsd, period } or null). Periods reset on UTC boundaries:
//
//   day    every day at 00:00 UTC
//   week   every Monday at 00:00 UTC
//   month  the 1st of every month at 00:00 UTC
//
// TES-864: an organization has the same budget for its own connection (settings.budget of organization.llm:<id>): a
// spending cap over every call its key pays for, in any project and in its digests. The server's calls never count toward
// it. While a project uses that connection both hold and the stricter one stops it: the organization's cap, and the
// project's budget over what the project spent on that connection. The project's budget counts each payer's money by
// itself, so what the organization paid never uses up what the server allows, and the other way round.
//
// A limit of 0 (or no budget) means unlimited. Every model call first checks the current period's spend (src/ai/access.ts,
// the assistant's turns): once it reached the limit, the call fails with 402 ai_budget_exceeded, whose details and hint
// say the period and when it resets.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { organizationSpendSince, spendByProjectSince, spendSince } from './log.ts'
import { projectConnection, projectPayer, type AiPayer } from './connection.ts'
import { readStoredLlm } from './instance.ts'
import type { AiBudget, BudgetPeriod } from './settings.ts'

export { BUDGET_PERIODS, type AiBudget, type BudgetPeriod } from './settings.ts'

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
  const limit = budgetLimit(budget)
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

const resetText = (s: BudgetState) => s.resetsAt.replace('T', ' ').replace(/:00\.000Z$/, ' UTC')

/** `402 ai_budget_exceeded` with the period, the spend, the limit and the reset time. */
export function budgetExceeded(projectId: string, s: BudgetState): SepareError {
  const reset = resetText(s)
  return new SepareError(402, 'ai_budget_exceeded', `This project spent its AI budget for ${PERIOD_WORD[s.period]} (${s.spentUsd.toFixed(2)} of ${(s.limitUsd ?? 0).toFixed(2)} USD per ${s.period}); it resets at ${reset}`, {
    details: { period: s.period, spentUsd: s.spentUsd, limitUsd: s.limitUsd, periodStart: s.start, resetsAt: s.resetsAt },
    hint: `AI resumes at ${reset} (the next ${s.period === 'day' ? 'day' : s.period === 'week' ? 'Monday' : 'month'}), or an instance admin raises the limit in Server admin › AI › Projects (PATCH /v1/projects/${projectId}/ai { "budget": { "limitUsd": <USD>, "period": "${s.period}" } }; 0 = unlimited)`,
  })
}

/** The organization's cap on its own connection and what the connection spent in its period (the month when there is no cap). */
export function organizationBudgetState(app: App, organizationId: string, now: Date = budgetClock.now()): BudgetState {
  const budget = readStoredLlm(app, organizationId)?.settings.budget ?? null
  const bounds = periodBounds(budget?.period ?? 'month', now)
  return stateOf(budget, organizationSpendSince(app, organizationId, bounds.start), bounds, 'organization')
}

/** `402 ai_budget_exceeded` of the organization's cap. No amounts: people of one project read it, and the spend is of all of them. */
export function organizationBudgetExceeded(organizationId: string, s: BudgetState): SepareError {
  const reset = resetText(s)
  return new SepareError(402, 'ai_budget_exceeded', `The organization reached the spending cap of its AI connection for ${PERIOD_WORD[s.period]}; it resets at ${reset}`, {
    details: { scope: 'organization', organizationId, period: s.period, periodStart: s.start, resetsAt: s.resetsAt },
    hint: `AI on the organization's connection resumes at ${reset}, or an administrator of the organization raises the cap in Organization settings › AI › Connections. The server's connection does not take over`,
  })
}

/** The error to throw when the organization's connection reached its cap, else null. */
export function overOrganizationBudget(app: App, organizationId: string | null): SepareError | null {
  if (!organizationId || budgetLimit(readStoredLlm(app, organizationId)?.settings.budget ?? null) === null) return null
  const s = organizationBudgetState(app, organizationId)
  return s.over ? organizationBudgetExceeded(organizationId, s) : null
}

/** The limit that stops the project's calls first, and its error; null when nothing is limited. */
export interface TightestBudget { state: BudgetState; remainingUsd: number; /** The organization, when it is its cap. */ organizationId: string | null; error: SepareError }

/**
 * Of the project's budget and, while the organization's connection answers, the organization's cap: the one with less
 * left. For a check of an estimate before a call.
 */
export function tightestBudget(app: App, projectId: string, budget: AiBudget | null): TightestBudget | null {
  const own = budgetState(app, projectId, budget)
  const organizationId = projectConnection(app, projectId).organizationId
  const org = organizationId ? organizationBudgetState(app, organizationId) : null
  const all: TightestBudget[] = []
  if (own.remainingUsd !== null) all.push({ state: own, remainingUsd: own.remainingUsd, organizationId: null, error: budgetExceeded(projectId, own) })
  if (org && org.remainingUsd !== null) all.push({ state: org, remainingUsd: org.remainingUsd, organizationId, error: organizationBudgetExceeded(organizationId!, org) })
  return all.sort((a, b) => a.remainingUsd - b.remainingUsd)[0] ?? null
}

/**
 * The error to throw when the project may not spend more now, else null: its own budget is spent, or the cap of the
 * organization's connection it uses is reached. `payer: null` asks about the server's money even while the organization's
 * connection pays: a plugin's own services (image providers) are never the organization's.
 */
export function overBudget(app: App, projectId: string, budget: AiBudget | null, payer: AiPayer = projectPayer(app, projectId)): SepareError | null {
  if (budgetLimit(budget) !== null) {
    const s = budgetState(app, projectId, budget, undefined, payer)
    if (s.over) return budgetExceeded(projectId, s)
  }
  return payer ? overOrganizationBudget(app, projectConnection(app, projectId).organizationId) : null
}
