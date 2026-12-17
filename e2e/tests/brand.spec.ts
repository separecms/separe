// TES-830: the Brand card in Settings › General of an organization and of a project, used through the Studio (brand
// images are Studio-only, so no token takes part). A fresh organization and project of their own: the organization's
// display name, logo and mark; the project shows them as "From the organization" and its topbar project switcher shows
// the organization's mark; the project's own mark and dark logo win (the two logos go together); Remove falls back to the organization again; a
// mark that is not square is refused with a hint. Desktop only.
import { test, expect, uid, seeded } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

const file = (name: string, buffer: Buffer) => ({ name, mimeType: 'image/png', buffer })

test('brand: an organization\'s brand, a project falling back to it, the project\'s own mark and dark logo, remove', async ({ browser, api }) => {
  const owner = { email: `${uid('brand-')}@example.com`, password: 'brand-e2e-password-1' }
  const user = await api.post('/v1/instance/users', { data: { ...owner, name: 'Brand Owner' } })
  expect(user.status(), await user.text()).toBe(201)
  const userId = (await user.json()).user.id as string
  const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: `Brand ${uid()}`, slug: uid('brand-org-'), administratorEmail: owner.email } })
  expect(org.status(), await org.text()).toBe(201)
  const oid = (await org.json()).organization.id as string

  // The organization's administrator signs in to the Studio and creates the project.
  const context = await browser.newContext({ baseURL: seeded.url, viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const csrf = (await (await page.request.post('/v1/auth/login', { data: owner })).json()).csrfToken as string
  const created = await page.request.post(`/v1/organizations/${oid}/projects`, { data: { name: 'Brand project' }, headers: { 'x-csrf-token': csrf } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  try {
    // The organization: a display name, a logo and a mark.
    await page.goto(`/admin/organizations/${oid}/settings/general`)
    const orgCard = page.getByTestId('brand-card')
    await expect(orgCard).toBeVisible()
    await orgCard.getByTestId('brand-name').fill('Acme Group')
    await orgCard.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(orgCard.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    await orgCard.getByTestId('brand-input-logo').setInputFiles(file('logo.png', png(160, 40, [20, 40, 200])))
    await expect(orgCard.getByRole('button', { name: 'Replace logo' })).toBeVisible()
    await orgCard.getByTestId('brand-input-mark').setInputFiles(file('mark.png', png(64, 64, [20, 40, 200])))
    await expect(orgCard.getByRole('button', { name: 'Replace mark' })).toBeVisible()
    // A mark that is not square is refused, with the rule as the hint.
    await orgCard.getByTestId('brand-input-mark').setInputFiles(file('wide.png', png(200, 64)))
    await expect(orgCard.getByTestId('brand-error-mark')).toBeVisible()

    // The project: nothing of its own yet, so the organization's logo and mark, marked as such, and its name as the
    // placeholder of the display name.
    await page.goto(`/admin/p/${pid}/production/settings/general`)
    const card = page.getByTestId('brand-card')
    await expect(card).toBeVisible()
    await expect(card.getByTestId('brand-name')).toHaveAttribute('placeholder', 'Acme Group')
    await expect(card.getByTestId('brand-from-org-logo')).toBeVisible()
    await expect(card.getByTestId('brand-from-org-mark')).toBeVisible()
    await expect(card.getByRole('button', { name: 'Upload mark' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Remove mark' })).toHaveCount(0)
    // The topbar project switcher shows the effective mark: the organization's.
    const trigger = page.getByTestId('project-switcher')
    const mark = trigger.locator('[data-brand-mark]')
    await expect(mark).toBeVisible()
    const orgMark = await mark.getAttribute('src')

    // The project's own mark and dark logo.
    await card.getByTestId('brand-input-mark').setInputFiles(file('own-mark.png', png(96, 96, [200, 40, 20])))
    await expect(card.getByRole('button', { name: 'Remove mark' })).toBeVisible()
    await expect(card.getByTestId('brand-from-org-mark')).toHaveCount(0)
    await expect(mark).not.toHaveAttribute('src', orgMark!)
    await card.getByTestId('brand-input-logoDark').setInputFiles(file('dark.png', png(160, 40, [240, 240, 240])))
    await expect(card.getByRole('button', { name: 'Remove logo for dark backgrounds' })).toBeVisible()
    // The two logos go together: with a dark logo of its own, the project no longer shows the organization's logo.
    await expect(card.getByTestId('brand-from-org-logo')).toHaveCount(0)

    // The switcher's menu shows the project with its mark.
    await trigger.click()
    await expect(page.getByTestId(`project-switcher-${pid}`).locator('[data-brand-mark]')).toBeVisible()
    await page.keyboard.press('Escape')

    // Remove: the organization's mark again, in the card and the topbar.
    await card.getByRole('button', { name: 'Remove mark' }).click()
    await expect(card.getByTestId('brand-from-org-mark')).toBeVisible()
    await expect(mark).toHaveAttribute('src', orgMark!)
    await card.getByRole('button', { name: 'Remove logo for dark backgrounds' }).click()
    await expect(card.getByRole('button', { name: 'Upload logo for dark backgrounds' })).toBeVisible()
    await expect(card.getByTestId('brand-from-org-logo')).toBeVisible()
  } finally {
    await page.request.delete(`/v1/projects/${pid}?confirm=${pid}`, { headers: { 'x-csrf-token': csrf } })
    await context.close()
    await api.delete(`/v1/organizations/${oid}`)
    await api.delete(`/v1/instance/users/${userId}`)
  }
})
