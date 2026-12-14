// TES-432: the Studio searches through the search engine. ⌘K finds documents by their text, with a typo, and shows
// where the words matched; the desk's search box ranks the type's documents and shows the matched words under each
// title. Desktop and 375 px (the snippets are hidden in the palette on phones; the desk shows them).
import { test, expect, studio } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const isMobile = () => test.info().project.name === 'mobile'
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

async function openPalette(page: Page) {
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  return palette
}

test('⌘K: words in the text and a typo find a document; the row shows where they matched', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  const docs = palette.getByRole('group', { name: 'Documents', exact: true })
  // Words of the excerpt (not the title) of "Plain words for expert readers".
  await palette.getByRole('combobox').fill('technical page easier')
  const hit = docs.getByRole('option', { name: /Plain words for expert readers/ }).first()
  await expect(hit).toBeVisible()
  if (!isMobile()) await expect(hit.getByTestId('search-snippet').locator('mark').first()).toHaveText(/technical/i)
  // A typo: "expret" is corrected to "expert".
  await palette.getByRole('combobox').fill('plain expret')
  const corrected = docs.getByRole('option', { name: /Plain words for expert readers/ }).first()
  await expect(corrected).toBeVisible()
  expect(await palette.locator('[cmdk-list]').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  // A document is the first row; selecting the match opens it.
  await expect(palette.locator('[cmdk-item][aria-selected="true"]')).toHaveAttribute('data-palette-row', 'doc')
  await corrected.click()
  await expect(palette).toBeHidden()
  await expect(page.getByTestId('editor-title')).toHaveText('Plain words for expert readers')
})

test('⌘K: nothing matches, and private types stay out of a search', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  await palette.getByRole('combobox').fill('zzqx-nothing-here')
  await expect(palette.getByTestId('palette-empty')).toContainText('No results for “zzqx-nothing-here”')
  await palette.getByRole('combobox').fill('Jana Novak')
  // A submission's words are found by the admin, in Submissions group, never as a document.
  await expect(palette.getByRole('group', { name: 'Submissions', exact: true }).getByRole('option').first()).toBeVisible()
  await expect(palette.getByRole('group', { name: 'Documents', exact: true }).getByRole('option', { name: /Jana Novak/ })).toHaveCount(0)
})

test('the desk: the search box ranks the posts by their text, with the matched words under the title', async ({ page }) => {
  // TES-822: the list in its pane beside a document (a type's list alone opens wide on desktop).
  await page.goto(studio('/content/post/hello-world'))
  const desk = page.getByTestId('desk-list')
  const list = desk.getByTestId('doc-list')
  await expect(list.getByRole('link').first()).toBeVisible()
  const search = desk.getByRole('textbox', { name: 'Search documents' })
  await search.fill('technical page easier')
  const row = list.getByRole('link', { name: /Plain words for expert readers/ })
  await expect(row).toBeVisible()
  await expect(row.getByTestId('search-snippet').locator('mark').first()).toHaveText(/technical/i)
  // A typo still finds it; clearing the box brings the whole list back.
  await search.fill('expret readers')
  await expect(list.getByRole('link', { name: /Plain words for expert readers/ })).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  await search.fill('')
  await expect.poll(() => list.getByRole('link').count()).toBeGreaterThan(3)
  await expect(list.getByTestId('search-snippet')).toHaveCount(0)
})

// TES-840: the wide list's table shows the matched words under each title too.
test('the wide list: the table shows the matched words under the title', async ({ page }) => {
  test.skip(isMobile(), 'a phone shows the list as rows (the desk test above)')
  await page.goto(studio('/content/post'))
  const db = page.getByTestId('pages-database')
  const table = db.getByTestId('view-table')
  await expect(table.getByTestId('view-row').first()).toBeVisible()
  await db.getByTestId('content-list-toolbar').getByRole('textbox', { name: 'Search documents' }).fill('technical page easier')
  const row = table.locator('[data-testid=view-row][data-id="plain-words-for-experts"]')
  await expect(row.getByRole('link', { name: 'Plain words for expert readers' }).first()).toBeVisible()
  await expect(row.getByTestId('search-snippet').locator('mark').first()).toHaveText(/technical/i)
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  await db.getByTestId('content-list-toolbar').getByRole('textbox', { name: 'Search documents' }).fill('')
  await expect.poll(() => table.getByTestId('view-row').count()).toBeGreaterThan(3)
  await expect(table.getByTestId('search-snippet')).toHaveCount(0)
})

test('while the index is being updated, ⌘K and the desk say so; a view cut to its best matches says so too', async ({ page }) => {
  // The server's answers as they are while a large import is indexed (the rest of each answer is the real one).
  await page.route('**/v1/search/**', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), indexing: { done: 40, total: 100 } } })
  })
  await page.route('**/views/**/rows', async (route) => {
    const res = await route.fetch()
    const json = await res.json()
    const searched = typeof route.request().postDataJSON()?.search === 'string'
    await route.fulfill({ response: res, json: searched ? { ...json, indexing: { done: 40, total: 100 }, truncated: true } : json })
  })
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  await palette.getByRole('combobox').fill('technical page')
  await expect(palette.getByTestId('palette-indexing')).toContainText('being updated')
  await page.keyboard.press('Escape')
  await page.goto(studio('/content/post/hello-world'))
  const desk = page.getByTestId('desk-list')
  await expect(desk.getByTestId('doc-list').getByRole('link').first()).toBeVisible()
  await desk.getByRole('textbox', { name: 'Search documents' }).fill('technical page')
  await expect(page.getByTestId('search-indexing')).toContainText('40%')
  await expect(page.getByTestId('search-truncated')).toContainText('best')
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})
