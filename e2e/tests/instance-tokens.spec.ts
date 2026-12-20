// TES-475: Server admin › Security › API. An instance admin creates an instance token with a scope and an expiry, copies
// the secret once, sees it in the list, uses it, and revokes it (it stops working at once). Runs on desktop and at
// 375 px without horizontal page scroll. TES-596: creating one asks "Confirm it's you" (the admin's password).
import { request as pwRequest, type Page } from '@playwright/test'
import { test, expect, adminNav, seeded, uid } from '../support/fixtures.ts'

/** TES-596: the step-up dialog after "Create token": the seeded admin confirms with the password. */
async function confirmItsYou(page: Page) {
  const stepUp = page.getByTestId('reauth-dialog')
  await expect(stepUp).toBeVisible()
  await expect(stepUp).toContainText('Create this instance token?')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
  await stepUp.getByTestId('reauth-confirm').click()
}

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('create an ops token with an expiry, copy it once, use it, revoke it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/admin/instance/tokens')
  await expect(page.getByTestId('instance-tokens-about')).toContainText('Which token do I need?')
  await expect(page.getByRole('heading', { name: 'API', level: 1 })).toBeVisible() // TES-881: "API" at every level
  const nav = await adminNav(page)
  await expect(nav.getByTestId('admin-nav-tokens')).toHaveAttribute('aria-current', /page|true/)
  await page.keyboard.press('Escape')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  const label = uid('Uptime monitor ')
  await page.getByTestId('instance-token-new').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'New instance token' })).toBeVisible()
  await dialog.getByLabel('Name').fill(label)
  await dialog.getByTestId('instance-token-scope').getByText('Operations').click()
  await dialog.getByTestId('instance-token-expiry').click()
  await page.getByRole('option', { name: '30 days' }).click()
  await dialog.getByLabel(/Allowed addresses/).fill('127.0.0.1, ::1, 10.0.0.0/8')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await dialog.getByTestId('instance-token-create').click()
  await confirmItsYou(page)

  // The secret, once, with a copy button and the MCP command.
  const created = page.getByTestId('instance-token-created')
  await expect(created).toBeVisible()
  await expect(created).toContainText('Copy the secret now')
  const secret = (await created.getByTestId('instance-token-secret').locator('code, pre').first().innerText()).trim()
  expect(secret).toMatch(/^tsi_[A-Za-z0-9_-]{40,}$/)
  await created.getByTestId('instance-token-secret').getByRole('button', { name: 'Copy' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret)
  await created.getByTestId('instance-token-done').click()
  await expect(created).toBeHidden()

  // In the list: scope, never the secret again.
  const row = page.getByTestId('instance-token-row').filter({ hasText: label })
  await expect(row).toBeVisible()
  await expect(row).toHaveAttribute('data-status', 'active')
  await expect(row).toContainText('Operations')
  await expect(page.getByTestId('instance-tokens')).not.toContainText(secret)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // The token works on an operations route, and not on content.
  const client = await pwRequest.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
  try {
    expect((await client.get('/v1/instance/doctor?offline=1&only=version')).status()).toBe(200)
    expect((await client.get(`/v1/projects/${seeded.projectId}/tokens`)).status()).toBeGreaterThanOrEqual(400)

    // Revoke: confirm in the app's dialog; the token stops working at once.
    await row.getByTestId('instance-token-revoke').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click()
    await expect(row).toHaveAttribute('data-status', 'revoked')
    await expect(row.getByTestId('instance-token-status')).toHaveText('Revoked')
    await expect(row.getByTestId('instance-token-revoke')).toHaveCount(0)
    expect((await client.get('/v1/instance/doctor?offline=1&only=version')).status()).toBe(401)
  } finally { await client.dispose() }
})

test('the expiry is required and capped; a read token can be limited to organizations', async ({ page, api }) => {
  const missing = await api.post('/v1/instance/tokens', { data: { scope: 'read' } })
  expect(missing.status()).toBe(400)
  expect((await missing.json()).error.code).toBe('expiry_required')
  expect((await api.post('/v1/instance/tokens', { data: { scope: 'read', expiresInDays: 400 } })).status()).toBe(400)
  // TES-596: valid fields without a confirmation create nothing.
  const bare = await api.post('/v1/instance/tokens', { data: { scope: 'read', expiresInDays: 30 } })
  expect(bare.status()).toBe(403)
  expect((await bare.json()).error.code).toBe('reauth_required')

  await page.goto('/admin/instance/tokens')
  await page.getByTestId('instance-token-new').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByTestId('instance-token-scope').getByRole('radio', { name: /Read content/ })).toBeChecked()
  await expect(dialog.getByTestId('instance-token-expiry')).toHaveText(/90 days/) // the default
  await dialog.getByTestId('instance-token-expiry').click()
  await expect(page.getByRole('option')).toHaveText(['30 days', '90 days', '180 days', '1 year'])
  await page.keyboard.press('Escape')
  const label = uid('Indexer ')
  await dialog.getByLabel('Name').fill(label)
  const orgs = dialog.getByText('Every organization, now and later')
  if (await orgs.isVisible()) {
    await orgs.click()
    const list = dialog.getByTestId('instance-token-orgs')
    await list.getByRole('checkbox').first().click()
  }
  await dialog.getByLabel(/Private types it also reads/).fill('lead')
  await dialog.getByTestId('instance-token-create').click()
  await confirmItsYou(page)
  await expect(page.getByTestId('instance-token-created')).toBeVisible()
  await page.getByTestId('instance-token-done').click()
  const row = page.getByTestId('instance-token-row').filter({ hasText: label })
  await expect(row).toContainText('Read content')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  // Tidy up: revoke it.
  await row.getByTestId('instance-token-revoke').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click()
  await expect(row).toHaveAttribute('data-status', 'revoked')
})
