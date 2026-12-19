// TES-569: the byline field (a post's Byline in the demo). Add two people from the picker, give one the photos role,
// reorder with the keyboard, make both authors; the draft stores the credits in order, and the posts list shows the
// lead author "and 1 other". Desktop and the 375 px mobile project, without horizontal scroll.
import type { Page } from '@playwright/test'
import { test, expect, uid, groq, createDoc, openDoc, studio, keyboardReorder, allFields } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('byline: add two people with roles, reorder with the keyboard, the list shows "and 1 other"', async ({ page, api }) => {
  const first = uid('Ida Byline ')
  const second = uid('Oto Byline ')
  const a = await createDoc(api, 'author', { name: first }, { publish: true })
  const b = await createDoc(api, 'author', { name: second }, { publish: true })
  const title = uid('Co-authored ')
  const id = await createDoc(api, 'post', { title, _lang: 'en', _sites: ['main'] })
  const credits = () => groq(api, `*[_id == "drafts.${id}"][0].author[]{ role, "id": person._ref }`, 'raw')

  await openDoc(page, 'post', id)
  await allFields(page) // the plain form (the post is an article: its other fields are in a sidebar)
  const field = page.locator('[data-path="author"]')
  await expect(field.getByTestId('byline-input')).toContainText('No one is credited yet')

  // Add both people from the picker: each starts as an author.
  const add = async (name: string) => {
    await field.getByRole('button', { name: 'Add author' }).click()
    await page.getByPlaceholder('Search author…').fill(name)
    await page.getByRole('option', { name: new RegExp(name) }).click()
    await expect(field.getByTestId('byline-row').filter({ hasText: name })).toBeVisible()
  }
  await add(first)
  await add(second)
  await expect(field.getByText('Lead author')).toHaveCount(1)

  // The second person took the photos.
  await field.getByRole('combobox', { name: `Role of ${second}` }).click()
  await page.getByRole('option', { name: 'Photos' }).click()
  await expect.poll(credits).toEqual([{ role: 'author', id: a }, { role: 'photos', id: b }])

  // Keyboard reorder: the photographer moves up; the order is the display order.
  await keyboardReorder(page, field.getByRole('button', { name: `Reorder ${second}` }), ['ArrowUp'])
  await expect(field.getByTestId('byline-row').first()).toContainText(second)
  await expect.poll(credits).toEqual([{ role: 'photos', id: b }, { role: 'author', id: a }])

  // Both are authors: the first author is the lead author.
  await field.getByRole('combobox', { name: `Role of ${second}` }).click()
  await page.getByRole('option', { name: 'Author', exact: true }).click()
  await expect.poll(credits).toEqual([{ role: 'author', id: b }, { role: 'author', id: a }])
  await expect(field.getByTestId('byline-row').first()).toContainText('Lead author')
  await noHorizontalScroll(page)

  // Remove takes a person out.
  await field.getByRole('button', { name: `Remove ${first}` }).click()
  await expect.poll(credits).toEqual([{ role: 'author', id: b }])
  await field.getByRole('button', { name: 'Add author' }).click()
  await page.getByPlaceholder('Search author…').fill(first)
  await page.getByRole('option', { name: new RegExp(first) }).click()
  await expect.poll(credits).toEqual([{ role: 'author', id: b }, { role: 'author', id: a }])

  // The posts list beside the document: the lead author and how many more.
  await page.reload()
  const search = page.getByTestId('desk-list').getByRole('textbox', { name: 'Search documents' })
  await search.fill(title)
  await expect(page.getByTestId('doc-list').getByRole('link', { name: new RegExp(`^${title}`) })).toContainText(`${second} and 1 other`)
  await noHorizontalScroll(page)
})
