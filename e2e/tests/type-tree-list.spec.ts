// The type lists of the SEO and Share images plugins are grouped by the Content structure
// (TypeTreeList from @separecms/studio): the demo's folders and order, titled dividers as sub-headings, a summary per
// group, private-only groups collapsed and marked private (the crossed-out eye), collapse state remembered per screen. Desktop and 375 px; the
// test that saves runs on desktop only and restores the list in a finally block (other specs share the server).
import { test, expect, resetAppliesTo, studio } from '../support/fixtures.ts'

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
/** Group titles and row types in the order the list shows them. */
const outline = (list: import('@playwright/test').Locator) => list.evaluate((el) =>
  [...el.querySelectorAll('[data-testid="type-tree-group"] > button, [data-testid="type-tree-section"] > p, li[data-type]')].map((n) =>
    n.matches('li[data-type]') ? (n as HTMLElement).dataset.type! : n.tagName === 'P' ? `§${n.textContent}` : `[${n.querySelector('span')?.textContent}]`))

// TES-517 (C1): the SEO type lists are settings, so they live in Settings › Plugin settings › SEO (Content types; Sitemap
// and robots.txt); the SEO page shows the reports.
test('SEO › Content types: grouped like Content, with summaries; private groups start collapsed and marked private', async ({ page }) => {
  await page.goto(studio('/settings/plugin-settings/seo'))
  const list = page.getByTestId('seo-applies-to')
  await expect(list.locator('li[data-type="post"]')).toBeVisible()
  expect(await outline(list)).toEqual([
    'siteSettings', 'page', '[Content collections]', 'post', 'author', 'category', '§Taxonomies', 'topic', 'country', 'fieldShowcase',
    'handbook', 'task', 'guide', 'policy', 'pressRelease', '[Form submissions]', '[Other types]',
  ])
  // Structure titles and icons, the type title and name as secondary text.
  await expect(list.getByTestId('seo-applies-post')).toContainText('Blog posts')
  await expect(list.getByTestId('seo-applies-post')).toContainText('Blog post · post')
  const collections = list.locator('[data-group="g:collections"]')
  await expect(collections.getByTestId('type-tree-summary').first()).toHaveText('4 of 6 get SEO') // TES-483 authors, TES-810 policies: pages with a URL and an SEO field
  await expect(collections.getByRole('button', { name: /Content collections/ })).toHaveAttribute('aria-expanded', 'true')
  // Form submissions: all private, so collapsed and marked private; expanding shows the private rows.
  const forms = list.locator('[data-group="g:forms"]')
  await expect(forms).toHaveAttribute('data-collapsed', 'true')
  await expect(forms.getByTestId('private-badge')).toBeVisible()
  await expect(forms.getByTestId('type-tree-summary')).toHaveText('0 of 7 get SEO')
  await expect(list.getByTestId('seo-applies-jobApplication')).toHaveCount(0)
  const formsButton = forms.getByRole('button', { name: /Form submissions/ })
  await formsButton.focus()
  await page.keyboard.press('Enter') // a real button: the keyboard opens it
  await expect(formsButton).toHaveAttribute('aria-expanded', 'true')
  await expect(list.getByTestId('seo-applies-jobApplication').getByRole('switch')).toBeDisabled()
  await expect(list.getByTestId('seo-applies-jobApplication').getByTestId('private-badge')).toBeVisible()
  // Types the structure does not reach (the handbook's synced blocks, TES-482) come last, private so collapsed too.
  const other = list.locator('[data-group="other"]')
  await expect(other).toHaveAttribute('data-collapsed', 'true')
  await expect(other.getByTestId('type-tree-summary')).toHaveText('0 of 1 get SEO')
  await noOverflow(page)
  // Collapse state is remembered for this screen.
  await collections.getByRole('button', { name: /Content collections/ }).click()
  await expect(collections).toHaveAttribute('data-collapsed', 'true')
  await page.reload()
  await expect(page.getByTestId('seo-applies-to').locator('[data-group="g:collections"]')).toHaveAttribute('data-collapsed', 'true')
  await expect(page.getByTestId('seo-applies-to').locator('[data-group="g:forms"]')).toHaveAttribute('data-collapsed', 'false')
  await expect(page.getByTestId('seo-applies-post')).toHaveCount(0)
})

test('SEO › Content types: switching a type inside a group still saves, and the summary follows', async ({ page, api }, info) => {
  test.skip(info.project.name === 'mobile', 'the desktop run saves; the 375 px run checks the layout')
  try {
    await page.goto(studio('/settings/plugin-settings/seo'))
    const card = page.getByTestId('seo-applies-to')
    const row = card.getByTestId('seo-applies-author')
    // Authors get SEO in the demo (their pages have a URL and an SEO field, TES-483): switch it off and back.
    await expect(row).toHaveAttribute('data-on', 'true')
    await row.getByRole('switch', { name: /SEO for/ }).click()
    await expect(row).toHaveAttribute('data-on', 'false')
    await expect(card.locator('[data-group="g:collections"]').getByTestId('type-tree-summary').first()).toHaveText('3 of 6 get SEO')
    await page.getByTestId('settings-save').click()
    await expect(page.getByText('SEO: Content types saved')).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('seo-applies-author')).toHaveAttribute('data-on', 'false')
  } finally {
    expect((await resetAppliesTo(api, 'seo', 'author')).ok()).toBe(true)
  }
})

test('SEO › Sitemap and Share images: the same grouping', async ({ page }) => {
  await page.goto(studio('/settings/plugin-settings/seo/crawling'))
  // The project's list (the "Per website" list below has one more per site, with that site's own values).
  const sitemap = page.locator('[data-testid="seo-sitemap-field"][data-scope="project"]').getByTestId('seo-sitemap-types')
  await expect(sitemap.getByTestId('seo-sitemap-post')).toBeVisible()
  // Only the types SEO applies to with a URL: Pages at the top, posts, authors and topics in their folders, then the event and the policies.
  expect(await outline(sitemap)).toEqual(['page', '[Content collections]', 'post', 'author', '§Taxonomies', 'topic', 'fieldShowcase', 'policy'])
  await expect(sitemap.locator('[data-group="g:collections"]').getByTestId('type-tree-summary').first()).toHaveText('4 of 4 listed')
  await noOverflow(page)

  await page.goto(studio('/plugins/og/share-images'))
  const og = page.getByTestId('og-types')
  await expect(og.getByTestId('og-type-post')).toBeVisible()
  expect(await outline(og)).toEqual([
    'siteSettings', 'page', '[Content collections]', 'post', 'author', 'category', '§Taxonomies', 'topic', 'country', 'fieldShowcase',
    'handbook', 'task', 'guide', 'policy', 'pressRelease', '[Form submissions]', '[Other types]',
  ])
  await expect(og.locator('[data-group="g:collections"]').getByTestId('type-tree-summary').first()).toHaveText(/\d of 6 get cards/)
  const forms = og.locator('[data-group="g:forms"]')
  await expect(forms).toHaveAttribute('data-collapsed', 'true')
  await expect(forms.getByTestId('private-badge')).toBeVisible()
  await noOverflow(page)
})
