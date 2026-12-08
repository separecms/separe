// TES-430: Server admin › Services › Backups. TES-517: always in Server admin (not a module; off means no schedule). Desktop:
// Back up now, the archive list, Verify; the settings form (frequency presets, the retention preview, save); the
// projects hub, history and space. Desktop and 375 px: every sub-page without horizontal scroll.
import type { Page } from '@playwright/test'
import { test, expect, adminNav, PID, seeded, uid } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('Services › Backups is always in Server admin: no module switch', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'checked once; the pages run at both widths below')
  await page.goto('/admin/instance/modules')
  await expect(page.getByTestId('modules-list')).toBeVisible()
  await expect(page.getByTestId('modules-list').locator('[data-module="backups"]')).toHaveCount(0)
  const nav = await adminNav(page)
  await nav.getByRole('link', { name: 'Backups' }).click()
  await expect(page).toHaveURL(/\/instance\/backups/)
  await expect(page.getByRole('heading', { name: 'Backups', exact: true, level: 1 })).toBeVisible()
})

test('Back up now, the archive list and Verify', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough; 375 px is checked below')
  await page.goto('/admin/instance/backups')
  await expect(page.getByTestId('backups-panel')).toBeVisible()
  await page.getByTestId('backup-now').click()
  const row = page.locator('[data-archive]').first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('backup-last')).toContainText(/MB|KB/)
  await row.getByRole('button', { name: /Actions for backup/ }).click()
  await page.getByRole('menuitem', { name: 'Verify' }).click()
  await expect(page.getByRole('dialog')).toContainText('The backup is intact', { timeout: 30_000 })
  await expect(page.getByTestId('verify-result')).toContainText(/db\/(separe\.db|postgres\.sqlite)/) // SQLite: the database file; Postgres: its logical copy
  await page.keyboard.press('Escape')
  await expect(row).toContainText(/ago|now/)
  // The download dialog of a plain archive needs no password.
  await row.getByRole('button', { name: /Actions for backup/ }).click()
  await page.getByRole('menuitem', { name: 'Download…' }).click()
  await expect(page.getByRole('dialog')).toContainText('not encrypted')
  await expect(page.getByLabel('Your password')).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel' }).click()
})

test('settings: frequency presets, the retention preview and save', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the form is checked once; 375 px is checked below')
  await page.goto('/admin/instance/backups/settings')
  const form = page.getByTestId('backups-settings-form')
  await expect(form).toBeVisible()
  await page.getByLabel('Frequency').click()
  await page.getByRole('option', { name: 'Weekly' }).click()
  await expect(page.getByLabel('Day', { exact: true })).toBeVisible()
  await page.getByLabel('Keep the last').fill('0')
  await expect(page.getByTestId('retention-preview')).toContainText('Keep at least 1')
  await expect(page.getByTestId('backups-save')).toBeDisabled()
  await page.getByLabel('Keep the last').fill('9')
  await expect(page.getByTestId('retention-preview')).toContainText(/keeps \d+ archive/)
  await page.getByTestId('backups-save').click()
  await expect(page.getByText('Backup settings saved')).toBeVisible()
  // Back to the defaults for the next run.
  await page.getByLabel('Frequency').click()
  await page.getByRole('option', { name: 'Off (manual only)' }).click()
  await page.getByLabel('Keep the last').fill('7')
  await page.getByTestId('backups-save').click()
  await expect(page.getByText('Backup settings saved').first()).toBeVisible()
  await expect(page.getByTestId('backup-targets').locator('[data-target="local"]')).toContainText('Server disk')
})

test('projects, history and space', async ({ page, api, playwright }) => {
  // An organization and a project whose names are one long word (the layout spec makes such names too): the
  // organization's heading and the project's name wrap instead of widening the page at 375 px.
  const word = (p: string) => `${p}${uid()}${'Wwm'.repeat(30)}`.slice(0, 110)
  const owner = { email: `${uid('backups-')}@example.com`, password: 'backups-e2e-password-1' }
  expect((await api.post('/v1/instance/users', { data: { ...owner, name: 'Backups Owner' } })).status()).toBe(201)
  const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: word('Organization'), slug: uid('backups-org-'), administratorEmail: owner.email } })
  expect(org.status(), await org.text()).toBe(201)
  const ctx = await playwright.request.newContext({ baseURL: seeded.url })
  const csrf = (await (await ctx.post('/v1/auth/login', { data: owner })).json()).csrfToken as string
  const created = await ctx.post(`/v1/organizations/${(await org.json()).organization.id}/projects`, { data: { name: word('Project') }, headers: { 'x-csrf-token': csrf } })
  expect(created.status(), await created.text()).toBe(201)
  const longPid = (await created.json()).project.id as string
  await ctx.dispose()

  await page.goto('/admin/instance/backups/projects')
  const row = page.locator(`[data-project="${PID}"]`)
  await expect(row).toBeVisible()
  await expect(page.getByTestId(`project-backups-${PID}`)).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator(`[data-project="${longPid}"]`)).toBeVisible()
  await noHorizontalScroll(page)
  await page.goto('/admin/instance/backups/history')
  await expect(page.getByRole('table', { name: 'Backup history' }).or(page.getByText('Nothing here'))).toBeVisible()
  await noHorizontalScroll(page)
  await page.goto('/admin/instance/backups/space')
  await expect(page.getByTestId('backup-disk')).toBeVisible()
  await noHorizontalScroll(page)
})

test('every Backups page fits the screen', async ({ page }) => {
  for (const sub of ['server', 'projects', 'history', 'space', 'settings']) {
    await page.goto(`/admin/instance/backups/${sub}`)
    await expect(page.getByTestId('backups-panel')).toHaveAttribute('data-page', sub)
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
    await noHorizontalScroll(page)
  }
})

test('turning a project\'s backups off shows the reason in its settings', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'checked once')
  await page.goto('/admin/instance/backups/projects')
  await page.getByTestId(`project-backups-${PID}`).click()
  await page.getByLabel(/Reason/).fill('Covered by the server backups')
  await page.getByRole('button', { name: 'Turn off' }).click()
  await expect(page.getByTestId(`project-backups-${PID}`)).toHaveAttribute('aria-checked', 'false')
  try {
    await page.goto(`/admin/p/${PID}/production/settings/data/backups`)
    await expect(page.getByTestId('project-backups-off')).toContainText('Covered by the server backups')
  } finally {
    const csrf = (await (await api.get('/v1/auth/me')).json()).csrfToken
    expect((await api.put(`/v1/instance/backups/projects/${PID}`, { data: { enabled: true }, headers: { 'x-csrf-token': csrf } })).status()).toBe(200)
  }
})
