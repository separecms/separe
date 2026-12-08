// TES-441: Restore from the Studio (Server admin › Backups, Restore… on an archive). The review runs against the real server
// (it reads the archive and changes nothing); a wrong password is refused by the real server before anything happens.
// The restore itself is answered here: the shared e2e server must never enter maintenance mode or restart, so the
// start, the status the dialog polls and /healthz are mocked (verifying → backing up → restarting → down → back →
// result). Desktop and 375 px: the dialog fits without horizontal scroll and works with the keyboard.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

/** An archive to restore: make one unless one exists (another spec may be running a backup at the same time). */
async function anArchive(api: APIRequestContext): Promise<string> {
  for (let i = 0; i < 120; i++) {
    const list = (await (await api.get('/v1/instance/backups/archives')).json()).archives as { id: string }[]
    if (list.length) return list[0].id
    const view = await (await api.get('/v1/instance/backups')).json()
    if (!view.running && i % 20 === 0) await api.post('/v1/instance/backups/run', { data: {} })
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('no server backup was made')
}

test('review, confirmation and the restart, with the end of the restore answered here', async ({ page, api }) => {
  const id = await anArchive(api)
  // The e2e server has no supervisor: say it has one, so the dialog takes the "restart" path.
  await page.route(`**/v1/instance/backups/archives/${id}/restore/review`, async (route) => {
    const real = await (await route.fetch()).json()
    await route.fulfill({ json: { ...real, supervisor: { ...real.supervisor, supervised: true, canRestart: true, kind: 'docker', detail: 'SEPARE_SUPERVISED=docker: a supervisor starts Separe again when it exits', restartCommand: 'docker compose restart separe' } } })
  })
  await page.goto('/admin/instance/backups')
  const row = page.locator(`[data-archive="${id}"]`)
  await row.getByRole('button', { name: /Actions for backup/ }).click()
  await page.getByRole('menuitem', { name: 'Restore…' }).click()
  const dialog = page.getByTestId('restore-dialog')
  await expect(dialog.getByTestId('restore-review')).toBeVisible({ timeout: 30_000 })
  await expect(dialog).toContainText('every checksum matches')
  await expect(dialog).toContainText('What the backup holds')
  await expect(dialog.getByTestId('restore-counts')).toContainText('Projects')
  await expect(dialog).toContainText('What is replaced')
  await expect(dialog).toContainText(/separe\.db|Postgres /) // SQLite: the file that is replaced; Postgres: the schema
  await expect(dialog).toContainText('The current state is backed up first')
  await expect(dialog.getByRole('link', { name: 'Restore one of its snapshots' })).toBeVisible()
  await noHorizontalScroll(page)
  await dialog.getByTestId('restore-next').click()

  // Confirmation: the address typed out and the password.
  const confirm = dialog.getByTestId('restore-confirm')
  await expect(confirm).toContainText('The server restarts by itself')
  const host = (await confirm.locator('label[for="restore-confirm-text"] .font-mono').textContent())!.trim()
  const start = dialog.getByTestId('restore-start')
  await page.getByLabel(/^Type .* to confirm$/).fill('not-this-server')
  await page.getByLabel('Your password').fill('wrong password')
  await expect(start).toBeDisabled()
  await page.getByLabel(/^Type .* to confirm$/).fill(host)
  await expect(start).toBeEnabled()
  // The real server refuses a wrong password before anything changes.
  await start.click()
  await expect(confirm).toContainText('The password is wrong')
  await noHorizontalScroll(page)

  // From here on the server is answered by the test.
  const job = (phase: string) => ({ restoreId: 'rst_e2e', phase, message: phase, mode: 'restart', archiveId: id, archiveFile: 'x.tar', startedAt: new Date().toISOString(), by: 'admin', safetyBackupId: 'bkr_safety', error: null, code: null, hint: null, restartAt: null })
  const base = { maintenance: null, pending: null, last: null, supervisor: { supervised: true, canRestart: true, kind: 'docker', source: 'env', detail: '', restartCommand: 'docker compose restart separe' }, confirmText: host, exitCode: 75, serverVersion: '0.0.0' }
  const result = { restoreId: 'rst_e2e', status: 'ok', mode: 'restart', archiveId: id, archiveFile: 'x.tar', archiveCreatedAt: new Date().toISOString(), archiveVersion: '0.0.0', serverVersion: '0.0.0', migrated: false,
    requestedBy: { id: 'u', email: 'admin@e2e.test' }, requestedAt: new Date().toISOString(), appliedAt: new Date().toISOString(), durationMs: 2400, safetyBackupId: 'bkr_safety', safetyDir: '/data/pre-restore-x', warnings: [], error: null, code: null, hint: null, confirmedAt: null, confirmedBy: null }
  let sent: Record<string, unknown> | null = null
  let polls = 0
  let back = false
  await page.route(`**/v1/instance/backups/archives/${id}/restore`, (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 202, json: { ...base, job: job('verifying') } }) })
  await page.route('**/v1/instance/backups/restore', (route) => {
    if (back) return route.fulfill({ json: { ...base, last: result } })
    polls++
    return route.fulfill({ json: { ...base, maintenance: { reason: 'restore', restoreId: 'rst_e2e', since: '', message: 'm', retryAfter: 30 }, job: job(polls < 2 ? 'backing-up' : 'restarting') } })
  })
  let health = 0
  await page.route('**/healthz', (route) => {
    health++
    if (health < 2) return route.fulfill({ json: { ok: true, maintenance: { reason: 'restore' } } })
    if (health < 3) return route.abort('connectionrefused')
    back = true
    return route.fulfill({ json: { ok: true, maintenance: null } })
  })
  await page.getByLabel('Your password').fill('the right password')
  await start.click()
  await expect(dialog).toHaveAttribute('data-step', 'progress')
  expect(sent).toMatchObject({ confirm: host, currentPassword: 'the right password', mode: 'restart' })
  await expect(dialog.getByTestId('restore-progress')).toContainText('Backing up the current state')
  await expect(page.keyboard.press('Escape').then(() => dialog.isVisible())).resolves.toBe(true) // locked while it runs
  await expect(dialog.getByTestId('restore-result')).toContainText('The server runs on the backup of', { timeout: 30_000 })
  await noHorizontalScroll(page)
  await dialog.getByRole('button', { name: 'Done' }).click()
  // The page shows the result until it is confirmed.
  await expect(page.getByTestId('restore-last')).toContainText('Restored from the backup of')
  await expect(page.getByTestId('restore-keep')).toBeVisible()
})

test('without a supervisor the dialog offers the restore on the next start', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'the layout is checked at 375 px above')
  const id = await anArchive(api)
  await page.route(`**/v1/instance/backups/archives/${id}/restore/review`, async (route) => {
    const real = await (await route.fetch()).json()
    await route.fulfill({ json: { ...real, supervisor: { supervised: false, canRestart: false, kind: null, source: 'none', detail: 'No supervisor found (started from a terminal or a process manager Separe does not know)', restartCommand: null } } })
  })
  await page.goto('/admin/instance/backups')
  await page.locator(`[data-archive="${id}"]`).getByRole('button', { name: /Actions for backup/ }).click()
  await page.getByRole('menuitem', { name: 'Restore…' }).click()
  const dialog = page.getByTestId('restore-dialog')
  await dialog.getByTestId('restore-next').click({ timeout: 30_000 })
  await expect(dialog.getByTestId('restore-no-supervisor')).toContainText('Separe cannot restart itself here')
  await expect(dialog.getByTestId('restore-start')).toHaveText(/Restore on the next start/)
  await dialog.getByRole('button', { name: 'Back' }).click()
  await expect(dialog.getByTestId('restore-review')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})
