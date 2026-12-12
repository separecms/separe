// AI › Usage and AI › Calls (Server admin › AI and a project's Settings › AI), desktop and 375 px, the server's answers
// intercepted (no provider is called):
//  1. Usage: the tiles against the previous period, a chart that starts at the first call of a long period, a breakdown
//     with Show all whose row filters the page (in the URL), and Calls opening with the same filters.
//  2. Calls: the quick filter Slow and sorting by cost reach the route; the filters show as chips; Clear all.
//  3. The addresses of the former Activity page redirect: the report to Usage (days= as a preset), a list or an id to Calls,
//     at both levels.
// No horizontal scroll anywhere. AI_PAGES_SHOTS=<dir> saves screenshots of both pages.
import { join } from 'node:path'
import { test, expect, studio, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const SHOTS = process.env.AI_PAGES_SHOTS
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'horizontal overflow').toBeLessThanOrEqual(0)
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  const size = page.viewportSize()!
  const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY !== 'visible').map((e) => e.scrollHeight - e.clientHeight), 0))
  await page.setViewportSize({ width: size.width, height: Math.min(size.height + tall, 6000) })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(SHOTS, `${name}-${size.width}.png`) })
  await page.setViewportSize(size)
}

const DAY = 86_400_000
const totals = (calls: number, costUsd: number, o: Partial<Record<string, number>> = {}) => ({ calls, tokensIn: calls * 900, tokensOut: calls * 120, tokensCached: 0, costUsd, errors: 0, refused: 0, avgLatencyMs: 1200, ...o })
const day = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10)
const MODELS = ['anthropic/claude-sonnet-5-5', 'openai/gpt-4o-mini', 'e2e/a', 'e2e/b', 'e2e/c', 'e2e/d', 'e2e/e', 'e2e/f']
const USAGE = {
  from: new Date(Date.now() - 30 * DAY).toISOString(), to: null, days: 30, cacheHitRatio: 0.25,
  total: totals(12, 0.3, { tokensCached: 2700, errors: 1, avgLatencyMs: 1500 }),
  previous: { from: new Date(Date.now() - 60 * DAY).toISOString(), to: new Date(Date.now() - 30 * DAY).toISOString(), label: 'previous', total: totals(8, 0.2) },
  byDay: [{ day: day(3), ...totals(4, 0.1) }, { day: day(1), ...totals(8, 0.2) }],
  byModel: MODELS.map((model, i) => ({ model, ...totals(8 - i, 0.08 - i * 0.01) })),
  byFeature: [{ feature: 'assistant', ...totals(8, 0.2) }, { feature: 'action', ...totals(4, 0.1) }],
  byUser: [{ id: 'usr_e2e', kind: 'user', label: 'Demo Admin', ...totals(12, 0.3) }],
  byConversation: [],
  byProject: [{ projectId: PID, name: 'Demo', ...totals(12, 0.3) }],
  byAgent: [],
}
const CALL = (id: string, o: Record<string, unknown> = {}) => ({
  id, ts: new Date().toISOString(), projectId: PID, organizationId: null, dataset: 'production',
  principal: { kind: 'user', id: 'usr_e2e', label: 'Demo Admin', userId: 'usr_e2e' }, feature: 'assistant', plugin: null, conversationId: null, messageId: null, automationRunId: null,
  provider: 'openrouter', connectionId: 'openrouter', modelRequested: 'e2e/a', modelAnswered: 'e2e/a', fallback: false,
  tokens: { input: 900, output: 120, cached: 0 }, costUsd: 0.07, latencyMs: 12_400, status: 'ok', errorCode: null, errorMessage: null, requestId: 'req_e2e', details: {}, hasBody: false, ...o,
})

test('AI › Usage: tiles against the period before, a trimmed chart, Show all, a row filters, Calls keeps the filters', async ({ page }) => {
  const asked: URLSearchParams[] = []
  await page.route((u) => u.pathname === '/v1/instance/ai/usage', (r) => { asked.push(new URL(r.request().url()).searchParams); return r.fulfill({ json: USAGE }) })
  await page.route((u) => u.pathname === '/v1/instance/ai/calls', (r) => r.fulfill({ json: { calls: [CALL('aic_e2e_u1')], total: 1, page: 1, pageSize: 50, pages: 1, sort: 'time', order: 'desc' } }))
  await page.goto('/admin/instance/ai/usage')
  const usage = page.getByTestId('ai-usage')
  await expect(usage).toHaveAttribute('data-state', 'ok')
  expect(asked.at(-1)?.get('compare')).toBe('previous')
  const tiles = page.getByTestId('ai-usage-tiles')
  await expect(tiles).toContainText('$0.30')
  await expect(tiles).toContainText('+50%') // cost and calls against the previous period
  // Thirty days with calls on two of them: the chart starts at the first call, a week at least.
  await expect(page.getByTestId('ai-usage-cost-chart')).toHaveAttribute('data-unit', 'day')
  await expect(page.getByTestId('ai-usage-cost-chart')).toHaveAttribute('data-buckets', '7')
  // The top six models, then all eight.
  const models = page.getByTestId('ai-usage-by-model')
  await expect(models.getByRole('listitem')).toHaveCount(6)
  await page.getByTestId('ai-usage-by-model-all').click()
  await expect(models.getByRole('listitem')).toHaveCount(8)
  await noOverflow(page)
  await shot(page, 'ai-usage')
  // A row filters the page: in the URL, a chip, and the next request.
  await models.getByText('openai/gpt-4o-mini').click()
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/usage\?model=openai%2Fgpt-4o-mini/)
  await expect(page.getByTestId('filter-chip-model')).toContainText('openai/gpt-4o-mini')
  await expect.poll(() => asked.at(-1)?.get('model')).toBe('openai/gpt-4o-mini')
  // Calls opens with the same filters.
  await page.getByTestId('ai-usage-open-calls').click()
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/calls\?model=openai%2Fgpt-4o-mini/)
  await expect(page.getByTestId('ai-calls')).toHaveAttribute('data-show', 'calls')
  await expect(page.getByTestId('filter-chip-model')).toBeVisible()
  await noOverflow(page)
})

