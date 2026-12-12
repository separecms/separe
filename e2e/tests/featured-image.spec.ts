// 0.43 (TES-413): the featured image of a document type. The demo's `page` type has the built-in field
// (featuredImage: true). The editor shows it at the top of the form; setting it makes it the document's thumbnail in the
// ⌘K palette and the SEO share image (the analysis names the source); removing it brings the empty state back.
// Desktop and 375 px.
import { fileURLToPath } from 'node:url'
import { test, expect, uid, groq, createDoc, openDoc, studio } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const PHOTO = fileURLToPath(new URL('../fixtures/e2e-photo.jpg', import.meta.url))
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

test('featured image: set it at the top of the editor, see it in the palette and the SEO analysis, remove it', async ({ page, api }) => {
  const title = uid('Featured ')
  const slug = title.toLowerCase().replace(/\s+/g, '-')
  const id = await createDoc(api, 'page', { title: { en: title }, slug: { current: slug }, _sites: ['main'] })
  await openDoc(page, 'page', id)

  // Empty: a drop zone above the other fields.
  const section = page.getByTestId('featured-image-section')
  await expect(section).toBeVisible()
  const empty = section.getByTestId('featured-image-empty')
  await expect(empty).toContainText('Add a featured image')
  const sectionBox = (await section.boundingBox())!
  const titleBox = (await page.locator('[data-path="title"]').first().boundingBox())!
  expect(sectionBox.y).toBeLessThan(titleBox.y)
  await noOverflow(page)

  // Upload: the wide preview replaces the drop zone and the draft holds the image.
  const chooser = page.waitForEvent('filechooser')
  await section.getByRole('button', { name: 'Upload', exact: true }).click()
  await (await chooser).setFiles(PHOTO)
  const card = section.getByTestId('featured-image')
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card).toContainText('800 × 500')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].featuredImage.asset._ref`, 'raw')).toMatch(/^image-[a-f0-9]+-800x500-jpg$/)
  await expect(card.getByRole('button', { name: 'Hotspot & crop' })).toBeVisible()
  await expect(section.locator('[data-path="featuredImage.alt"]')).toBeVisible() // the alt text sits under the image
  await noOverflow(page)

  // The SEO analysis names the share image's source: the demo's pages get a generated share card, which comes before the
  // featured image on the website (TES-742; a type with `og.prefer: "image"` would use the featured image).
  await page.getByRole('tab', { name: 'SEO analysis' }).click()
  const view = page.getByTestId('seo-view')
  await expect(view).toBeVisible()
  await view.getByRole('button', { name: /^Show \d+ passed checks?$/ }).first().click()
  await expect(view.getByText(/^The generated share card is the share image/)).toBeVisible()
  await noOverflow(page)

  // The ⌘K palette shows it as the page's thumbnail.
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  await page.keyboard.type(title)
  const row = palette.locator('[data-palette-row="doc"]').filter({ hasText: title })
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row.getByTestId('palette-media')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()

  // Remove: the drop zone comes back and the draft has no image.
  await page.goto(studio(`/content/page/${encodeURIComponent(id)}`))
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'More image actions' }).click()
  await page.getByRole('menuitem', { name: 'Remove image' }).click()
  await expect(section.getByTestId('featured-image-empty')).toBeVisible()
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].featuredImage.asset`, 'raw')).toBeNull()
})

test('featured image: a post\'s mainImage is its featured image, shown above the fields of its own tab', async ({ page }) => {
  await openDoc(page, 'post', 'hello-world')
  const section = page.getByTestId('featured-image-section')
  await expect(section.getByTestId('featured-image')).toBeVisible()
  await expect(section).toContainText('Main Image')
  // Not repeated among the fields; it belongs to the Content tab (0.44, TES-422), not to SEO.
  await expect(page.locator('[data-path="mainImage"]')).toHaveCount(1)
  await page.getByRole('tab', { name: 'SEO', exact: true }).first().click()
  await expect(section).toHaveCount(0)
  await page.getByRole('tab', { name: 'Content', exact: true }).click()
  await expect(section.getByTestId('featured-image')).toBeVisible()
  await noOverflow(page)
})
