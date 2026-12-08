// Settings › General › Delete project. Typing the project ID enables the button; the project is
// gone afterwards and the Studio leaves it. Account › Profile tells people who are not instance admins to ask one for
// a new email address (the signed-in admin keeps Change email).
import { test, expect, uid } from '../support/fixtures.ts'

test('delete a project from its settings', async ({ page, api }) => {
  const name = `Delete me ${uid()}`
  const r = await api.post('/v1/projects', { data: { name } })
  expect(r.ok(), await r.text()).toBeTruthy()
  const pid = (await r.json()).project.id as string

  await page.goto(`/admin/p/${pid}/production/settings/general`)
  const section = page.getByTestId('delete-project-section')
  await expect(section).toBeVisible()
  await section.getByTestId('delete-project-open').click()
  const submit = page.getByTestId('delete-project-submit')
  await expect(submit).toBeDisabled()
  await page.getByTestId('delete-project-confirm').fill('wrong')
  await expect(submit).toBeDisabled()
  await page.getByTestId('delete-project-confirm').fill(pid)
  await submit.click()
  await expect(page.getByText(`Project “${name}” deleted`)).toBeVisible()
  await expect(page).not.toHaveURL(new RegExp(`/p/${pid}/`))
  expect((await api.get(`/v1/projects/${pid}`)).status()).toBe(404)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})

test('the instance admin keeps Change email on Account › Profile', async ({ page }) => {
  await page.goto('/admin/account/profile')
  await expect(page.getByRole('button', { name: 'Change email' })).toBeVisible()
  await expect(page.getByTestId('email-change-admin-only')).toHaveCount(0)
})
