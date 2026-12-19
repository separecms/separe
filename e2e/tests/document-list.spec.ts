// C14 (TES-517) and TES-522: the desk's document list of every type is the type's saved views. A non-page type (blog
// posts, authors) shows view tabs; a table view shows compact title-first rows in the pane; the demo's "Covers"
// gallery shows the post images and keeps the view when a card opens; the "Reading list" shows the title plus a few
// properties; Display switches the layout (gallery card size) and "Save for me" keeps it as a personal view; Filter
// holds the view's property filters; the list's crumb opens the view wide. TES-636: a type with one view (press releases)
// is a plain list without view tabs, and Add view is in the list's menu. TES-822: on desktop a type's list alone opens
// wide, so these tests open a document to see the list in its pane. Desktop and 375 px.
import { test, expect, studio } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const isMobile = () => test.info().project.name === 'mobile'
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** The list of a type: in its pane beside a document on desktop, the whole screen on a phone. */
const paneList = (type: string, doc: string, query = '') => studio(isMobile() ? `/content/${type}${query}` : `/content/${type}/${doc}${query}`)

test('blog posts: view tabs, compact rows, the Covers gallery and the Reading list', async ({ page }) => {
  await page.goto(paneList('post', 'plain-words-for-experts'))
  const desk = page.getByTestId('desk-list')
  const tabs = page.getByTestId('view-tabs')
  await expect(tabs.getByRole('tab')).toHaveText([/All posts/, /Covers/, /Reading list/, /Calendar/, /By category/]) // TES-522: the calendar and chart views
  await expect(tabs.getByRole('tab', { name: /All posts/ })).toHaveAttribute('aria-selected', 'true')
  // A table view in the pane: title-first rows (one link each, with the author as the subtitle).
  await expect(desk).toHaveAttribute('data-shown', 'rows')
  const list = page.getByTestId('doc-list')
  await expect(list.getByRole('link').first()).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  // A post no other spec edits (the suite shares one server; pages-layout replaces "Hello world" without an author).
  // The suite's own posts push it off the first page of the newest, so the search box finds it. With a search the row
  // shows where the words matched in place of the subtitle (TES-432): the excerpt, its matches marked. (The author as
  // the subtitle was only ever seen while the unfiltered list was still on screen; the Reading list checks the author.)
  const search = desk.getByRole('textbox', { name: 'Search documents' })
  await search.fill('Plain words for expert readers')
  const found = list.locator('li[data-id="plain-words-for-experts"]')
  await expect(found.getByRole('link', { name: /^Plain words for expert readers/ })).toBeVisible()
  // TES-849: the snippet starts near its first match (on SQLite "plain"; Postgres also marks "Experts", at the start).
  await expect(found.getByTestId('search-snippet')).toContainText('when the text is plain')
  // A matched word is marked; Postgres also marks stemmed forms ("Experts" for "expert"), so not only the first mark.
  await expect(found.getByTestId('search-snippet').locator('mark').filter({ hasText: /^plain$/ })).toBeVisible()
  await search.fill('')
  await expect(list.getByTestId('search-snippet')).toHaveCount(0) // no search, no snippets

  // The gallery: cards with the post images; opening a card keeps the view in the URL.
  await tabs.getByRole('tab', { name: /Covers/ }).click()
  await expect(page).toHaveURL(/[?&]view=post-covers/)
  await expect(desk).toHaveAttribute('data-shown', 'gallery')
  const gallery = page.getByTestId('view-gallery')
  await expect(gallery.getByTestId('gallery-cover').first()).toBeVisible()
  const card = gallery.getByTestId('gallery-card').filter({ hasText: 'Connect an AI agent' })
  await expect(card.getByTestId('gallery-cover')).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  await card.getByRole('link', { name: 'Connect an AI agent' }).click()
  await expect(page).toHaveURL(/\/connect-an-agent\?view=post-covers$/)
  await expect(page.getByTestId('editor-title')).toHaveText('Connect an AI agent')
  if (!isMobile()) await expect(page.getByTestId('view-gallery').getByRole('link', { name: 'Connect an AI agent', exact: true })).toHaveAttribute('aria-current', 'page')

  // The list: the title plus the chosen properties (author, published date).
  await page.goto(paneList('post', 'connect-an-agent', '?view=reading-list'))
  await expect(desk).toHaveAttribute('data-shown', 'list')
  const row = page.getByTestId('doc-list').locator('li[data-id]').filter({ hasText: 'Connect an AI agent' })
  await expect(row.locator('[data-desk-item]')).toHaveAttribute('href', /connect-an-agent\?view=reading-list$/)
  await expect(row.getByTestId('list-properties')).toContainText('Ada Lovelace')
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('press releases: one view is a plain list without tabs; Add view is in the list\'s menu', async ({ page }) => {
  await page.goto(studio('/content/pressRelease'))
  const first = isMobile() ? page.getByTestId('doc-list').locator('[data-desk-item]').first() : page.getByTestId('view-table').getByTestId('view-title-cell').getByRole('link').first()
  await expect(first).toBeVisible()
  if (!isMobile()) await first.click() // the list goes to its pane beside the document
  const desk = page.getByTestId('desk-list')
  await expect(desk.getByTestId('doc-list').locator('[data-desk-item]').first()).toBeVisible()
  await expect(desk.getByTestId('view-tabs')).toHaveCount(0)
  // The view's settings are in Display, next to Filter.
  await expect(desk.getByTestId('list-display')).toBeVisible()
  await desk.getByTestId('list-menu').click()
  await page.getByTestId('view-add').click()
  await expect(page.getByTestId('view-add-record')).toBeVisible()
  await expect(page.getByTestId('view-add-record')).toContainText('Record')
  await page.getByTestId('view-add-personal').click() // TES-730: the personal layouts are a submenu
  await expect(page.getByTestId('view-add-personal-table')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('authors: switch the layout in View settings, keep it as a personal gallery, then delete it', async ({ page }) => {
  await page.goto(paneList('author', 'ada-lovelace'))
  const desk = page.getByTestId('desk-list')
  const tabs = page.getByTestId('view-tabs')
  // The default table: a plain list until there is a second view (a parallel run may hold a personal view of the same account).
  await expect(page.getByTestId('doc-list').locator('[data-desk-item]').filter({ hasText: 'Ada Lovelace' })).toBeVisible()

  // Filter holds the view's own filter rows too (Advanced).
  await desk.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Advanced/ }).click()
  const panel = page.getByTestId('doc-filter-properties')
  await expect(panel).toBeVisible()
  await panel.getByTestId('view-filter-add').click()
  await expect(panel.getByTestId('view-filter-row')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  // Display: the layout and a gallery's card size; the change is unsaved until it is kept.
  await desk.getByTestId('list-display').click()
  const settings = page.getByTestId('list-display-panel')
  await settings.getByTestId('view-layout-gallery').click()
  await expect(desk).toHaveAttribute('data-shown', 'gallery')
  await expect(page.getByTestId('view-gallery').getByTestId('gallery-cover').first()).toBeVisible() // the avatar, the type's preview image
  await settings.getByTestId('view-card-size-small').click()
  await expect(page.getByTestId('view-gallery')).toHaveAttribute('data-card-size', 'small')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('view-unsaved')).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(1)

  // Save for me: a personal view ("My Table") with the gallery layout; the default table stays for everyone.
  await page.getByTestId('view-actions').click() // TES-825: Save view and Save for me are in the tab's ⋯
  await page.getByTestId('view-save-mine').click()
  await expect(page).toHaveURL(/[?&]view=my-table/)
  const id = new URL(page.url()).searchParams.get('view')!
  const mine = tabs.locator(`[data-view="${id}"]`)
  await expect(mine).toHaveText(/My Table/)
  await expect(mine).toHaveAttribute('aria-selected', 'true')
  await expect(mine).toHaveAttribute('data-layout', 'gallery')
  await expect(mine.getByTestId('view-personal')).toBeVisible()
  await expect(page.getByTestId('view-unsaved')).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('view-gallery')).toHaveAttribute('data-card-size', 'small')

  // The list layout shows the title plus properties.
  await desk.getByTestId('list-display').click()
  await page.getByTestId('list-display-panel').getByTestId('view-layout-list').click()
  await page.keyboard.press('Escape')
  await expect(desk).toHaveAttribute('data-shown', 'list')
  await expect(page.getByTestId('doc-list').locator('li[data-id]').filter({ hasText: 'Ada Lovelace' }).getByTestId('list-properties')).toBeVisible()
  await page.getByTestId('view-actions').click()
  await page.getByTestId('view-reset').click()
  await expect(desk).toHaveAttribute('data-shown', 'gallery')

  // Delete the personal view (the documents stay).
  await mine.locator('xpath=..').getByRole('button', { name: /Actions for the view/ }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete view' }).click()
  await expect(mine).toHaveCount(0)
  await expect(desk).toHaveAttribute('data-shown', 'rows')
})

test('desktop: the list\'s crumb opens the view wide, and a row goes back to the pane', async ({ page }) => {
  test.skip(isMobile(), 'the list already takes the whole screen on phones')
  await page.goto(studio('/content/post/connect-an-agent?view=reading-list'))
  await expect(page.getByTestId('desk-list')).toBeVisible()
  await page.getByTestId('list-wide-crumb').click()
  await expect(page).toHaveURL(/\/content\/(collections\/)?post\?view=reading-list$/)
  const db = page.getByTestId('pages-database')
  await expect(db).toHaveAttribute('data-layout', 'list')
  await expect(db.getByTestId('view-tabs').getByRole('tab', { name: /Reading list/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('desk-list')).toHaveCount(0)
  // The table view wide is a real table.
  await db.getByTestId('view-tabs').getByRole('tab', { name: /All posts/ }).click()
  await expect(db.getByTestId('view-table')).toBeVisible()
  // Searching narrows any layout.
  await db.getByTestId('content-list-toolbar').getByRole('textbox', { name: 'Search documents' }).fill('Connect an AI')
  await expect(db.getByTestId('view-row')).toHaveCount(1)
  // Opening a row returns the list to its pane next to the editor.
  await db.getByTestId('view-row').getByRole('link', { name: 'Connect an AI agent' }).first().click()
  await expect(page.getByTestId('editor-title')).toHaveText('Connect an AI agent')
  await expect(page.getByTestId('desk-list')).toBeVisible()
})
