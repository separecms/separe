// The changelog has two levels: CHANGELOG.md (a few lines per release) and docs/releases/<version>.md (the details).
// Help's What's new card lists the latest release's highlights and links to its detailed notes, and links from the
// changelog into docs/releases stay inside the Help.
import { test, expect } from '../support/fixtures.ts'

test('help: What\'s new links to the detailed release notes, and the changelog links stay in Help', async ({ page }) => {
  await page.goto('/admin/help')
  const card = page.locator('section', { has: page.getByRole('heading', { name: /What.s new in v\d+\.\d+\.\d+/ }) })
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(card.locator('li').first()).toBeVisible()
  const notes = card.getByTestId('whats-new-notes')
  const label = (await notes.textContent())!
  const version = /v(\d+\.\d+\.\d+)/.exec(label)![1]
  await notes.click()
  await expect(page).toHaveURL(new RegExp(`/admin/help/releases/${version.replace(/\./g, '\\.')}$`))
  await expect(page.getByRole('heading', { level: 1, name: `Separe ${version}` })).toBeVisible()
  await expect(page.getByText('Releases', { exact: true }).first()).toBeVisible() // the breadcrumb

  // From the short changelog to a version's detailed notes, inside the Studio.
  await page.goto('/admin/help/project/changelog')
  await expect(page.getByRole('heading', { level: 1, name: 'Changelog' })).toBeVisible({ timeout: 20_000 })
  await page.getByRole('link', { name: `Detailed notes for ${version}` }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/help/releases/${version.replace(/\./g, '\\.')}$`))
  await expect(page.getByRole('heading', { level: 1, name: `Separe ${version}` })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
})
