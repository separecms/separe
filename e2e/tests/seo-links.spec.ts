// SEO › Audit › Links (TES-563): a link to a page that moved is listed with the page it is on, the proposed redirect fixes
// it, and the analysis tab of the document names it. The SEO tab also asks the server about a keyphrase typed just now.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

const link = (text: string, href: string) => [{ _type: 'block', _key: 'b', style: 'normal', children: [{ _type: 'span', _key: 's', text, marks: ['m'] }], markDefs: [{ _key: 'm', _type: 'link', href }] }]

async function site(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Links ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true) }
  await ok(api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'seo', type: 'seo' }] }] } } }))
  await ok(api.patch(`/v1/projects/${pid}/i18n`, { data: { i18n: { permalinks: { post: { pattern: '/blog/{slug}' } } } } }))
  await ok(api.put(`/v1/projects/${pid}/sites`, { data: { sites: [{ id: 'main', name: 'Main site', url: 'https://main.example.com' }] } }))
  const post = (id: string, title: string, more: object) => ({ createOrReplace: { _id: id, _type: 'post', title, slug: { _type: 'slug', current: id }, ...more } })
  await ok(api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [
    post('coffee', 'Brewing coffee', { seo: { _type: 'seo', focusKeyphrase: 'brewing coffee' } }), post('hello', 'Hello', { body: link('our guide', '/old-blog/coffee') })] } }))
  return pid
}

test('a broken link: the list, the analysis of the page, and the redirect that fixes it', async ({ page, api }) => {
  const pid = await site(api)
  await page.goto(`/admin/p/${pid}/production/plugins/seo/seo#links`)
  const view = page.getByTestId('seo-links')
  const row = view.getByRole('row').filter({ hasText: '/old-blog/coffee' })
  await expect(row).toContainText('No such page')
  await expect(row).toContainText('/blog/coffee looks like the page it meant')
  await expect(row.getByRole('link', { name: 'Hello' })).toHaveAttribute('href', new RegExp('/content/post/hello$'))
  await expect(view.getByTestId('seo-links-external')).toContainText('not checked')
  await expect(view.getByRole('button', { name: 'Check now' })).toHaveCount(0)
  await row.getByRole('button', { name: 'Add redirect' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Add redirect' }).click()
  await expect(page.getByText('Redirect added')).toBeVisible()
  await expect(row).toContainText('Redirects')
  await expect(row.getByRole('button', { name: 'Add redirect' })).toHaveCount(0)
  await api.delete(`/v1/projects/${pid}`)
})

test('the analysis names a broken link and a keyphrase another page has, also one typed just now', async ({ page, api }) => {
  const pid = await site(api)
  await page.goto(`/admin/p/${pid}/production/content/post/hello`)
  await page.getByRole('tab', { name: /SEO analysis/ }).click()
  await expect(page.getByText('1 link leads nowhere: “our guide”.')).toBeVisible()
  const r = await api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [{ create: { _id: 'drafts.hello', _type: 'post', title: 'Hello', slug: { _type: 'slug', current: 'hello' }, seo: { _type: 'seo', focusKeyphrase: 'Brewing Coffee' } } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  await expect(page.getByText(/The keyphrase is already the focus of 1 other document \(Brewing coffee\)/)).toBeVisible()
  await api.delete(`/v1/projects/${pid}`)
})
