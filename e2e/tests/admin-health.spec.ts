// Server admin › Health: the checks of `separe-server doctor`, run by the server on itself. 2026-12-10: a status header,
// what needs attention first (why it matters, the screen that fixes it, the guide, the commands), the passed and the
// skipped checks collapsed and grouped by area. TES-509: the `file_moves` check and its call, Retry now. Desktop and 375 px.
import { test, expect } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('the status header, what needs attention, and the passed checks by area', async ({ page, api }) => {
  await page.goto('/admin/instance/health')
  await expect(page.getByRole('heading', { name: 'Health', level: 1 })).toBeVisible()
  const report = await (await api.get('/v1/instance/doctor')).json()
  const status = page.getByTestId('health-status')
  await expect(status).toHaveAttribute('data-state', report.summary.fail ? 'problems' : report.summary.warn ? 'attention' : 'healthy')
  await expect(status).toContainText(`Separe ${report.version}`)
  await expect(page.getByTestId('health-count-ok')).toContainText(String(report.summary.ok))
  // Every check carries its area; the areas come in display order.
  expect(report.areas.map((a: { id: string }) => a.id)).toContain('database')
  expect(report.checks.every((c: { area?: string }) => !!c.area)).toBe(true)

  // Needs attention: failures and warnings only, each with its severity in words and a fix.
  const problems = report.checks.filter((c: { status: string }) => c.status === 'warn' || c.status === 'fail')
  if (problems.length) {
    const items = page.getByTestId('health-attention').locator(':scope > li')
    await expect(items).toHaveCount(problems.length)
    await expect(items.first().getByTestId('health-severity')).toHaveText(/Failed|Warning/)
  } else await expect(page.getByTestId('health-all-good')).toBeVisible()

  // Passed checks: collapsed, then grouped by area; the database check is among them, and no file move waits on the demo.
  const passed = page.getByTestId('health-passed')
  await expect(passed.locator('[data-check="database"]')).toBeHidden()
  const toggle = page.getByTestId('health-passed-toggle')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(passed.locator('[data-area="database"] [data-check="database"]')).toBeVisible()
  const moves = passed.locator('[data-check="file_moves"]')
  await expect(moves).toContainText('File visibility moves')
  await expect(moves).toContainText(/No files are waiting|in progress/)
  await expect(page.getByTestId('health-call')).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // The same report for agents and scripts.
  const list = await (await api.get('/v1/instance/file-moves')).json()
  expect(list.status).toBe('ok')
  expect(list.summary.total).toBe(list.jobs.length)
  const dry = await (await api.post('/v1/instance/file-moves/retry', { data: { dryRun: true } })).json()
  expect(dry).toMatchObject({ dryRun: true, retried: 0, message: 'No file moves are waiting' })
})

