// Which document types the SEO features and the share images apply to. One "Applies to" list per
// plugin: private types (the handbook, every form) never get the SEO analysis or Share image tab, nor the SEO fields;
// the settings show them off with the lock; switching a public type off removes its tabs and its sitemap entries.
// Desktop and 375 px. The test that changes the lists restores them in a finally block (other specs share the server).
import { test, expect, groq, openDoc, PID, resetAppliesTo, studio } from '../support/fixtures.ts'

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const tabs = (page: import('@playwright/test').Page) => page.getByRole('tab')

test('private types: no SEO analysis or Share image tab and no SEO fields; public pages keep both tabs', async ({ page, api }) => {
  const [application] = await groq(api, '*[_type == "jobApplication"] | order(_createdAt desc)[0...1]._id', 'raw')
  const [handbook] = await groq(api, '*[_type == "handbook"][0...1]._id')
  expect(application && handbook).toBeTruthy()
  for (const [type, id] of [['jobApplication', application], ['handbook', handbook]]) {
    await openDoc(page, type, String(id).replace(/^drafts\./, ''))
    await expect(page.getByTestId('editor-footer')).toBeVisible() // the editor is there
    await expect(tabs(page).filter({ hasText: /SEO analysis/ })).toHaveCount(0)
    await expect(tabs(page).filter({ hasText: 'Share image' })).toHaveCount(0)
    await expect(page.getByTestId('seo-view')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'SEO', exact: true })).toHaveCount(0) // no SEO button in the header (TES-517: the analysis is the SEO analysis tab only)
    await noOverflow(page)
  }
  // A public page with a URL keeps both.
  const [pageId] = await groq(api, '*[_type == "page" && slug.current == "about"][0...1]._id')
  await openDoc(page, 'page', pageId)
  await expect(tabs(page).filter({ hasText: /SEO analysis/ })).toHaveCount(1)
  await expect(tabs(page).filter({ hasText: 'Share image' })).toHaveCount(1)
})

test('applies to: private types locked off; switching a public type off removes its tabs and its sitemap URLs', async ({ page, api }) => {
  const [topic] = await groq(api, '*[_type == "topic" && defined(slug.current)][0...1]{_id, "slug": slug.current}')
  expect(topic).toBeTruthy()
  const sitemap = async () => (await (await api.get(`/p/${PID}/v1/routes/production/sitemap?site=main`)).json()).map((e: { url: string }) => e.url) as string[]
  expect((await sitemap()).some((u) => u.includes(`/topics/${topic.slug}`))).toBe(true)
  try {
    // Settings › Plugin settings › SEO › Content types: the Applies to list, by title with the type name; private types disabled with the lock.
    await page.goto(studio('/settings/plugin-settings/seo'))
    const list = page.getByTestId('seo-applies-to')
    await expect(list).toBeVisible()
    // Grouped like Content: the form types are in no Content folder (TES-826), so they sit in "Other types".
    const job = list.getByTestId('seo-applies-jobApplication')
    if (!(await job.isVisible())) await list.getByRole('button', { name: /Other types/ }).click()
    await expect(job).toContainText('Job applications')
    await expect(job).toContainText('jobApplication')
    await expect(job).toContainText('Private types never get SEO')
    await expect(job.getByTestId('private-badge')).toBeVisible()
    await expect(job.getByRole('switch')).toBeDisabled()
    await expect(job.getByRole('switch')).not.toBeChecked()
    await expect(list.getByTestId('seo-applies-handbook').getByRole('switch')).toBeDisabled()
    await expect(list.getByTestId('seo-applies-siteSettings').getByRole('switch')).not.toBeChecked() // the singleton: no URL
    await expect(list.getByTestId('seo-applies-post').getByRole('switch')).toBeChecked()
    await noOverflow(page)

    // TES-517 (C1): the settings live only here (the SEO page has no Content types tab). Switch topics off and save.
    const row = list.getByTestId('seo-applies-topic')
    await row.getByRole('switch', { name: /SEO for/ }).click()
    await expect(row).toHaveAttribute('data-on', 'false')
    await page.getByTestId('settings-save').click()
    await expect(page.getByText('SEO: Content types saved')).toBeVisible()
    await expect.poll(async () => (await sitemap()).some((u) => u.includes('/topics/')), { timeout: 10_000 }).toBe(false)
    // The sitemap settings (Sitemap and robots.txt page) list only the types SEO applies to, by title with the name as secondary text.
    await page.goto(studio('/settings/plugin-settings/seo/crawling'))
    // The first list is the project's; the demo's journal has its own values under Per website.
    await expect(page.getByTestId('seo-sitemap-field').first().getByTestId('seo-sitemap-post')).toContainText('Blog post')
    await expect(page.getByTestId('seo-sitemap-topic')).toHaveCount(0)
    await noOverflow(page)
    // The SEO page's Sitemap tab: the demo has two sites, so it shows the sitemap settings per site
    // with the same list, and the report.
    await page.goto(studio('/plugins/seo/seo'))
    await page.getByRole('tab', { name: 'Sitemap' }).click()
    await expect(page.getByTestId('seo-sitemap-settings').getByTestId('seo-sitemap-post')).toBeVisible()
    await expect(page.getByTestId('seo-sitemap-settings').getByTestId('seo-sitemap-topic')).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Content types' })).toHaveCount(0)

    // Share images: the same list under Types and templates; private types disabled with the lock. Switch topics off.
    await page.goto(studio('/plugins/seo/share-images'))
    const ogTopic = page.getByTestId('og-type-topic')
    if (!(await page.getByTestId('og-type-jobApplication').isVisible())) await page.getByTestId('og-types').getByRole('button', { name: /Other types/ }).click() // TES-826: forms are not in Content
    await expect(page.getByTestId('og-type-jobApplication').getByTestId('private-badge')).toBeVisible()
    await expect(page.getByTestId('og-type-jobApplication').getByRole('switch')).toBeDisabled()
    await ogTopic.getByRole('switch').click()
    await page.getByTestId('og-save-bar').getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Share image settings saved')).toBeVisible()

    // The topic's editor has neither tab now.
    await openDoc(page, 'topic', topic._id)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await expect(tabs(page).filter({ hasText: /SEO analysis/ })).toHaveCount(0)
    await expect(tabs(page).filter({ hasText: 'Share image' })).toHaveCount(0)
  } finally {
    expect((await resetAppliesTo(api, 'appliesTo', 'topic')).ok()).toBe(true)
    expect((await resetAppliesTo(api, 'cardTypes', 'topic')).ok()).toBe(true)
  }
  await openDoc(page, 'topic', topic._id)
  await expect(tabs(page).filter({ hasText: /SEO analysis/ })).toHaveCount(1)
  expect((await sitemap()).some((u) => u.includes('/topics/'))).toBe(true)
})
