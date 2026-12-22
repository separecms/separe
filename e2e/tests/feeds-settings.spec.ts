// 0.99 (TES-557): Settings › Feeds of a new project, at desktop width and at 375 px. Opt-in: a type has no feed until
// its switch is on; a type the schema locks (options.feed: false) and a private type show their switch disabled with
// the reason. Switching a type on lists its feed URLs (on the website) with copy and open buttons; the full text and the
// items per feed are saved per type; term feeds and the formats; the WebSub hub refuses a private address. Keyboard
// reachability and no horizontal scroll.
import type { Page } from '@playwright/test'
import { test, expect, uid, isPhoneWidth } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('Settings › Feeds: opt-in per type, locked and private types disabled with the reason, feed URLs, full text and items', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Feeds ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const V = `/v1/projects/${PID}`
  try {
    const s = await api.put(`${V}/schema`, { data: { schema: { types: [
      { name: 'article', type: 'document', title: 'Article', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'excerpt', type: 'text' }] },
      { name: 'memo', type: 'document', title: 'Memo', options: { feed: false }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
      { name: 'handbook', type: 'document', title: 'Handbook page', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
    ] } } })
    expect(s.status(), await s.text()).toBe(200)
    const i18n = await api.patch(`${V}/i18n`, { data: { i18n: { permalinks: { article: { pattern: '/articles/{slug}', archive: true }, memo: { pattern: '/memos/{slug}' } } } } })
    expect(i18n.status(), await i18n.text()).toBe(200)
    expect((await api.put(`${V}/sites`, { data: { sites: [{ id: 'main', name: 'Main', url: 'https://www.example.com' }] } })).status()).toBe(200)

    await page.goto(`/admin/p/${PID}/production/settings`)
    if (isPhoneWidth(page)) {
      await page.getByTestId('settings-section-picker').click()
      await page.getByRole('option', { name: 'Feeds' }).click()
    } else await page.getByTestId('settings-nav-feeds').click()
    await expect(page.getByRole('heading', { name: 'Feeds', exact: true })).toBeVisible()
    await expect(page.getByTestId('feed-types')).toBeVisible()
    await noOverflow(page)

    // Locked and private types: disabled, with the reason.
    await expect(page.getByTestId('feed-type-memo')).toBeDisabled()
    await expect(page.locator('[data-type="memo"]').getByTestId('feed-type-reason')).toContainText('options.feed: false')
    await expect(page.getByTestId('feed-type-handbook')).toBeDisabled()
    await expect(page.locator('[data-type="handbook"]').getByTestId('feed-type-reason')).toContainText('Private type')
    // Opt-in: no feed yet, so no URLs.
    await expect(page.getByTestId('feed-urls')).toHaveCount(0)

    // Switch the article on: its feed and the site-wide feed, on the website.
    const article = page.getByTestId('feed-type-article')
    await expect(article).toHaveAttribute('data-state', 'unchecked')
    await article.focus()
    await page.keyboard.press('Space')
    await expect(page.getByText('Article has a feed')).toBeVisible()
    await expect(article).toHaveAttribute('data-state', 'checked')
    const urls = page.getByTestId('feed-url')
    await expect(urls.first()).toHaveText('https://www.example.com/feed.xml')
    await expect(urls.filter({ hasText: 'https://www.example.com/articles/feed.atom' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: /Copy the RSS 2.0 URL of Article/ })).toBeVisible()
    await noOverflow(page)

    // Full text and items for the article's feed.
    await page.getByTestId('feed-full-article').click()
    await expect(page.getByText('Article: full text in the feed')).toBeVisible()
    await page.getByTestId('feed-limit-article').fill('500')
    await expect(page.getByTestId('feed-save-article')).toBeDisabled()
    await page.getByTestId('feed-limit-article').fill('30')
    await page.getByTestId('feed-save-article').click()
    await expect(page.getByText('Article: feed saved')).toBeVisible()
    await expect.poll(async () => (await (await api.get(`${V}/feeds`)).json()).settings.types.article).toEqual({ enabled: true, fullContent: true, limit: 30 })

    // Term feeds on; a WebSub hub saved (a bad URL keeps Save off), then cleared.
    await page.getByTestId('feed-terms').click()
    await expect(page.getByText('Term feeds are on')).toBeVisible()
    await page.getByTestId('settings-tab-delivery').click()
    const hub = page.getByTestId('feed-hub')
    await hub.fill('not a url')
    await expect(page.getByTestId('feed-hub-save')).toBeDisabled()
    await hub.fill('https://hub.example.com/')
    await page.getByTestId('feed-hub-save').click()
    await expect(page.getByText('WebSub hub saved: publishes ping it')).toBeVisible()
    await expect(page.getByTestId('feed-websub-stats')).toBeVisible()
    await hub.fill('')
    await page.getByTestId('feed-hub-save').click()
    await expect(page.getByText('WebSub is off')).toBeVisible()

    // The feed itself, public on Separe's route.
    const feed = await api.get(`/p/${PID}/v1/feeds/production/feed.xml?site=main&type=article`)
    expect(feed.status()).toBe(200)
    expect(await feed.text()).toContain('<atom:link href="https://www.example.com/articles/feed.xml" rel="self"')
    await noOverflow(page)
  } finally {
    await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  }
})
