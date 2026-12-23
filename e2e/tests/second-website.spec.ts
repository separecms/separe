// TES-960: another website in a project. The dialog asks whether an address is the website's new one or another website,
// shows what changes from a dry run, saves nothing before the last button, and gives the existing documents to today's
// website in the request that adds the new one.
import { test, expect, uid, seeded, studio, type APIRequestContext, type Page } from '../support/fixtures.ts'

type Settings = { preview?: { url?: string; secret?: string }; sites?: { id: string; name: string; url: string; previewUrl?: string }[] }
const PREVIEW = '/api/draft-mode/enable?redirect={path}'
const fields = [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }]
const types = (scoped: boolean) => [
  { name: 'post', title: 'Article', type: 'document', ...(scoped ? { siteScoped: true } : {}), fields },
  { name: 'page', title: 'Page', type: 'document', ...(scoped ? { siteScoped: true } : {}), fields },
  { name: 'author', title: 'Author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
]
async function ok(res: { ok(): boolean; text(): Promise<string>; json(): Promise<any> }) { expect(res.ok(), await res.text()).toBe(true); return res.json() }

/** A project with two articles, a page and an author, connected at `preview` when there is one. */
const made: string[] = []
test.afterEach(async ({ api }) => { for (const pid of made.splice(0)) await api.delete(`/v1/projects/${pid}?confirm=${pid}`) })
async function newProject(api: APIRequestContext, { scoped = true, preview }: { scoped?: boolean; preview?: string } = {}) {
  const pid = (await ok(await api.post('/v1/projects', { data: { name: uid('Second ') } }))).project.id as string
  made.push(pid)
  await ok(await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: types(scoped) } } }))
  const doc = (_type: string, n: number) => ({ createOrReplace: { _id: `${_type}-${n}`, _type, title: `${_type} ${n}`, slug: { _type: 'slug', current: `${_type}-${n}` } } })
  await ok(await api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [doc('post', 1), doc('post', 2), doc('page', 1), { createOrReplace: { _id: 'ann', _type: 'author', name: 'Ann' } }] } }))
  if (preview) await ok(await api.patch(`/v1/projects/${pid}`, { data: { settings: { preview: { url: preview, secret: 'in-use' } } } }))
  return pid
}
const settings = async (api: APIRequestContext, pid: string) => (await ok(await api.get(`/v1/projects/${pid}`))).project.settings as Settings
const query = async (api: APIRequestContext, pid: string, q: string) => (await ok(await api.get(`/p/${pid}/v1/data/query/production?query=${encodeURIComponent(q)}`))).result
const origins = async (api: APIRequestContext, pid: string) => JSON.stringify(await ok(await api.get(`/v1/projects/${pid}/cors`)))
const open = async (page: Page, pid: string) => { await page.goto(`/admin/p/${pid}/production/settings/websites`); await expect(page.getByTestId('connect-website')).toBeVisible() }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('another website: names, what changes, and the documents stay on the first one', async ({ page, api }) => {
  const pid = await newProject(api, { preview: 'https://www.example.com/preview?to={path}' })
  await open(page, pid)
  await page.getByTestId('connect-website').click()
  await page.getByLabel('Website address').fill('blog.example.com')
  await button(page, 'Connect website').click()
  await expect(page.getByTestId('connect-choose')).toContainText("This project's website is https://www.example.com. You entered https://blog.example.com.")
  await expect(page.getByRole('radio', { name: /^Add another website/ })).toBeChecked()
  await button(page, 'Continue').click()

  // Problems are said at the field, before anything is sent.
  const names = page.getByTestId('add-website-names')
  const today = names.getByRole('group', { name: 'Your website today' })
  const added = names.getByRole('group', { name: 'New website' })
  await expect(added.getByLabel('Name')).toHaveValue('Blog')
  await added.getByLabel('Website ID').fill('main')
  await today.getByLabel('Name').fill('')
  await button(page, 'Continue').click()
  await expect(added.getByText('Another website has this ID.')).toBeVisible()
  await expect(today.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true')
  await added.getByLabel('Website ID').fill('blog')
  await today.getByLabel('Name').fill('Museum')
  await button(page, 'Continue').click()

  const review = page.getByTestId('add-website-review')
  await expect(review).toContainText('3 existing documents')
  await expect(review.getByTestId('review-shared')).toContainText('All documents of Author.')
  await expect(review.getByTestId('review-live')).toContainText('Museum stays online while the website is added, and its page addresses stay the same.')
  expect((await settings(api, pid)).sites ?? []).toEqual([])
  await review.getByRole('combobox', { name: 'Websites of Page' }).click()
  await page.getByRole('option', { name: 'Both websites' }).click()
  await page.getByTestId('add-website-confirm').click()

  const done = page.getByTestId('connect-done')
  await expect(done).toContainText('Blog is added')
  await expect(done.getByTestId('connect-site-filter')).toContainText('$site in _sites')
  await expect(done).toContainText('SEPARE_PREVIEW_SECRET=in-use')
  const s = await settings(api, pid)
  expect(s.sites).toEqual([
    { id: 'main', name: 'Museum', url: 'https://www.example.com', previewUrl: 'https://www.example.com/preview?to={path}' },
    { id: 'blog', name: 'Blog', url: 'https://blog.example.com', previewUrl: `https://blog.example.com${PREVIEW}` },
  ])
  expect(await query(api, pid, '*[_type == "post" && "main" in _sites]._id')).toHaveLength(2)
  expect(await query(api, pid, '*[_type == "post" && "blog" in _sites]._id')).toEqual([])
  expect(await query(api, pid, '*[_type == "page"][0]._sites')).toEqual(['main', 'blog'])
  expect(await origins(api, pid)).toContain('https://blog.example.com')
  await button(page, 'Done').click()
  await expect(page.getByTestId('website-blog')).toBeVisible()
  await expect(page.getByTestId('unassigned-notice')).toHaveCount(0)

  // A third one: no question about the others, whose documents stay where they are.
  await page.getByTestId('websites-list').getByRole('button', { name: 'Add website' }).click()
  await page.getByLabel('Website address').fill('https://blog.example.com')
  await button(page, 'Continue').click()
  await expect(page.getByRole('alert')).toContainText('Blog already has this address.')
  await page.getByLabel('Website address').fill('https://shop.example.com')
  await button(page, 'Continue').click()
  await expect(page.getByRole('group', { name: 'Your website today' })).toHaveCount(0)
  await button(page, 'Continue').click()
  await expect(page.getByTestId('review-own')).toContainText('Documents of Article and Page keep the websites they have.')
  await page.getByTestId('add-website-confirm').click()
  await expect(page.getByTestId('connect-done')).toContainText('Shop is added')
  expect((await settings(api, pid)).sites?.map((x) => x.id)).toEqual(['main', 'blog', 'shop'])
  expect(await query(api, pid, '*[_type == "post" && "main" in _sites]._id')).toHaveLength(2)
})

test('a new address of the same website; a wrong address and leaving change nothing', async ({ page, api }) => {
  const pid = await newProject(api, { preview: 'http://localhost:3000/preview?to={path}' })
  await open(page, pid)
  await page.getByTestId('connect-website').click()
  await page.getByLabel('Website address').fill('museum')
  await button(page, 'Connect website').click()
  await expect(page.getByRole('alert')).toContainText('Enter an address like https://www.example.com')

  // As far as the last step, then away.
  await page.getByLabel('Website address').fill('https://www.example.com')
  await button(page, 'Connect website').click()
  await page.getByRole('radio', { name: /^Add another website/ }).click()
  await button(page, 'Continue').click()
  await expect(page.getByTestId('add-website-names')).toContainText('This is a development address.')
  await button(page, 'Continue').click()
  await expect(page.getByTestId('add-website-review')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const before = await settings(api, pid)
  expect(before.sites ?? []).toEqual([])
  expect(before.preview?.url).toBe('http://localhost:3000/preview?to={path}')
  expect(await origins(api, pid)).not.toContain('https://www.example.com')

  // From a development server to the public address is most likely the same website.
  await page.getByTestId('connect-website').click()
  await page.getByLabel('Website address').fill('https://www.example.com')
  await button(page, 'Connect website').click()
  await expect(page.getByRole('radio', { name: /^Replace your website's address/ })).toBeChecked()
  await button(page, 'Replace address').click()
  await expect(page.getByTestId('connect-done')).toContainText('http://localhost:3000 is still allowed too')
  const after = await settings(api, pid)
  expect(after.preview).toEqual({ url: 'https://www.example.com/preview?to={path}', secret: 'in-use' })
  expect(after.sites ?? []).toEqual([])
})

test('a refused change keeps the dialog and the project; a later step can be tried again', async ({ page, api }) => {
  const pid = await newProject(api, { preview: `https://www.example.com${PREVIEW}` })
  await open(page, pid)
  await button(page, 'Add website').click()
  await page.getByLabel('Website address').fill('blog.example.com')
  await button(page, 'Continue').click()
  await button(page, 'Continue').click()
  await page.route('**/sites', (r) => r.fulfill({ status: 409, json: { error: { code: 'dataset_frozen', message: 'The websites were not changed: the dataset is frozen', hint: 'Send the same request again when it is open.' } } }))
  await page.getByTestId('add-website-confirm').click()
  await expect(page.getByTestId('add-website-review')).toContainText('The websites were not changed')
  await page.unroute('**/sites')
  // While the request runs, Escape does not hide how it ends.
  await page.route('**/sites', async (r) => { await new Promise((d) => setTimeout(d, 1500)); await r.continue() })
  await page.route('**/cors', (r) => r.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Try later' } } }))
  await page.getByTestId('add-website-confirm').click()
  await expect(page.getByTestId('review-live')).toContainText('Keep this window open.')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toContainText('Blog is added, one step is left')
  expect((await settings(api, pid)).sites).toHaveLength(2)
  await page.unroute('**/cors')
  await button(page, 'Try again').click()
  await expect(page.getByTestId('connect-done')).toBeVisible()
  expect(await origins(api, pid)).toContain('https://blog.example.com')
})

test('documents on no website: a type that chooses later, and the way to give them one', async ({ page, api }) => {
  const pid = await newProject(api, { scoped: false, preview: `https://www.example.com${PREVIEW}` })
  await open(page, pid)
  await button(page, 'Add website').click()
  await page.getByLabel('Website address').fill('blog.example.com')
  await button(page, 'Continue').click()
  await button(page, 'Continue').click()
  await expect(page.getByTestId('review-shared')).toContainText('Every document will be on both websites')
  await page.getByTestId('add-website-confirm').click()
  await button(page, 'Done').click()

  await ok(await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: types(true) }, force: true } }))
  await page.reload()
  await expect(page.getByTestId('unassigned-notice')).toContainText('3 documents are on no website')
  await button(page, 'Choose their websites').click()
  await page.getByRole('combobox', { name: 'Websites of Article' }).click()
  await page.getByRole('option', { name: 'Only Blog' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByTestId('unassigned-notice')).toHaveCount(0)
  expect(await query(api, pid, '*[_type == "post"]._sites')).toEqual([['blog'], ['blog']])
  expect(await query(api, pid, '*[_type == "page"][0]._sites')).toEqual(['main'])
})

test('the schema builder has the switch', async ({ page, api }) => {
  const pid = (await ok(await api.post('/v1/projects', { data: { name: uid('Switch ') } }))).project.id as string
  made.push(pid)
  await ok(await api.put(`/v1/projects/${pid}/schema/types/post`, { data: { name: 'post', title: 'Article', type: 'document', fields } }))
  await page.goto(`/admin/p/${pid}/production/schema/post`)
  await button(page, 'Edit fields').or(page.getByRole('link', { name: 'Edit fields' })).click()
  await page.getByRole('tab', { name: 'Settings' }).or(page.getByRole('button', { name: 'Settings', exact: true })).first().click()
  await page.getByRole('switch', { name: 'Each document chooses its websites' }).click()
  await button(page, 'Review and save').click()
  await button(page, 'Save schema').click()
  await expect.poll(async () => (await ok(await api.get(`/v1/projects/${pid}/schema`))).schema?.types?.find((t: { name: string }) => t.name === 'post')?.siteScoped).toBe(true)
})

test('without the right to change settings there is nothing to click', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  expect((await context.request.post('/v1/auth/login', { data: { email: 'sam@example.com', password: 'demo' } })).ok()).toBe(true) // a developer
  const page = await context.newPage()
  await page.goto(studio('/settings/websites'))
  await expect(page.getByTestId('websites-list')).toBeVisible()
  await expect(page.getByText('Changing settings needs the admin role.')).toBeVisible()
  await expect(page.getByTestId('connect-website')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add website' })).toHaveCount(0)
  await expect(page.getByTestId('unassigned-notice')).toHaveCount(0)
  await context.close()
})
