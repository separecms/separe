// Sitemap settings per site. In a project with two sites, the SEO page's Sitemap view picks "All
// sites (default)" or a site; a site overrides a setting (leaves a type out), saves, and the preview of its sitemap
// changes while the other site's does not; a reset goes back to the setting of all sites. Each run makes its own
// project (desktop and 375 px run at the same time on the shared server).
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

async function twoSites(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Sitemap sites ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
    { name: 'page', type: 'document', title: 'Page', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const i18n = await api.patch(`/v1/projects/${pid}/i18n`, { data: { i18n: {
    languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en',
    routing: { strategy: 'prefix-except-default', trailingSlash: 'never' }, permalinks: { post: { pattern: '/blog/{slug}' }, page: { pattern: '/{slug}' } },
  } } })
  expect(i18n.status(), await i18n.text()).toBe(200)
  const sites = await api.put(`/v1/projects/${pid}/sites`, { data: { sites: [{ id: 'main', name: 'Main site', url: 'https://main.example.com' }, { id: 'blog', name: 'Journal', url: 'https://journal.example.com' }] } })
  expect(sites.status(), await sites.text()).toBe(200)
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'hello', attributes: { _type: 'post', title: 'Hello', slug: { _type: 'slug', current: 'hello' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hello' },
    { actionType: 'sanity.action.document.create', publishedId: 'about', attributes: { _type: 'page', title: 'About', slug: { _type: 'slug', current: 'about' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'about' },
  ] } })
  expect(act.status(), await act.text()).toBe(200)
  return pid
}

test('sitemap settings per site: pick a site, leave a type out, see its preview change; reset to all sites', async ({ page, api }) => {
  const pid = await twoSites(api)
  await page.goto(`/admin/p/${pid}/production/plugins/seo/seo#sitemap`)
  const card = page.getByTestId('seo-sitemap-settings')
  await expect(card).toBeVisible()
  const preview = page.getByTestId('seo-sitemap-preview')
  await expect(preview).toHaveAttribute('data-site', 'main')
  await expect(preview).toContainText('main.example.com/about')

  // All sites (default): the project's settings, no site badges.
  const scope = page.getByTestId('seo-sm-scope')
  await scope.click()
  await expect(page.getByRole('option', { name: 'All sites (default)' })).toBeVisible()
  await page.getByRole('option', { name: 'Journal' }).click()
  await expect(scope).toContainText('Journal')
  await expect(preview).toHaveAttribute('data-site', 'blog')
  await expect(preview).toContainText('Preview: Journal')
  await expect(preview).toContainText('journal.example.com/about')
  await noOverflow(page)

  // The journal leaves pages out: a badge marks its own value, Save writes it, the preview drops the page.
  const row = card.getByTestId('seo-sitemap-page')
  await expect(row).toHaveAttribute('data-site-value', 'false')
  await row.getByRole('switch').click()
  await expect(row).toHaveAttribute('data-on', 'false')
  await expect(row).toHaveAttribute('data-site-value', 'true')
  await expect(row.getByTestId('seo-sm-site-value')).toHaveText('Journal only')
  await page.getByTestId('seo-sm-save').click()
  await expect(page.getByText('Sitemap settings saved for Journal')).toBeVisible()
  const listed = preview.getByRole('table')
  await expect(listed).not.toContainText('journal.example.com/about')
  await expect(listed).toContainText('journal.example.com/blog/hello')
  await expect(preview).toContainText('Left out (1)')
  const stored = await (await api.get(`/v1/projects/${pid}/plugins/seo`)).json()
  expect(stored.plugin.options.sites).toEqual([{ site: 'blog', sitemap: { types: [{ type: 'page', exclude: true }] } }])
  const blogXml = await (await api.get(`/p/${pid}/v1/routes/production/sitemap.xml?site=blog`)).text()
  expect(blogXml).not.toContain('journal.example.com/about')
  await noOverflow(page)

  // The main site keeps the default: its preview still lists the page, and its rows have no badge.
  await scope.click()
  await page.getByRole('option', { name: 'Main site' }).click()
  await expect(preview).toHaveAttribute('data-site', 'main')
  await expect(preview).toContainText('main.example.com/about')
  await expect(card.getByTestId('seo-sitemap-page')).toHaveAttribute('data-on', 'true')
  await expect(card.getByTestId('seo-sm-site-value')).toHaveCount(0)

  // Back on the journal, the reset button puts the type back on the setting of all sites.
  await scope.click()
  await page.getByRole('option', { name: 'Journal' }).click()
  const again = card.getByTestId('seo-sitemap-page')
  await expect(again).toHaveAttribute('data-on', 'false')
  await card.getByTestId('seo-sm-reset-page').focus()
  await page.keyboard.press('Enter') // keyboard accessible
  await expect(again).toHaveAttribute('data-on', 'true')
  await expect(again).toHaveAttribute('data-site-value', 'false')
  await page.getByTestId('seo-sm-save').click()
  await expect(page.getByText('Sitemap settings saved for Journal')).toBeVisible()
  await expect(preview.getByRole('table')).toContainText('journal.example.com/about')
  expect((await (await api.get(`/v1/projects/${pid}/plugins/seo`)).json()).plugin.options.sites).toBeUndefined()
  await noOverflow(page)
})
