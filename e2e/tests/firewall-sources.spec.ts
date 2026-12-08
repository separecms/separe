// WS-R: Server admin › Firewall › Curated lists: public list sources (switches with licence and link), Check for updates with the
// dry-run diff dialog, Apply, and the List updates history, at desktop width and at 375 px. The check and apply calls are
// intercepted (the server would download from GitHub); switching a source is real and shows up in the history.
import type { Page } from '@playwright/test'
import { test, expect } from '../support/fixtures.ts'

test.describe.configure({ mode: 'serial' }) // the tests share the instance's source selection

const CHECK = {
  id: '0123456789abcdef', checkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString(), upToDate: false,
  selected: ['ai-robots-txt'], normalizerVersion: 2,
  sources: [{ id: 'ai-robots-txt', title: 'ai.robots.txt', status: 'ok', version: { url: 'https://raw.githubusercontent.com/ai-robots-txt/ai.robots.txt/main/robots.json', etag: '"990bae6f4c39b05e"', sha256: '990bae6f4c39b05e31239ee77c7d1c3f270639c8e595308f047a34a785914937', bytes: 90660, fetchedAt: new Date().toISOString() }, total: 204, entries: 197, merged: 3, skipped: { policy_token: 1, protected_agent: 3, duplicate: 66 } }],
  counts: { 'ai-training': { added: 1, removed: 0 }, 'ai-search': { added: 1, removed: 0 }, 'ai-assistants': { added: 1, removed: 0 } },
  diff: {
    'ai-training': { added: [{ pattern: 'TavilyBot', source: 'ai-robots-txt', category: 'ai-data-provider' }], removed: [] },
    'ai-search': { added: [{ pattern: '/(?:^|[\\s;(])Anomura(?:[/;)\\s]|$)/', token: 'Anomura', source: 'ai-robots-txt', category: 'ai-search' }], removed: [] },
    'ai-assistants': { added: [{ pattern: 'Kimi-User', source: 'ai-robots-txt', category: 'ai-assistant' }], removed: [] },
  },
  skipped: [{ source: 'ai-robots-txt', name: 'Applebot', reason: 'protected_agent', detail: 'Mozilla/5.0 (Macintosh; …) (Applebot/0.1)' }, { source: 'ai-robots-txt', name: '__usage_ai-training', reason: 'policy_token' }],
  skippedTotal: 70, skipReasons: { policy_token: 'a robots.txt policy token, not a user agent', protected_agent: 'matches an ordinary browser, search engine, link preview, feed reader or monitor', duplicate: 'already covered by another entry' },
}

async function intercept(page: Page, applied: { n: number }) {
  await page.route('**/v1/instance/firewall/lists/check', (r) => r.fulfill({ json: CHECK }))
  await page.route('**/v1/instance/firewall/lists/apply', async (r) => {
    expect(r.request().postDataJSON()).toEqual({ checkId: CHECK.id })
    applied.n++
    const lists = await (await page.request.get('/v1/instance/firewall/lists')).json()
    await r.fulfill({ json: { changed: true, checkId: CHECK.id, lists: lists.lists, counts: CHECK.counts } })
  })
}
const noOverflow = (page: Page, width: number) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

test.afterEach(async ({ api }) => { await api.put('/v1/instance/firewall/lists/sources', { data: { sources: [] } }) })

test('curated lists: choose a source, check for updates, review the diff, apply, see the history', async ({ page }) => {
  const applied = { n: 0 }
  await intercept(page, applied)
  await page.goto('/admin/instance/firewall')
  const card = page.getByTestId('fw-lists-card')
  await expect(card.getByRole('heading', { name: /Curated lists/ })).toBeVisible()
  const ai = card.getByRole('switch', { name: 'ai.robots.txt' })
  await expect(ai).toHaveAttribute('aria-checked', 'false') // none by default
  await expect(card.getByRole('switch', { name: 'crawler-user-agents' })).toHaveAttribute('aria-checked', 'false')
  await expect(card.getByRole('link', { name: 'github.com/ai-robots-txt/ai.robots.txt' })).toHaveAttribute('href', 'https://github.com/ai-robots-txt/ai.robots.txt')
  await expect(card.getByText('MIT').first()).toBeVisible()

  await ai.click()
  await expect(ai).toHaveAttribute('aria-checked', 'true')
  await card.getByRole('button', { name: 'Check for updates' }).click()
  const dialog = page.getByTestId('fw-lists-diff')
  await expect(dialog.getByRole('heading', { name: 'Changes to the curated lists' })).toBeVisible()
  await expect(dialog.getByText('204 in the source, 3 new, 70 skipped')).toBeVisible()
  await expect(dialog.getByRole('region', { name: 'ai-training: 1 added, 0 removed' })).toBeVisible()
  await expect(dialog.getByRole('region', { name: 'ai-search: 1 added, 0 removed' })).toBeVisible()
  await expect(dialog.getByText('TavilyBot')).toBeVisible()
  await expect(dialog.getByText('Anomura')).toBeVisible() // a product-token entry shows its token
  await dialog.getByText('70 entries skipped').click()
  await expect(dialog.getByText('Applebot', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Apply 3 changes' }).click()
  await expect(dialog).toBeHidden()
  expect(applied.n).toBe(1)
  await expect(page.getByText('Curated lists updated')).toBeVisible()

  await card.getByText('List updates').click()
  const history = page.getByTestId('fw-lists-history')
  await expect(history.getByText('Sources').first()).toBeVisible()
  await expect(history.getByText('ai.robots.txt').first()).toBeVisible()
})

test('curated lists card and diff dialog fit 375 px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await intercept(page, { n: 0 })
  await page.goto('/admin/instance/firewall')
  const card = page.getByTestId('fw-lists-card')
  await card.scrollIntoViewIfNeeded()
  await expect(card.getByRole('switch', { name: 'crawler-user-agents' })).toBeVisible()
  await noOverflow(page, 375)
  await card.getByRole('button', { name: 'Check for updates' }).click()
  const dialog = page.getByTestId('fw-lists-diff')
  await expect(dialog.getByText('TavilyBot')).toBeVisible()
  await noOverflow(page, 375)
  const box = await dialog.boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(375)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})
