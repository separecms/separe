// TES-354: SEO site defaults. The SEO tool page's Site defaults tab (checklist, homepage preview, the empty state of a
// project without a seoSite field) and the inherited values the `seo` field shows as placeholders. Desktop and 375 px.
import { test, expect, uid, PID, createDoc, openDoc, studio, type APIRequestContext } from '../support/fixtures.ts'

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const tool = (pid: string) => `/admin/p/${pid}/production/plugins/seo/seo#site-defaults`

test('site defaults: the demo\'s checklist, homepage preview and the link to the settings document', async ({ page }) => {
  await page.goto(tool(PID))
  const view = page.getByTestId('site-defaults')
  await expect(view).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Site defaults' })).toHaveAttribute('aria-selected', 'true')
  // The seed's site settings: the site name comes from the document's own field, the share image is large enough.
  const checklist = page.getByTestId('site-checklist')
  await expect(checklist.locator('[data-check="name"]')).toHaveAttribute('data-status', 'done')
  await expect(checklist.locator('[data-check="name"]')).toContainText('Separe Demo')
  await expect(checklist.locator('[data-check="image"]')).toHaveAttribute('data-status', 'done')
  await expect(checklist.locator('[data-check="verification"]')).toBeVisible()
  // The homepage: "site name · tagline", the site description, and where the title comes from.
  const home = view.getByTestId('homepage-preview')
  await expect(home.getByRole('figure', { name: 'Desktop search result preview' })).toContainText('Separe Demo · Structured content, big ideas')
  await expect(home.getByRole('figure', { name: 'Facebook and LinkedIn card preview' })).toContainText('Separe Demo · Structured content, big ideas')
  await expect(view).toContainText('Title from Site settings › Site name + Tagline')
  // TES-359: the demo's app route /contact with its own title, and where it comes from.
  const contact = page.getByTestId('app-routes').locator('[data-route="/contact"]')
  await expect(contact.getByRole('figure', { name: 'Desktop search result preview' })).toContainText('Contact us · Separe Demo')
  await expect(contact).toContainText('Site settings › SEO › App routes › /contact › Meta title')
  await expect(page.getByTestId('edit-site-settings')).toHaveAttribute('href', /siteSettings--main/)
  await noOverflow(page)
})

async function emptyProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Site defaults ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'seo', type: 'seo' }] }] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  return pid
}

test('site defaults: without a seoSite field the tab explains how to add one; with it, the checklist', async ({ page, api }) => {
  const pid = await emptyProject(api)
  await page.goto(tool(pid))
  const empty = page.getByTestId('site-defaults-empty')
  await expect(empty).toBeVisible()
  await expect(empty).toContainText('No site defaults yet')
  await expect(empty).toContainText("type: 'seoSite'") // the schema snippet
  await expect(empty).toContainText('seo_settings_check') // the agent prompt
  await expect(empty.getByRole('button', { name: 'Copy' }).first()).toBeVisible()
  await noOverflow(page)

  // Add the singleton with a seoSite field and fill it: the tab shows the checklist with what is still missing.
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'seo', type: 'seo' }] },
    { name: 'siteSettings', type: 'document', singleton: true, title: 'Site settings', fields: [{ name: 'seo', type: 'seoSite' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'siteSettings', attributes: { _type: 'siteSettings', seo: { siteName: 'Acme Roasters', tagline: 'Coffee, fresh' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'siteSettings' },
  ] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  await page.reload()
  const view = page.getByTestId('site-defaults')
  await expect(view).toBeVisible()
  const checklist = page.getByTestId('site-checklist')
  await expect(checklist.locator('[data-check="name"]')).toHaveAttribute('data-status', 'done')
  await expect(checklist.locator('[data-check="description"]')).toHaveAttribute('data-status', 'todo')
  await expect(checklist.locator('[data-check="image"]')).toHaveAttribute('data-status', 'todo')
  await expect(view).toContainText('Acme Roasters')
  await noOverflow(page)
})

test('TES-359 app routes: add one in the Site defaults tab, preview it live, save and publish it', async ({ page, api }) => {
  const pid = await emptyProject(api)
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'seo', type: 'seo' }] },
    { name: 'siteSettings', type: 'document', singleton: true, title: 'Site settings', fields: [{ name: 'seo', type: 'seoSite' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'siteSettings', attributes: { _type: 'siteSettings', seo: { siteName: 'Acme Roasters', description: 'Fresh coffee from a small roastery, delivered.',
      pages: [{ _key: 'c', _type: 'seoSitePage', route: '/contact', title: 'Talk to Acme Roasters' }] } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'siteSettings' },
  ] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  await page.goto(tool(pid))
  const card = page.getByTestId('app-routes')
  await expect(card).toBeVisible()
  await expect(card.getByTestId('app-route')).toHaveCount(1)
  await expect(card.getByRole('figure', { name: 'Desktop search result preview' }).first()).toContainText('Talk to Acme Roasters')
  await expect(card).toContainText('Site settings › SEO › App routes › /contact › Meta title')
  // A new row: the route name through the template until a title is typed, then that title; the duplicate is flagged.
  await card.getByRole('button', { name: 'Add app route' }).click()
  const row = card.getByTestId('app-route').nth(1)
  await row.getByRole('textbox', { name: 'Route' }).fill('/contact')
  await expect(row).toContainText('/contact is listed twice')
  await row.getByRole('textbox', { name: 'Route' }).fill('/search')
  await expect(row.getByRole('figure', { name: 'Desktop search result preview' })).toContainText('Search – Acme Roasters')
  await row.getByRole('textbox', { name: 'Meta title' }).fill('Search the roastery')
  await expect(row.getByRole('figure', { name: 'Desktop search result preview' })).toContainText('Search the roastery')
  await row.getByRole('switch', { name: 'Hide from search engines (noindex)' }).click()
  await expect(card).toContainText('Unsaved changes')
  await noOverflow(page)
  await card.getByTestId('publish-app-routes').click()
  await expect(card).not.toContainText('Unsaved changes')
  await expect.poll(async () => (await (await api.get(`/plugins/seo/${pid}/settings/check`)).json()).pages?.map((p: { route: string }) => p.route)).toEqual(['/contact', '/search'])
  const doc = await (await api.get(`/p/${pid}/v1/data/doc/production/siteSettings`)).json()
  expect(JSON.stringify(doc)).toContain('Search the roastery')
})

