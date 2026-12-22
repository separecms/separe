// 0.100 (TES-657): Settings › Feeds with two websites. Each site's feeds get their own title, description and type
// switches in a dialog ("Customize"): the values are stored in settings.feeds.sites[], a locked type stays disabled
// with its reason, the site's feed carries its own title, and "As above" clears the override. Desktop and 375 px.
import type { Page } from '@playwright/test'
import { test, expect, uid, isPhoneWidth } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('Settings › Feeds: a site\'s own title, description and type switches', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Feed sites ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const V = `/v1/projects/${PID}`
  try {
    const s = await api.put(`${V}/schema`, { data: { schema: { types: [
      { name: 'article', type: 'document', title: 'Article', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
      { name: 'news', type: 'document', title: 'News', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
      { name: 'memo', type: 'document', title: 'Memo', options: { feed: false }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
    ] } } })
    expect(s.status(), await s.text()).toBe(200)
    const i18n = await api.patch(`${V}/i18n`, { data: { i18n: { permalinks: {
      article: { pattern: '/articles/{slug}', archive: true }, news: { pattern: '/news/{slug}', archive: true }, memo: { pattern: '/memos/{slug}' },
    } } } })
    expect(i18n.status(), await i18n.text()).toBe(200)
    expect((await api.put(`${V}/sites`, { data: { sites: [
      { id: 'main', name: 'Main', url: 'https://www.example.com' }, { id: 'shop', name: 'Shop', url: 'https://shop.example.com' },
    ] } })).status()).toBe(200)
    expect((await api.patch(`${V}/feeds`, { data: { types: { article: { enabled: true }, news: { enabled: true } } } })).status()).toBe(200)

    await page.goto(`/admin/p/${PID}/production/settings`)
    if (isPhoneWidth(page)) {
      await page.getByTestId('settings-section-picker').click()
      await page.getByRole('option', { name: 'Feeds' }).click()
    } else await page.getByTestId('settings-nav-feeds').click()
    await page.getByTestId('settings-tab-delivery').click()
    await expect(page.getByTestId('feed-sites')).toBeVisible()
    await noOverflow(page)

    await page.getByTestId('feed-site-edit-shop').click()
    const dialog = page.getByTestId('feed-site-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('feed-site-type-memo')).toBeDisabled()
    await expect(dialog).toContainText('options.feed: false')
    await dialog.getByTestId('feed-site-dialog-title').fill('Shop news')
    await dialog.getByLabel('Description').fill('What is new in the shop')
    await dialog.getByTestId('feed-site-type-article').click()
    await page.getByRole('option', { name: 'Off', exact: true }).click()
    await noOverflow(page)
    await dialog.getByTestId('feed-site-dialog-save').click()
    await expect(page.getByText('Shop: feeds saved')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('feed-site-edit-shop')).toContainText('Own')

    const stored = async () => ((await (await api.get(`${V}/feeds`)).json()).settings.sites ?? []).find((x: { site: string }) => x.site === 'shop')
    await expect.poll(stored).toEqual({ site: 'shop', title: 'Shop news', description: 'What is new in the shop', types: { article: { enabled: false } } })
    // The shop's site-wide feed has its own title; its article feed is gone, the main site's stays.
    const shopFeed = await api.get(`/p/${PID}/v1/feeds/production/feed.json?site=shop`)
    expect((await shopFeed.json()).title).toBe('Shop news')
    expect((await api.get(`/p/${PID}/v1/feeds/production/feed.json?site=shop&type=article`)).status()).toBe(404)
    expect((await api.get(`/p/${PID}/v1/feeds/production/feed.json?site=main&type=article`)).status()).toBe(200)

    // Reopen: the values are there; "As above" and empty fields clear the override.
    await page.getByTestId('feed-site-edit-shop').click()
    await expect(dialog.getByTestId('feed-site-dialog-title')).toHaveValue('Shop news')
    await dialog.getByTestId('feed-site-dialog-title').fill('')
    await dialog.getByLabel('Description').fill('')
    await dialog.getByTestId('feed-site-type-article').click()
    await page.getByRole('option', { name: /^As above/ }).click()
    await dialog.getByTestId('feed-site-dialog-save').click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(stored).toBeUndefined()
  } finally {
    await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  }
})
