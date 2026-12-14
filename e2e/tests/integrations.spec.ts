// TES-237 (TES-005 leftovers): API tokens, CORS origins, webhooks and importing an asset from a URL, end to end in
// the Studio, each checked against the API it configures. Desktop and 375 px.
import type { Page } from '@playwright/test'
import { test, expect, uid, groq, studio, seeded, PID } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

async function confirm(page: Page, label: string) {
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: label }).click()
  await expect(dialog).toBeHidden()
}
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('tokens: create with a role, use the secret once, revoke', async ({ page, playwright }) => {
  const label = uid('e2e token ')
  await page.goto(studio('/settings/api'))
  await page.getByRole('button', { name: 'New token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New API token' })
  await dialog.getByLabel('Name', { exact: true }).fill(label)
  // TES-517 (B13): what the token is for comes first; a website or script picks a role; custom permissions sit under Advanced.
  await expect(dialog.getByRole('radio', { name: /Website or script/ })).toBeChecked()
  await dialog.getByTestId('token-role').click()
  await page.getByRole('option', { name: 'Contributor' }).click()
  await expect(dialog.getByTestId('token-role-use')).toContainText('never publishes')
  await dialog.getByRole('button', { name: 'Advanced' }).click()
  await expect(dialog.getByRole('switch', { name: 'Custom permissions' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByRole('heading', { name: 'Token created' })).toBeVisible()
  const secret = (await page.getByRole('dialog').locator('pre, code').first().innerText()).trim()
  expect(secret.length).toBeGreaterThan(20)
  await page.getByRole('button', { name: 'Done' }).click()
  const row = page.getByRole('row').filter({ hasText: label })
  await expect(row).toContainText('Contributor')

  // The secret works for reads and is refused once revoked.
  const anon = await playwright.request.newContext({ baseURL: seeded.url })
  const read = () => anon.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "post"])')}`, { headers: { authorization: `Bearer ${secret}` } })
  expect((await read()).status()).toBe(200)
  await noHorizontalScroll(page)
  await row.getByRole('button', { name: `Revoke ${label}` }).click()
  await confirm(page, 'Revoke token')
  await expect(page.getByRole('row').filter({ hasText: label })).toHaveCount(0)
  expect((await read()).status()).toBe(401)
  await anon.dispose()
})

// TES-596 (second review): a token with admin can administer until it is revoked, so the Studio asks "Confirm it's you".
test('tokens: an admin token asks "Confirm it\'s you" first', async ({ page, api }) => {
  const label = uid('e2e admin token ')
  await page.goto(studio('/settings/api'))
  await page.getByRole('button', { name: 'New token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New API token' })
  await dialog.getByLabel('Name', { exact: true }).fill(label)
  await dialog.getByTestId('token-role').click()
  await page.getByRole('option', { name: 'Admin', exact: true }).click()
  await dialog.getByRole('button', { name: 'Create token' }).click()
  const stepUp = page.getByTestId('reauth-dialog')
  await expect(stepUp).toContainText('Create an API token with admin?')
  await noHorizontalScroll(page)
  await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
  await stepUp.getByTestId('reauth-confirm').click()
  await expect(page.getByRole('heading', { name: 'Token created' })).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  const tokens = (await (await api.get(`/v1/projects/${PID}/tokens?pageSize=500`)).json()).tokens as { id: string; label: string; role: string }[]
  const made = tokens.find((t) => t.label === label)!
  expect(made.role).toBe('admin')
  await api.delete(`/v1/projects/${PID}/tokens/${made.id}`)
})

