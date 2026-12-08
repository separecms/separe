// 0.44 (TES-421, TES-422): SEO per language on the demo page type (field-level i18n), in its SEO tab. The seo field has
// a language badge instead of "shared"; the meta title is written per language; the SEO analysis follows the editing
// language. The e2e project has three languages, so the editor shows a language Select. Desktop and 375 px.
import { test, expect, uid, createDoc, openDoc, groq } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

async function pickLocale(page: Page, name: RegExp) {
  await page.getByRole('combobox', { name: 'Editing locale' }).click()
  await page.getByRole('option', { name }).click()
}

test('SEO per language: the page\'s SEO tab, a meta title per language, the analysis in the editing language', async ({ page, api }) => {
  const title = uid('Beans ')
  const id = await createDoc(api, 'page', { title: { en: title, de: `${title} DE` }, slug: { current: title.toLowerCase().replace(/\s+/g, '-') }, _sites: ['main'] })
  await openDoc(page, 'page', id)

  // The page has Content and SEO tabs; the featured image belongs to Content.
  await expect(page.getByRole('tab', { name: 'Content', exact: true })).toBeVisible()
  // TES-428: the sections array holds per-language texts in its items, so it has the language badge, not "shared".
  const sections = page.locator('[data-path="sections"]').first()
  await expect(sections.getByTestId('per-locale-badge')).toBeVisible()
  await expect(sections.getByText('shared', { exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: 'SEO', exact: true }).click()
  await expect(page.getByTestId('featured-image-section')).toHaveCount(0)
  const field = page.locator('[data-path="seo"]').first()
  await expect(field.getByTestId('per-locale-badge')).toBeVisible()
  await expect(field.getByText('shared', { exact: true })).toHaveCount(0)

  // English, then German: each language keeps its own meta title.
  await pickLocale(page, /English/)
  const metaTitle = page.getByRole('textbox', { name: 'Meta title' })
  await metaTitle.fill('Coffee beans for home brewing')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await pickLocale(page, /German/)
  await expect(metaTitle).toHaveValue('')
  await metaTitle.fill('Kaffeebohnen für die Zubereitung zu Hause')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].seo.metaTitle`, 'raw'))
    .toEqual({ en: 'Coffee beans for home brewing', de: 'Kaffeebohnen für die Zubereitung zu Hause' })
  await noOverflow(page)

  // The SEO analysis shows the language being edited.
  await page.getByRole('tab', { name: /^SEO analysis/ }).click()
  const view = page.getByTestId('seo-view')
  await expect(view.getByRole('figure', { name: 'Desktop search result preview' })).toContainText('Kaffeebohnen für die Zubereitung zu Hause')
  await pickLocale(page, /English/)
  await expect(view.getByRole('figure', { name: 'Desktop search result preview' })).toContainText('Coffee beans for home brewing')
  await noOverflow(page)
})
