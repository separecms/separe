// Settings › General › Delete project. Typing the project ID enables the button; the project is off afterwards and the
// Studio leaves it. TES-925: it is in the trash: Undo in the message, Restore and Delete for good in Organization
// settings › Deleted projects, and Server admin › Deleted projects with the days. Account › Profile tells people who are not instance admins to ask one for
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
  await expect(page.getByTestId('delete-project')).toContainText('90 days')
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

test('the trash of projects: Undo, Restore, Delete for good, all by keyboard', async ({ page, api }) => {
  const name = `Trash me ${uid()}`
  const { id: pid, organizationId: oid } = (await (await api.post('/v1/projects', { data: { name } })).json()).project as { id: string; organizationId: string }
  const status = async () => (await api.get(`/v1/projects/${pid}`)).status()

  await page.goto(`/admin/p/${pid}/production/settings/general`)
  await page.getByTestId('delete-project-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('delete-project-confirm')).toBeFocused()
  await page.keyboard.type(pid)
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText(`Project “${name}” restored`)).toBeVisible()
  expect(await status()).toBe(200)

  expect((await api.delete(`/v1/projects/${pid}?confirm=${pid}`)).ok()).toBeTruthy()
  await page.goto(`/admin/organizations/${oid}`)
  await page.getByTestId('deleted-projects-link').click()
  const row = page.getByTestId(`deleted-project-${pid}`)
  await expect(row).toContainText('90 days')
  await row.getByTestId('deleted-project-restore').focus()
  await page.keyboard.press('Enter')
  await expect(row).toHaveCount(0)
  expect(await status()).toBe(200)

  expect((await api.delete(`/v1/projects/${pid}?confirm=${pid}`)).ok()).toBeTruthy()
  await page.goto('/admin/instance/deleted-projects')
  await expect(page.getByTestId('trash-days')).toHaveValue('90')
  await row.getByTestId('deleted-project-purge').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('purge-project-confirm')).toBeFocused()
  await page.keyboard.type('Trash')
  await expect(page.getByTestId('purge-project-submit')).toBeDisabled()
  await page.getByTestId('purge-project-confirm').fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByText(`Project “${name}” deleted for good`)).toBeVisible()
  await expect(row).toHaveCount(0)
  const left = (await (await api.get('/v1/instance/deleted-projects')).json()).projects as { id: string }[]
  expect(left.some((p) => p.id === pid)).toBe(false)
})

test('the instance admin keeps Change email on Account › Profile', async ({ page }) => {
  await page.goto('/admin/account/profile')
  await expect(page.getByRole('button', { name: 'Change email' })).toBeVisible()
  await expect(page.getByTestId('email-change-admin-only')).toHaveCount(0)
})