test('tokens: the "Register strings only" preset creates a dictionary:register token (TES-318)', async ({ page, playwright, api }) => {
  const label = uid('e2e strings ')
  await page.goto(studio('/settings/api'))
  await page.getByRole('button', { name: 'New token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New API token' })
  await dialog.getByLabel('Name', { exact: true }).fill(label)
  await dialog.getByRole('radio', { name: /Register strings only/ }).check()
  await expect(dialog.getByText('SEPARE_DICTIONARY_TOKEN')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Advanced' })).toHaveCount(0)
  await noHorizontalScroll(page)
  await dialog.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByRole('heading', { name: 'Token created' })).toBeVisible()
  await expect(page.getByText('.env.development (never in production)')).toBeVisible()
  await expect(page.getByText('Claude Code (MCP)')).toHaveCount(0)
  const secret = (await page.getByRole('dialog').locator('pre, code').first().innerText()).trim()
  await page.getByRole('button', { name: 'Done' }).click()
  const row = page.getByRole('row').filter({ hasText: label })
  await expect(row).toContainText('Register strings') // the role's label (TES-820)

  // It registers missing keys and reads nothing.
  const anon = await playwright.request.newContext({ baseURL: seeded.url })
  const key = `e2e.${uid('tok')}.title`
  const reg = await anon.post(`/p/${PID}/v1/i18n/dictionary/missing`, { headers: { authorization: `Bearer ${secret}` }, data: { keys: [{ key, defaultValue: 'Hi' }] } })
  expect(reg.status(), await reg.text()).toBe(200)
  expect((await anon.get(`/v1/projects/${PID}/i18n/dictionary`, { headers: { authorization: `Bearer ${secret}` } })).status()).toBe(403)
  await anon.dispose()
  await api.put(`/v1/projects/${PID}/i18n/dictionary`, { data: { entries: { [key]: null } } })
  await row.getByRole('button', { name: `Revoke ${label}` }).click()
  await confirm(page, 'Revoke token')
  await expect(page.getByRole('row').filter({ hasText: label })).toHaveCount(0)
})

test('CORS: an added origin is allowed by the API until it is removed', async ({ page, playwright }) => {
  const origin = `https://${uid('e2e-')}.example.com`
  const anon = await playwright.request.newContext({ baseURL: seeded.url })
  const preflight = async () => (await anon.fetch(`/p/${PID}/v1/data/query/production?query=1`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET' } })).headers()['access-control-allow-origin']
  expect(await preflight()).not.toBe(origin)

  await page.goto(studio('/settings/api/cors'))
  await page.getByRole('textbox', { name: 'Origin' }).fill(origin)
  await page.getByRole('button', { name: 'Add origin' }).click()
  await expect(page.getByRole('row').filter({ hasText: origin })).toBeVisible()
  expect(await preflight()).toBe(origin)
  await noHorizontalScroll(page)

  await page.getByRole('button', { name: `Remove ${origin}` }).click()
  await confirm(page, 'Remove origin')
  await expect(page.getByRole('row').filter({ hasText: origin })).toHaveCount(0)
  await expect.poll(preflight).not.toBe(origin)
  await anon.dispose()
})

// Webhooks (create with a filter, the secret once, disable, delete): webhooks.spec.ts.

test('media: import an image from a URL', async ({ page, api }) => {
  // Upload unique bytes, then import a resized copy of it through its CDN URL (the e2e server allows local URLs).
  const name = `${uid('source-')}.png`
  const up = await api.post(`/p/${PID}/v1/assets/images/production?filename=${name}`, { data: png(48, 32), headers: { 'content-type': 'image/png' } })
  expect(up.ok()).toBeTruthy()
  const source = (await up.json()).document as { _id: string; url: string }

  await page.goto(studio('/media'))
  await page.getByTestId('media-import-menu').click() // TT: Import → From a URL… | From a JSON export…
  await page.getByRole('menuitem', { name: 'From a URL…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Import from URL' })
  await dialog.getByLabel('Public URL').fill(`${source.url}?w=24&fm=png`)
  await dialog.getByRole('button', { name: 'Import' }).click()
  await expect(page.getByText(/^Imported /)).toBeVisible()
  await expect(dialog).toBeHidden()
  // The desktop and mobile runs import the same bytes in parallel and assets are content-addressed, so look for the
  // resized copy itself instead of counting assets (other specs upload images at the same time).
  const resized = '*[_type == "separe.imageAsset" && _id != $src && metadata.dimensions.width == 24 && metadata.dimensions.height == 16][0]{_id, "w": metadata.dimensions.width}'
  await expect.poll(() => groq(api, resized, 'raw', { src: source._id })).toMatchObject({ w: 24 })
  await noHorizontalScroll(page)
})
