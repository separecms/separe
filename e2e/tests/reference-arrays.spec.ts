// 0.44 (TES-423, TES-424): arrays of references and the primary item. The demo's `post.categories` has
// options.primary. "Add" opens the picker as a pending row (cancelling removes it, nothing is stored and nothing fails
// validation), documents already in the list are shown as added and cannot be picked twice, the star moves the
// primary category, and removing the primary row moves it to the first remaining one. Desktop and 375 px.
import { test, expect, uid, groq, createDoc, openDoc, allFields } from '../support/fixtures.ts'
import type { Locator, Page } from '@playwright/test'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
const row = (field: Locator, i: number) => field.locator(`[data-path="categories[${i}]"]`)

test('reference arrays: pick, no duplicate offered, cancel the new row, mark primary, remove the primary', async ({ page, api }) => {
  const title = uid('Categories ')
  const id = await createDoc(api, 'post', { title, slug: { current: title.toLowerCase().replace(/\s+/g, '-') }, author: { _type: 'reference', _ref: 'ada-lovelace' },
    categories: [{ _type: 'reference', _ref: 'news', _key: 'n1' }], _sites: ['main'] })
  await openDoc(page, 'post', id)
  await allFields(page) // the plain form (the post is an article: its other fields are in a sidebar)
  const field = page.locator('[data-path="categories"]').first()
  await field.scrollIntoViewIfNeeded()
  await expect(row(field, 0)).toContainText('News')
  // The only category is the primary one (filled in on write).
  await expect(row(field, 0).getByRole('button', { name: 'Primary category' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].primaryCategory._ref`, 'raw')).toBe('news')

  // Add opens the picker at once; News is already in the list, so it is marked and cannot be picked.
  await field.getByRole('button', { name: /^Add / }).click()
  await expect(field.locator('[data-pending-row]')).toBeVisible()
  const news = page.getByRole('option', { name: /News/ })
  await expect(news).toContainText('Added')
  await expect(news).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByRole('option', { name: /Guides/ })).toBeVisible()
  await noOverflow(page)

  // Cancelling removes the pending row: nothing stored, no raw validation message, the counter is unchanged.
  await page.keyboard.press('Escape')
  await expect(field.locator('[data-pending-row]')).toHaveCount(0)
  await expect(field).toContainText('1 / 3')
  await expect(page.getByText('Expected {"_type":"reference"')).toHaveCount(0)
  expect(await groq(api, `count(*[_id == "drafts.${id}"][0].categories)`, 'raw')).toBe(1)

  // Pick Guides: a second row; News stays primary.
  await field.getByRole('button', { name: /^Add / }).click()
  await page.getByRole('option', { name: /Guides/ }).click()
  await expect(row(field, 1)).toContainText('Guides')
  await expect(field).toContainText('2 / 3')
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0]{ "c": categories[]._ref, "p": primaryCategory._ref }`, 'raw')).toEqual({ c: ['news', 'guides'], p: 'news' })

  // The star makes Guides the primary category.
  await row(field, 1).getByRole('button', { name: 'Make primary category' }).click()
  await expect(row(field, 1).getByRole('button', { name: 'Primary category' })).toHaveAttribute('aria-pressed', 'true')
  await expect(row(field, 0).getByRole('button', { name: 'Make primary category' })).toHaveAttribute('aria-pressed', 'false')
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].primaryCategory._ref`, 'raw')).toBe('guides')
  await noOverflow(page)

  // Removing the primary row moves the primary to the first remaining row.
  await row(field, 1).getByRole('button', { name: /^Actions for/ }).click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await expect(row(field, 1)).toHaveCount(0)
  await expect(row(field, 0).getByRole('button', { name: 'Primary category' })).toHaveAttribute('aria-pressed', 'true')
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0]{ "c": categories[]._ref, "p": primaryCategory._ref }`, 'raw')).toEqual({ c: ['news'], p: 'news' })
  await expect(page.getByText('Pick a document or remove this row')).toHaveCount(0)
})