test('AI › Calls: Slow and sorting by cost reach the route, chips, Clear all', async ({ page }) => {
  const asked: URLSearchParams[] = []
  await page.route((u) => u.pathname === '/v1/instance/ai/calls', (r) => {
    asked.push(new URL(r.request().url()).searchParams)
    return r.fulfill({ json: { calls: [CALL('aic_e2e_c1'), CALL('aic_e2e_c2', { projectId: null, feature: 'translate', costUsd: 0.002, latencyMs: 800 })], total: 2, page: 1, pageSize: 50, pages: 1, sort: 'time', order: 'desc' } })
  })
  await page.goto('/admin/instance/ai/calls')
  const rows = page.getByTestId('ai-call-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(1)).toContainText('Server') // a call without a project
  await page.getByTestId('ai-quick-slow').click()
  await expect(page).toHaveURL(/latency=10000\.\./)
  await expect(page.getByTestId('ai-quick-slow')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('filter-chip-latency')).toBeVisible()
  await expect.poll(() => asked.at(-1)?.get('latency')).toBe('10000..')
  // Sorting: the column header on desktop; the address on a phone, where the column is hidden.
  if ((page.viewportSize()?.width ?? 1440) >= 640) {
    await page.getByRole('button', { name: /^Cost/ }).click()
    await expect(page).toHaveURL(/sort=cost/)
  } else {
    await page.goto(`${new URL(page.url()).pathname}${new URL(page.url()).search}&sort=cost&order=desc`)
  }
  await expect.poll(() => asked.at(-1)?.get('sort')).toBe('cost')
  await noOverflow(page)
  await shot(page, 'ai-calls')
  await page.getByTestId('ai-filters-clear').click()
  await expect(page.getByTestId('filter-chip-latency')).toHaveCount(0)
  await expect.poll(() => asked.at(-1)?.get('latency')).toBeNull()
})

test('the former AI › Activity addresses redirect to Usage or Calls, at both levels', async ({ page }) => {
  await page.goto('/admin/instance/ai/activity?days=7')
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/usage\?range=7d$/)
  await expect(page.getByTestId('ai-usage')).toBeVisible()
  await page.goto('/admin/instance/ai/activity?show=conversations')
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/calls\?show=conversations$/)
  await page.goto('/admin/instance/ai/activity/aic_no_such_call?show=calls')
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/calls\/aic_no_such_call\?show=calls$/)
  await expect(page.getByTestId('ai-call-page')).toHaveAttribute('data-state', 'not-found')
  await page.goto(studio('/settings/ai/activity'))
  await expect(page).toHaveURL(new RegExp(`/p/${PID}/production/settings/ai/usage$`))
  await expect(page.getByTestId('ai-usage')).toBeVisible()
  await page.goto(studio('/settings/ai/activity?show=runs'))
  await expect(page).toHaveURL(new RegExp(`/p/${PID}/production/settings/ai/calls\\?show=runs$`))
  await expect(page.getByTestId('ai-calls')).toHaveAttribute('data-show', 'runs')
  // TES-798: the runs list has the period (Any time by default); a preset goes to the URL and to the route as from (ISO).
  await expect(page.getByTestId('period-picker')).toContainText('Any time')
  const runs = page.waitForRequest((r) => r.url().includes('/ai/runs?') && r.url().includes('from='))
  await page.getByTestId('period-picker').click()
  await page.getByRole('option', { name: 'Last 7 days' }).click()
  await expect(page).toHaveURL(/range=7d/)
  expect(Date.parse(new URL((await runs).url()).searchParams.get('from')!)).toBeGreaterThan(Date.now() - 8 * 86_400_000)
  await page.getByTestId('period-picker').click()
  await page.getByTestId('period-any-time').click()
  await expect(page).not.toHaveURL(/range=/)
  await noOverflow(page)
})