test('the seo field shows inherited values as placeholders, and goes back to them', async ({ page, api }) => {
  const title = uid('Inherit ')
  const id = await createDoc(api, 'post', { title, slug: { current: title.toLowerCase().replace(/\s+/g, '-') }, publishedAt: '2026-11-02T09:00:00Z', _lang: 'en', excerpt: 'A short excerpt that the meta description inherits.' })
  await openDoc(page, 'post', id)
  await page.getByRole('tab', { name: 'All fields' }).click()
  const metaTitle = page.getByRole('textbox', { name: 'Meta title' })
  await metaTitle.scrollIntoViewIfNeeded()
  // The title through the site's title template (the seed sets the separator "·").
  await expect(metaTitle).toHaveAttribute('placeholder', `${title} · Separe Demo`)
  await expect(metaTitle).toHaveValue('')
  const hint = page.locator('[data-testid="inherited-hint"]').filter({ hasText: 'title template' }).first()
  await expect(hint).toContainText('Inherited from')
  // The meta description inherits the excerpt (not the site description: that is the homepage's).
  const description = page.getByRole('textbox', { name: 'Meta description' })
  await expect(description).toHaveAttribute('placeholder', 'A short excerpt that the meta description inherits.')
  await expect(page.locator('[data-testid="inherited-hint"]').filter({ hasText: 'This page › Excerpt' })).toBeVisible()
  await noOverflow(page)

  // Typing overrides it; "Use the inherited value" empties the field again.
  await metaTitle.fill('My own title for this page')
  const override = page.locator('[data-testid="inherited-hint"]').filter({ hasText: 'Overrides the value from' }).first()
  await expect(override).toBeVisible()
  await override.getByRole('button', { name: 'Use the inherited value' }).click()
  await expect(metaTitle).toHaveValue('')
  await expect(metaTitle).toHaveAttribute('placeholder', `${title} · Separe Demo`)
})

test('the front page\'s SEO view says it is the homepage', async ({ page }) => {
  await page.goto(studio('/content/page/home'))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.getByRole('tab', { name: 'SEO' }).last().click()
  const view = page.getByTestId('seo-view')
  await expect(view).toBeVisible()
  await expect(view.getByTestId('seo-homepage')).toContainText('Homepage of Separe Demo')
  await expect(view.getByRole('figure', { name: 'Desktop search result preview' })).toContainText('Separe Demo · Structured content, big ideas')
  await noOverflow(page)
})