test('a failing check comes first, with why it matters, the fix, its screen, the commands and its call', async ({ page }) => {
  // The server's answer with a move that failed and a backup warning (a real failure needs a broken storage).
  const failing = {
    id: 'file_moves', title: 'File visibility moves', area: 'storage', status: 'fail',
    message: '1 file move is waiting to follow their document\'s visibility in Demo site/production (oldest 12 min ago); files of a document that became private can still be public (1 move). Last error: AccessDenied',
    hint: 'Check the media storage (`separe doctor --only media`: credentials, bucket permissions to put, get and delete, free disk space), then retry',
    why: 'Files of a document that became private can stay reachable at their public address until the move succeeds.',
    docs: 'docs/guides/access-control/private-content.md#when-a-file-move-fails',
    call: { label: 'Retry now', method: 'POST', path: '/v1/instance/file-moves/retry' }, commands: ['separe doctor --only media'],
  }
  const backups = {
    id: 'backups', title: 'Backups', area: 'backups', status: 'warn', message: 'No snapshot schedule for "Demo site", "Shop"',
    hint: 'Add one per project in Server admin › Backups › Projects, or `separe backup schedule add --project <id> --name nightly --cron "0 3 * * *" --target <target>` (docs/self-hosting/backups-and-migration.md)',
    why: 'Snapshot schedules keep recent copies of each project\'s content to restore from.', docs: 'docs/self-hosting/backups-and-migration.md',
    screen: { label: 'Server admin › Backups › Projects', path: '/instance/backups/projects' },
    commands: ['separe backup schedule add --project <id> --name nightly --cron "0 3 * * *" --target <target>'],
  }
  // TES-791: an upgrade is a chain of commands; the page shows it as numbered steps to copy.
  const steps = ['cd /srv/separe', 'git fetch --tags && git checkout v0.152.0', 'npm ci', 'sudo systemctl restart separe']
  const version = {
    id: 'version', title: 'Version', area: 'version', status: 'warn', message: 'Separe 0.152.0 is available (security fixes)',
    hint: `${steps.map((x) => `\`${x}\``).join(', then ')} (notes: https://separe.dev/changelog)`,
    why: 'New releases bring fixes; install security fixes soon.', docs: 'docs/self-hosting/deployment.md#upgrading',
    screen: { label: 'Server admin › Updates', path: '/instance/updates' }, commands: steps,
  }
  let fixed = false, posted = 0
  await page.route('**/v1/instance/doctor*', async (route) => {
    const res = await route.fetch()
    const report = await res.json()
    const others = report.checks.filter((c: { id: string; status: string }) => !['file_moves', 'backups', 'version'].includes(c.id) && c.status !== 'warn' && c.status !== 'fail')
    report.checks = [...others, ...(fixed ? [{ ...failing, status: 'ok', message: 'No files are waiting to follow their document\'s visibility', why: undefined, call: undefined }] : [failing]), backups, version]
    report.summary = { ok: others.filter((c: { status: string }) => c.status === 'ok').length + (fixed ? 1 : 0), warn: 2, fail: fixed ? 0 : 1, skip: others.filter((c: { status: string }) => c.status === 'skip').length }
    report.ok = fixed
    await route.fulfill({ response: res, json: report })
  })
  await page.route('**/v1/instance/file-moves/retry', async (route) => {
    posted++
    fixed = true
    await route.fulfill({ json: { dryRun: false, retried: 1, done: 1, remaining: [], message: '1 file move finished', status: 'ok' } })
  })
  await page.goto('/admin/instance/health')
  await expect(page.getByTestId('health-status')).toHaveAttribute('data-state', 'problems')
  await expect(page.getByTestId('health-status')).toContainText('Has problems')
  const attention = page.getByTestId('health-attention')
  // Failures come first, then warnings.
  await expect(attention.locator(':scope > li').first()).toHaveAttribute('data-check', 'file_moves')
  const moves = attention.locator('[data-check="file_moves"]')
  await expect(moves).toHaveAttribute('data-status', 'fail')
  await expect(moves.getByTestId('health-severity')).toHaveText('Failed')
  await expect(moves).toContainText('can still be public')
  await expect(moves).toContainText('Last error: AccessDenied')
  await expect(moves).toContainText('until the move succeeds')
  await expect(moves.locator('code', { hasText: 'separe doctor --only media' })).toBeVisible()
  await expect(moves.getByRole('link', { name: /Guide/ })).toHaveAttribute('href', /\/help\/guides\/access-control\/private-content#when-a-file-move-fails$/)

  // A warning: the screen that fixes it, and the long command copyable under "command line".
  const b = attention.locator('[data-check="backups"]')
  await expect(b.getByTestId('health-severity')).toHaveText('Warning')
  await expect(b.getByTestId('health-open')).toHaveAttribute('href', /\/instance\/backups\/projects$/)
  await expect(b.getByTestId('health-command')).toBeHidden()
  await b.getByTestId('health-commands-toggle').click()
  await expect(b.getByTestId('health-command')).toContainText('--cron "0 3 * * *"')
  await expect(b.getByRole('button', { name: 'Copy command' })).toBeVisible()
  await expect(b.getByTestId('health-what-to-do')).toContainText('Server admin › Backups › Projects') // the same screen as its button

  // TES-791: the upgrade reads as a short sentence; the commands are numbered steps, each with its copy button.
  const v = attention.locator('[data-check="version"]')
  await expect(v.getByTestId('health-what-to-do')).toHaveText('What to do: open Server admin › Updates, or run these 4 steps on the server (notes: separe.dev/changelog).') // the link shows without its scheme
  await expect(v.getByTestId('health-open')).toHaveAttribute('href', /\/instance\/updates$/)
  await expect(v.getByTestId('health-steps')).toBeHidden()
  await v.getByTestId('health-commands-toggle').click()
  await expect(v.getByTestId('health-steps').getByTestId('health-command')).toHaveText(steps)
  await expect(v.getByTestId('health-steps').getByRole('button', { name: 'Copy command' })).toHaveCount(4)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // The call, by keyboard: the server's message, then the checks run again.
  const retry = moves.getByRole('button', { name: 'Retry now' })
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('1 file move finished')).toBeVisible()
  expect(posted).toBe(1)
  await expect(page.getByTestId('health-status')).toHaveAttribute('data-state', 'attention')
  await expect(attention.locator('[data-check="file_moves"]')).toHaveCount(0)
  await expect(page.getByTestId('health-call')).toHaveCount(0)
})

test('loading and error states', async ({ page }) => {
  let fail = true
  await page.route('**/v1/instance/doctor*', async (route) => {
    if (fail) return route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'The server could not run the checks', hint: 'Try again in a moment' } } })
    await new Promise((r) => setTimeout(r, 300))
    return route.continue()
  })
  await page.goto('/admin/instance/health')
  // A 5xx is retried twice before the error shows.
  await expect(page.getByTestId('health-loading')).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('could not run the checks', { timeout: 15_000 })
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('health-status')).toBeVisible()
})
