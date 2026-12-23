// TES-674: a settings form with unsaved changes asks before an in-app link drops them (the Studio's own dialog):
// Cancel stays with the edits, Leave discards them. ⌘S / Ctrl+S saves. Runs in the desktop and the 375 px project.
import { test, expect, studio, uid } from '../support/fixtures.ts'

test('settings form: leaving with unsaved changes asks; Cancel keeps the edits, Leave discards them', async ({ page }) => {
  await page.goto(studio('/settings/general'))
  const name = page.locator('#s-name')
  await expect(name).toBeVisible()
  const saved = await name.inputValue()
  const save = page.getByRole('button', { name: 'Save settings' })
  await expect(save).toBeDisabled()

  await name.fill(`${saved} (unsaved)`)
  await expect(page.getByRole('status').filter({ hasText: 'Unsaved changes' })).toBeVisible()
  await expect(save).toBeEnabled()

  // An in-app link: the Studio asks first.
  const link = page.getByTestId('settings-nav-media')
  await link.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Leave without saving?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/settings\/general$/)
  await expect(name).toHaveValue(`${saved} (unsaved)`)

  // Leave: the other page opens and the edit is gone.
  await link.click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave' }).click()
  await expect(page).toHaveURL(/\/settings\/media$/)
  await page.goto(studio('/settings/general'))
  await expect(page.locator('#s-name')).toHaveValue(saved)

  // Reset drops the edit without asking; a clean form lets links through.
  await page.locator('#s-name').fill(`${saved} (again)`)
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(page.locator('#s-name')).toHaveValue(saved)
  await page.getByTestId('settings-nav-media').click()
  await expect(page).toHaveURL(/\/settings\/media$/)
})

test('settings form: Ctrl+S saves the unsaved changes, and only them; the time zone is a select', async ({ page, api }) => {
  const made = await api.post('/v1/projects', { data: { name: uid('General ') } })
  expect(made.status(), await made.text()).toBe(201)
  const pid = (await made.json()).project.id as string
  const settings = async () => (await (await api.get(`/v1/projects/${pid}`)).json()).project.settings
  const before = await settings()
  await page.goto(`/admin/p/${pid}/production/settings/general`)
  const zone = page.getByTestId('project-time-zone')
  await expect(zone).toContainText('UTC')
  await zone.click()
  await page.getByRole('option', { name: /^Europe\/Bratislava/ }).click()
  await page.keyboard.press('Control+s')
  await expect(page.getByText('Settings saved')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()
  expect(await settings()).toEqual({ ...before, timeZone: 'Europe/Bratislava' }) // no cache times, no schema switch
  // UTC again: the project has no zone of its own.
  await zone.click()
  await page.getByRole('option', { name: /^UTC/ }).click()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()
  expect((await settings()).timeZone ?? null).toBeNull()
})

test('Settings › API › Connections: the public API description, and cache times only when they are not the default', async ({ page, api, playwright, baseURL }) => {
  const made = await api.post('/v1/projects', { data: { name: uid('Described ') } })
  const pid = (await made.json()).project.id as string
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  try {
    await page.goto(`/admin/p/${pid}/production/settings/api/connections`)
    const open = page.getByTestId('api-public-description')
    await expect(open).not.toBeChecked()
    await expect(page.getByTestId('api-http-caching')).toHaveCount(0)
    expect((await anon.get(`/p/${pid}/v1/schema.json`)).status()).toBe(401)
    await open.click()
    await expect(page.getByText('The API description is public', { exact: true })).toBeVisible()
    await expect(open).toBeChecked()
    expect((await anon.get(`/p/${pid}/v1/schema.json`)).status()).toBe(200)
    await api.patch(`/v1/projects/${pid}`, { data: { settings: { cache: { sMaxAge: 3600 } } } })
    await page.reload()
    await expect(page.getByTestId('api-http-caching')).toContainText('Browsers keep an answer for 60 s, a CDN for 3600 s.')
  } finally { await anon.dispose() }
})

test('settings form: the command palette and the browser\'s Back and Forward ask too', async ({ page }) => {
  // Two entries of the same page load: General, then Media through a link, and Back to General.
  await page.goto(studio('/settings/general'))
  await page.getByTestId('settings-nav-media').click()
  await expect(page).toHaveURL(/\/settings\/media$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/settings\/general$/)
  const name = page.locator('#s-name')
  const saved = await name.inputValue()
  await name.fill(`${saved} (unsaved)`)
  await expect(page.getByRole('status').filter({ hasText: 'Unsaved changes' })).toBeVisible()

  // Forward: the Studio asks; Cancel stays on the form with the edit and the URL.
  await page.goForward()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Leave without saving?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(/\/settings\/general$/)
  await expect(name).toHaveValue(`${saved} (unsaved)`)

  // The command palette navigates from code: it asks as well.
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('group', { name: 'Go to', exact: true }).getByRole('option', { name: /^Releases\b/ }).click()
  await expect(dialog).toContainText('Leave without saving?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(/\/settings\/general$/)
  await expect(name).toHaveValue(`${saved} (unsaved)`)

  // Forward and Leave: the other page opens and the edit is gone.
  await page.goForward()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave' }).click()
  await expect(page).toHaveURL(/\/settings\/media$/)
  await page.goto(studio('/settings/general'))
  await expect(page.locator('#s-name')).toHaveValue(saved)
})
