// Server admin › Health: the checks of `separe doctor`, run by the server on itself. TES-509: the `file_moves` check (files
// that did not follow their document's visibility) and its "Retry now" action. Runs on desktop and at 375 px.
import { test, expect } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('the checks are listed; no file move is waiting on the demo', async ({ page, api }) => {
  await page.goto('/admin/instance/health')
  await expect(page.getByRole('heading', { name: 'Health', level: 1 })).toBeVisible()
  const checks = page.getByTestId('health-checks')
  await expect(checks.locator('[data-check="database"]')).toHaveAttribute('data-status', 'ok')
  const moves = checks.locator('[data-check="file_moves"]')
  await expect(moves).toHaveAttribute('data-status', 'ok')
  await expect(moves).toContainText('File visibility moves')
  await expect(moves).toContainText(/No files are waiting|in progress/)
  await expect(page.getByTestId('file-moves-retry')).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  // The same report for agents and scripts.
  const list = await (await api.get('/v1/instance/file-moves')).json()
  expect(list.status).toBe('ok')
  expect(list.summary.total).toBe(list.jobs.length)
  const dry = await (await api.post('/v1/instance/file-moves/retry', { data: { dryRun: true } })).json()
  expect(dry).toMatchObject({ dryRun: true, retried: 0 })
})

test('a failing file move shows what is wrong, the hint and Retry now', async ({ page }) => {
  // The server's answer with a move that failed (a real one needs a broken storage).
  const failing = {
    id: 'file_moves', title: 'File visibility moves', status: 'fail',
    message: '1 file move is waiting to follow their document\'s visibility in Demo site/production (oldest 12 min ago); files of a document that became private can still be public (1 move). Last error: AccessDenied',
    hint: 'Check the media storage (`separe doctor --only media`: credentials, bucket permissions to put, get and delete, free disk space), then retry',
  }
  let fixed = false, posted = 0
  await page.route('**/v1/instance/doctor*', async (route) => {
    const res = await route.fetch()
    const report = await res.json()
    if (!fixed) {
      report.checks = report.checks.map((c: { id: string }) => (c.id === 'file_moves' ? failing : c))
      report.summary.fail += 1; report.summary.ok -= 1; report.ok = false
    }
    await route.fulfill({ response: res, json: report })
  })
  await page.route('**/v1/instance/file-moves/retry', async (route) => {
    posted++
    fixed = true
    await route.fulfill({ json: { dryRun: false, retried: 1, done: 1, remaining: [] } })
  })
  await page.goto('/admin/instance/health')
  const moves = page.getByTestId('health-checks').locator('[data-check="file_moves"]')
  await expect(moves).toHaveAttribute('data-status', 'fail')
  // Failures come first.
  await expect(page.getByTestId('health-checks').locator('li').first()).toHaveAttribute('data-check', 'file_moves')
  await expect(moves).toContainText('can still be public')
  await expect(moves).toContainText('Last error: AccessDenied')
  await expect(moves.locator('code', { hasText: 'separe doctor --only media' })).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  const retry = moves.getByRole('button', { name: 'Retry now' })
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('1 file move finished')).toBeVisible()
  expect(posted).toBe(1)
  // The checks ran again: nothing waits any more.
  await expect(moves).toHaveAttribute('data-status', 'ok')
  await expect(page.getByTestId('file-moves-retry')).toHaveCount(0)
})
