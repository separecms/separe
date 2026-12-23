// TES-960: Settings › Websites is one form over `settings.preview` and `settings.sites`. A project with one website never
// gets a `sites` entry from it, and the preview secret survives everything but emptying its own field.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Websites ') } })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).project.id as string
}
const stored = async (api: APIRequestContext, pid: string) => (await (await api.get(`/v1/projects/${pid}`)).json()).project.settings as { preview?: Record<string, unknown>; sites?: Record<string, unknown>[] }

test('one website: the preview settings, and no site is created', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/websites`)
  await expect(page.getByRole('heading', { name: 'Draft preview' })).toBeVisible()
  await expect(page.getByTestId('websites-list')).toHaveCount(0)
  await expect(page.getByLabel('Other preview addresses')).toBeHidden()

  await page.getByLabel('Preview URL').fill('https://www.example.com/api/draft-mode/enable?redirect={path}')
  await page.getByLabel('Preview secret', { exact: true }).fill('one-secret')
  await expect(page.getByRole('button', { name: 'Test preview URL' })).toBeDisabled()
  await page.getByRole('button', { name: 'Advanced' }).click()
  await page.getByLabel('Other preview addresses').fill('https://staging.example.com')
  await page.getByRole('button', { name: 'Save websites' }).click()
  await expect(page.getByText('Websites saved')).toBeVisible()
  const s = await stored(api, pid)
  expect(s.preview).toEqual({ url: 'https://www.example.com/api/draft-mode/enable?redirect={path}', secret: 'one-secret', origins: ['https://staging.example.com'] })
  expect(s.sites ?? []).toEqual([])

  // An empty preview URL does not take the secret with it.
  await page.getByLabel('Preview URL').fill('')
  await page.getByLabel('Other preview addresses').fill('')
  await page.getByRole('button', { name: 'Save websites' }).click()
  await expect.poll(async () => (await stored(api, pid)).preview).toEqual({ secret: 'one-secret' })
})

test('several websites: one line each, problems open the card, one save', async ({ page, api }) => {
  const pid = await newProject(api)
  const put = await api.put(`/v1/projects/${pid}/sites`, { data: { sites: [{ id: 'main', name: 'Main website', url: 'https://www.example.com' }, { id: 'journal', name: 'Blog', url: 'https://blog.example.com' }] } })
  expect(put.status(), await put.text()).toBe(200)
  await page.goto(`/admin/p/${pid}/production/settings/websites`)
  const added = page.getByTestId('website-journal')
  await added.getByRole('button', { name: /^Blog/ }).click()
  await added.getByLabel('Name').fill('Journal')
  await added.getByLabel('Address').fill('journal.example.com')
  // Another website starts from the saved list, so it waits for these changes.
  await expect(page.getByTestId('websites-list').getByRole('button', { name: 'Add website' })).toBeDisabled()
  await page.getByLabel('Preview secret', { exact: true }).fill('shared-secret')
  await page.getByRole('button', { name: 'Save websites' }).click()
  await expect(added.getByRole('alert')).toContainText('The address must start with')
  expect((await stored(api, pid)).sites?.[1].name).toBe('Blog')

  await added.getByLabel('Address').fill('https://journal.example.com')
  await page.getByRole('button', { name: 'Save websites' }).click()
  await expect(page.getByText('Websites saved')).toBeVisible()
  const s = await stored(api, pid)
  expect(s.sites).toEqual([{ id: 'main', name: 'Main website', url: 'https://www.example.com' }, { id: 'journal', name: 'Journal', url: 'https://journal.example.com' }])
  expect(s.preview).toEqual({ secret: 'shared-secret' })

  // With several websites the cards are closed until opened, by keyboard too.
  await page.reload()
  const main = page.getByTestId('website-main')
  await expect(main.getByText('https://www.example.com')).toBeVisible()
  await expect(main.getByLabel('Address')).toHaveCount(0)
  await main.getByRole('button', { name: /^Main website/ }).focus()
  await page.keyboard.press('Enter')
  await expect(main.getByLabel('Address')).toHaveValue('https://www.example.com')
  await expect(main.getByLabel('Website ID')).not.toBeEditable()

  await page.getByRole('button', { name: 'Move Journal up' }).click()
  await page.getByRole('button', { name: 'Save websites' }).click()
  await expect.poll(async () => (await stored(api, pid)).sites?.map((x) => x.id)).toEqual(['journal', 'main'])
})

test('Connect a website does not save what is typed on the page behind it', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/websites`)
  await expect(page.getByRole('button', { name: 'Add website' })).toHaveCount(0) // there is none to add another to
  await page.getByRole('button', { name: 'Advanced' }).click()
  await page.getByLabel('Other preview addresses').fill('https://not-saved.example.com')
  await page.getByTestId('connect-website').click()
  await page.getByLabel('Website address').fill('http://localhost:3000')
  await page.getByRole('button', { name: 'Connect website' }).click()
  await expect.poll(async () => (await stored(api, pid)).preview?.url).toContain('http://localhost:3000')
  const first = await stored(api, pid)
  expect(first.preview?.secret).toBeTruthy()
  expect(first.preview?.origins).toBeUndefined()
  expect(first.sites ?? []).toEqual([])

  // Connecting again (the production address, later) keeps the secret the website already has.
  await page.reload()
  await page.getByTestId('connect-website').click()
  await page.getByLabel('Website address').fill('https://www.example.com')
  await page.getByRole('button', { name: 'Connect website' }).click()
  await expect(page.getByRole('radio', { name: /^Replace your website's address/ })).toBeChecked()
  await page.getByRole('button', { name: 'Replace address' }).click()
  await expect.poll(async () => (await stored(api, pid)).preview?.url).toContain('https://www.example.com')
  expect((await stored(api, pid)).preview?.secret).toBe(first.preview?.secret)
})
