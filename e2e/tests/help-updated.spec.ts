// Help shows each page's "Last updated" date (docs front matter, kept by scripts/docs-updated.mjs) above the page, and
// the front matter itself is not rendered.
import { test, expect } from '../support/fixtures.ts'

test('help: a docs page shows its last-updated date, not its front matter', async ({ page }) => {
  await page.goto('/admin/help/guides/forms')
  await expect(page.getByRole('heading', { level: 1, name: 'Forms and private data' })).toBeVisible({ timeout: 20_000 })
  const updated = page.getByTestId('doc-updated')
  await expect(updated).toHaveText(/^Last updated [A-Z][a-z]{2} \d{1,2}, \d{4}$/) // TES-821: the Studio's date format (en-US here)
  await expect(updated).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}$/)
  await expect(page.locator('article').getByText(/updated: \d{4}-/)).toHaveCount(0)
  await expect(updated).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
})
