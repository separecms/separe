// Settings › Structure inspector (0.33): the preview drills in like the desk, the inspector shows the selected item's
// filter and JSON, the JSON tab is tall and highlights the selection, Checks shows coverage, and "Open in Content" lands
// in the desk. Runs on desktop and in the 375 px "mobile" project.
import { test, expect, studio } from '../support/fixtures.ts'

test('structure: drill in and back, inspect, JSON highlight, checks, open in Content', async ({ page }) => {
  await page.goto(studio('/settings/structure'))
  await expect(page.getByTestId('structure-source')).toContainText('Deployed from code')
  const preview = page.getByTestId('structure-preview')
  const inspector = page.getByTestId('structure-inspector')
  await expect(inspector).toContainText('Structure root')

  // Drill into a folder and a document type list; the breadcrumb and the inspector follow.
  await preview.getByRole('button', { name: 'Content collections' }).click()
  await expect(page.getByTestId('structure-preview-title')).toHaveText('Content collections')
  await expect(inspector.getByTestId('inspector-kind')).toHaveText('Folder (nested list)')
  await preview.getByRole('button', { name: 'Blog posts' }).click()
  await expect(page.getByTestId('structure-preview-title')).toHaveText('Blog posts')
  await expect(page.getByTestId('structure-breadcrumb')).toContainText('Content collections')
  // The list shows the first 20 posts; other specs create posts in the full run, so check for a document row, not a title.
  await expect(preview.getByRole('link').first()).toBeVisible()
  await expect(inspector.getByTestId('inspector-filter')).toContainText('*[_type in $_types]')
  await expect(inspector.getByTestId('inspector-json')).toContainText('"publishedAt"')
  await expect(inspector.getByTestId('inspector-builder')).toContainText("S.documentTypeListItem('post')")
  await expect(inspector.getByTestId('inspector-count')).toContainText(/\d+ matching now/)

  // Keyboard: Escape goes back one level and focuses the row we came from; ↓ and Enter open the next one.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('structure-preview-title')).toHaveText('Content collections')
  await expect(preview.getByRole('button', { name: 'Blog posts' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('structure-preview-title')).toHaveText('Authors')
  await page.keyboard.press('Backspace')
  await preview.getByRole('button', { name: 'Blog posts' }).click()

  // The JSON tab is tall and scrolls the selected item into view, highlighted.
  await inspector.getByTestId('inspector-json-path').click()
  const body = page.getByTestId('structure-json-body')
  await expect(body).toBeVisible()
  const box = await body.boundingBox()
  expect(box!.height).toBeGreaterThan(Math.min(400, page.viewportSize()!.height * 0.45))
  // Blog posts is the first child of Content collections, whose index depends on the Menus item (TES-727: left out
  // where the Menus plugin is off).
  const selected = page.locator('[data-json-node^="items["][data-json-node$="].children[0]"][data-selected]')
  await expect(selected).toBeVisible()
  await expect(selected).toBeInViewport()
  // Search finds keys and values; "Preview" on an item goes back to it.
  await page.getByTestId('structure-json-search').fill('fieldShowcase')
  await expect(page.locator('mark', { hasText: 'fieldShowcase' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Show items[1] in the preview' }).click()
  await expect(page.getByTestId('structure-preview-title')).toHaveText('Pages')

  // Checks: validation and coverage (TES-826: the demo's form types are not in Content; coverage lists them under Form submissions, read in Submissions).
  await page.getByRole('tab', { name: /Checks/ }).click()
  await expect(page.getByTestId('structure-coverage')).toContainText('document types are reachable from Content')
  await expect(page.getByTestId('structure-coverage')).toContainText(/Form submissions \(\d+\)/)

  // No horizontal page scroll (matters at 375 px).
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)

  // Open in Content lands on exactly that place in the desk.
  await page.getByRole('tab', { name: /Preview/ }).click()
  await page.getByTestId('structure-preview').getByRole('button', { name: 'Content', exact: true }).click() // breadcrumb root
  await preview.getByRole('button', { name: 'Content collections' }).click()
  await preview.getByRole('button', { name: 'Authors' }).click()
  await inspector.getByTestId('inspector-open').click()
  await expect(page).toHaveURL(/\/content\/collections\/author$/)
})
