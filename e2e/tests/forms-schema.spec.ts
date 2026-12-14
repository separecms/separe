// Schema → Forms. A form defined in code (the seed's, like examples/next-site) has a card with its fields (read-only,
// "Fields defined in code"), the endpoint and embed code, and its settings: 0.17, settings are project settings and
// change here at any time (no deploy). Desktop and 375 px (no horizontal scroll, one h1).
import { test, expect, PID, studio, seeded } from '../support/fixtures.ts'

const overflowX = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('schema: the Forms section and a code-defined form card; settings are editable', async ({ page, api }) => {
  await page.goto(studio('/schema/metrologyOrder'))
  await expect(page.locator('h1')).toHaveCount(1)
  const card = page.getByRole('region', { name: 'Metrology orders' }).first()
  await expect(card).toBeVisible()
  await expect(card.getByText('Fields defined in code').first()).toBeVisible()
  await expect(card.getByText('separe schema deploy').first()).toBeVisible()
  // Fields with their rules, no "Edit fields" while the schema is managed in code.
  await expect(card.getByText('quantity', { exact: true }).first()).toBeVisible() // also in the highlighted embed code
  await expect(card.getByText(/required · 1–500/)).toBeVisible()
  await expect(card.getByRole('button', { name: 'Edit fields' })).toHaveCount(0)
  // Endpoint and embed code.
  await expect(card.getByText(`/p/${PID}/v1/forms/production/metrologyOrder`).first()).toBeVisible()
  await expect(card.getByRole('tab', { name: 'Next.js' })).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) >= 768) await expect(page.getByRole('complementary', { name: 'Types' }).getByRole('button', { name: /Other types/ })).toBeVisible() // TES-826: the forms are not in the Content structure
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // Settings are not code: notifications and websites change here.
  await card.getByRole('button', { name: 'Edit settings' }).click()
  const sheet = page.getByRole('dialog', { name: /Form settings/ })
  await expect(sheet.getByLabel(/Email notifications/)).toBeEnabled()
  const origins = sheet.getByLabel(/Websites that may post/)
  await origins.fill('https://shop.example.com')
  await sheet.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Form settings saved')).toBeVisible()
  await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/forms/metrologyOrder`)).json()).settings.origins).toEqual(['https://shop.example.com'])
  // A field change is a schema change: refused while the schema is managed in code, with a hint (for agents).
  // `fields` is the whole list as GET returns it (a new name is added).
  const form = await (await api.get(`/v1/projects/${PID}/forms/metrologyOrder`)).json()
  const refused = await api.patch(`/v1/projects/${PID}/forms/metrologyOrder`, { data: { fields: [...form.fields, { name: 'extra', type: 'string' }] } })
  expect(refused.status()).toBe(409)
  expect((await refused.json()).error.code).toBe('schema_managed_in_code')
  void seeded
})
