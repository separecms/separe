// TES-792, TES-793, TES-794: the Content screens in the Calm look. The content root lists Recently edited; a type list
// opens wide (the type's database view) until a document opens, then narrows to the pane beside the editor; the
// structure folds into the breadcrumb and a crumb shows it again; the list has one toolbar (Search, Filter, Display,
// the count, Copy link, ⋯) with its view, filters and sort in the URL; the editor header keeps a few controls and one
// Document panels menu. TES-803: the pane's count sits in its toolbar, and the list's crumb (or ⌘K) opens the list
// wide in place of the pane's Open full width. TES-803: the wide table has the pane's keys (J / K move, Space peeks, X
// selects, Enter opens). TES-807: + New opens the editor with the new document; the table's new row names the type.
// Classic keeps the old layout. Desktop only.
import { test, expect, studio, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const LIST = '/content/collections/post'
const DOC = `${LIST}/hello-world`
const look = (page: Page, value: 'calm' | 'classic') => page.addInitScript((v) => localStorage.setItem('separe.look', v), value)
const flex = (page: Page) => page.locator('[data-desk-pane="flex"]')

test.describe('Calm', () => {
  test.beforeEach(async ({ page }) => { await look(page, 'calm') })

  test('the content root shows Recently edited, and a row opens the document', async ({ page }) => {
    await page.goto(studio('/content'))
    const recent = page.getByTestId('content-recent')
    await expect(recent.getByRole('heading', { name: 'Recently edited' })).toBeVisible()
    await expect(page.getByTestId('content-recent-row').first()).toBeVisible()
    await page.getByTestId('content-recent-row').first().click()
    await expect(page.getByTestId('editor-footer')).toBeVisible()
  })

  test('a type list opens wide with the structure folded; a document narrows it to the pane; a crumb shows the structure', async ({ page }) => {
    await page.goto(studio(LIST))
    // Wide: the database view in the flexible column, one toolbar, no pane list, the structure folded into the crumbs.
    await expect(flex(page).getByTestId('content-list-toolbar')).toBeVisible()
    await expect(flex(page).getByTestId('list-count')).toHaveText(/^\d+ documents$/)
    await expect(page.getByTestId('desk-list')).toHaveCount(0)
    await expect(page.locator('[data-desk-pane][data-folded]')).toHaveCount(2)
    await expect(page.getByRole('button', { name: /^Expand / })).toHaveCount(0) // no rails while everything fits

    // The breadcrumb opens the folded structure beside the list, and closes it again.
    const crumb = page.getByTestId('structure-crumb').filter({ hasText: 'Content collections' })
    await expect(crumb).toHaveAttribute('aria-expanded', 'false')
    await crumb.click()
    await expect(crumb).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('[data-desk-item]').filter({ hasText: 'Blog posts' }).first()).toBeVisible()
    await crumb.click()
    await expect(crumb).toHaveAttribute('aria-expanded', 'false')

    // A document opens: the list goes back to the pane beside the editor.
    await flex(page).locator(`a[href*="${LIST}/hello-world"]`).first().click()
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await expect(page.getByTestId('desk-list')).toBeVisible()
    await expect(page.getByTestId('desk-list').getByTestId('content-list-toolbar')).toBeVisible()
  })

  test('TES-803: the pane count is in its toolbar; the list crumb and ⌘K open the list wide with its view', async ({ page }) => {
    await page.goto(studio(`${DOC}?sort=title:asc`))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    const pane = page.getByTestId('desk-list')
    // The count: the number alone in the toolbar, "N documents" as its tooltip; none beside the pane's title.
    const count = pane.getByTestId('content-list-toolbar').getByTestId('list-count')
    await expect(count).toHaveAttribute('title', /^\d+ documents?$/)
    await expect(count.locator('[aria-hidden]')).toHaveText(/^\d+$/)
    await expect(pane.getByTestId('doc-count')).toHaveCount(0)
    // No Open full width button in the pane header; the list's crumb does it and keeps the list's view.
    await expect(pane.getByTestId('doc-list-expand')).toHaveCount(0)
    const crumb = page.getByTestId('list-wide-crumb')
    await expect(crumb).toHaveText(/Blog posts/)
    await expect(crumb).toHaveAttribute('href', /[?&]sort=title%3Aasc\b/)
    await crumb.hover()
    await expect(page.getByRole('tooltip')).toHaveText('Open Blog posts full width')
    // ⌘K offers the same while the list is beside the document.
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('dialog').getByRole('combobox').fill('full width')
    const option = page.getByRole('option', { name: /Open the list full width/ })
    await expect(option).toHaveCount(1) // one group with the place's pin, under the list's title
    await option.click()
    await expect(page).toHaveURL(new RegExp(`${LIST}\\?sort=title%3Aasc$`))
    await expect(flex(page).getByTestId('content-list-toolbar')).toBeVisible()
    await expect(pane).toHaveCount(0)
    await expect(page.getByTestId('editor-footer')).toHaveCount(0)

    // Back to the document; the crumb by keyboard opens the list wide too.
    await page.goBack()
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await crumb.focus()
    await page.keyboard.press('Enter')
    await expect(flex(page).getByTestId('content-list-toolbar')).toBeVisible()
    await expect(page).toHaveURL(/[?&]sort=title%3Aasc\b/)
  })

  test('TES-803: the wide table: J and K move the focus, Space peeks, X selects, Enter opens', async ({ page }) => {
    await page.goto(studio(LIST))
    const table = flex(page).getByTestId('view-table')
    const rows = table.getByTestId('view-row')
    await expect(rows.nth(1)).toBeVisible()
    const cells = table.getByTestId('view-title-cell')
    // J starts at the first row and moves down, K moves up; no document opens, the list stays wide.
    await page.keyboard.press('j')
    await expect(cells.nth(0)).toBeFocused()
    await page.keyboard.press('j')
    await expect(cells.nth(1)).toBeFocused()
    await page.keyboard.press('k')
    await expect(cells.nth(0)).toBeFocused()
    await expect(page.getByTestId('editor-footer')).toHaveCount(0)

    // Space peeks at the focused row and closes it again; it no longer selects the row.
    const row = rows.first()
    const title = (await row.getAttribute('data-peek-title'))!
    await page.keyboard.press('Space')
    const peek = page.getByTestId('peek-panel')
    await expect(peek).toBeVisible()
    await expect(peek).toContainText(title)
    await page.keyboard.press('Space')
    await expect(peek).toHaveCount(0)
    await expect(row).toHaveAttribute('aria-selected', 'false')
    await expect(cells.nth(0)).toBeFocused()

    // X selects the focused row (the selection bar opens) and deselects it; the checkbox still works by click.
    await page.keyboard.press('x')
    await expect(row).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('doc-selection-bar')).toBeVisible()
    await page.keyboard.press('x')
    await expect(row).toHaveAttribute('aria-selected', 'false')
    await rows.nth(1).hover()
    await rows.nth(1).getByTestId('select-row').click()
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
    await rows.nth(1).getByTestId('select-row').click()
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'false')

    // Enter opens the focused document; the list narrows to the pane beside the editor.
    await cells.nth(0).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await expect(page.getByTestId('desk-list')).toBeVisible()
  })

  test('TES-807: + New opens the editor with the new document; the table\'s new row names the type', async ({ page, api }) => {
    await page.goto(studio(LIST))
    await expect(flex(page).getByTestId('content-list-toolbar')).toBeVisible()
    // The quick entry under the rows stays, in the type's words.
    const newRow = flex(page).getByTestId('view-new-row')
    await expect(newRow).toHaveText('New blog post')
    await newRow.click()
    await expect(flex(page).getByTestId('view-new-title')).toHaveAttribute('placeholder', 'Title of the new blog post')
    await page.keyboard.press('Escape')
    await expect(flex(page).getByTestId('view-new-title')).toHaveCount(0)

    // The header's + New creates the document and opens it; the list narrows beside the editor.
    await page.getByTestId('database-new').click()
    await expect(page).toHaveURL(new RegExp(`${LIST}/[^/?]+`))
    const id = new URL(page.url()).pathname.split('/').pop()!
    try {
      await expect(page.getByTestId('editor-footer')).toBeVisible()
      await expect(page.getByTestId('desk-list')).toBeVisible()
      await expect(flex(page).getByTestId('view-table')).toHaveCount(0)
    } finally {
      const base = id.replace(/^drafts\./, '')
      await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ delete: { id: base } }, { delete: { id: `drafts.${base}` } }] } })
    }
  })

  test('Copy link keeps a filtered, sorted view; the link shows the same list after a reload', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(studio(LIST))
    const count = flex(page).getByTestId('list-count')
    await expect(count).toHaveText(/^\d+ documents$/)
    const all = Number((await count.innerText()).split(' ')[0])

    // TES-824: the filter bar's Filter menu and chips, as on every list.
    await page.getByTestId('add-filter').click()
    await page.getByRole('option', { name: /^Language/ }).click()
    await page.getByRole('option', { name: /German/ }).click()
    await expect(page).toHaveURL(/[?&]language=de\b/)
    await expect(page.getByTestId('content-list-chips')).toContainText('German')
    await expect.poll(async () => Number((await count.innerText()).split(' ')[0])).toBeLessThan(all)
    const filtered = await count.innerText()

    // Display holds the sort; a sort that is not the view's own goes into the URL and marks the view unsaved.
    await page.getByTestId('list-display').click()
    await page.getByTestId('content-list-sort').click()
    await page.getByRole('option', { name: 'Title', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/[?&]sort=title%3Aasc\b/)
    await expect(page.getByRole('region', { name: 'Unsaved view' })).toBeVisible()

    await page.getByTestId('list-copy-link').click()
    const link = await page.evaluate(() => navigator.clipboard.readText())
    expect(link).toContain('language=de')
    expect(link).toContain('sort=title%3Aasc')
    await page.goto(link)
    await expect(count).toHaveText(filtered)
    await expect(page.getByTestId('content-list-chips')).toContainText('German')
    await expect(page.getByRole('region', { name: 'Unsaved view' })).toBeVisible()
    await expect(page.getByTestId('list-display')).toHaveAccessibleName('Display (changed)')
  })

  test('the editor header keeps a few controls; the Document panels menu opens History, Referenced by and Inspect', async ({ page }) => {
    await page.goto(studio(DOC))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    const header = page.getByTestId('editor-toolbar')
    await expect(header.getByTestId('open-history')).toHaveCount(0)
    await expect(page.getByTestId('editor-header-panels')).toHaveAttribute('data-collapsed', 'true')

    const menu = page.getByTestId('editor-panels-menu')
    await menu.click()
    await expect(page.getByRole('menu').getByText('Panels', { exact: true })).toBeVisible()
    await expect(page.getByTestId('menu-validation')).toBeVisible()
    await page.getByTestId('menu-links').click()
    await expect(page.getByTestId('referenced-by-popover')).toBeVisible()
    await page.keyboard.press('Escape')

    await menu.click()
    await page.getByTestId('inspect-item').click()
    await expect(page.getByTestId('inspect-bar')).toBeVisible()
    await page.getByTestId('inspect-close').click()

    // The footer's ⋯ keeps the publishing actions only.
    await page.getByTestId('publish-menu').click()
    await expect(page.getByRole('menu').getByText('Publishing', { exact: true })).toBeVisible()
    await expect(page.getByRole('menu').locator('[data-action="document.duplicate"]')).toHaveCount(0)
    await page.keyboard.press('Escape')

    await menu.click()
    await page.getByTestId('menu-history').click()
    await expect(page).toHaveURL(/[?&]history=revisions\b/)
    await expect(page.getByTestId('history-view')).toBeVisible()
  })
})

test('Classic keeps the old Content layout', async ({ page }) => {
  await look(page, 'classic')
  await page.goto(studio('/content'))
  await expect(page.locator('[data-desk-item]').first()).toBeVisible()
  await expect(page.getByTestId('content-recent')).toHaveCount(0)

  await page.goto(studio(LIST))
  await expect(page.getByTestId('desk-list')).toBeVisible() // the pane, not the wide list
  await expect(page.getByTestId('content-list-toolbar')).toHaveCount(0)
  await expect(page.getByTestId('doc-list-menu')).toBeVisible()
  await expect(page.locator('[data-desk-pane][data-folded]')).toHaveCount(0)

  // TES-803: the full-width table follows the same keys in Classic: Space peeks, X selects.
  await page.goto(studio(`${LIST}?full=1`))
  const cell = page.getByTestId('view-title-cell').first()
  await expect(cell).toBeVisible()
  await page.keyboard.press('j')
  await expect(cell).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.getByTestId('peek-panel')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('peek-panel')).toHaveCount(0)
  await page.keyboard.press('x')
  await expect(page.getByTestId('view-row').first()).toHaveAttribute('aria-selected', 'true')

  await page.goto(studio(DOC))
  await expect(page.getByTestId('open-history')).toBeVisible()
  // TES-803 leaves Classic alone: the count beside the pane's title, the pane's Open full width, a plain crumb.
  await expect(page.getByTestId('desk-list').getByTestId('doc-count')).toHaveText(/^\d+$/)
  await expect(page.getByTestId('doc-list-expand')).toBeVisible()
  await expect(page.getByTestId('list-wide-crumb')).toHaveCount(0)
  await expect(page.getByTestId('editor-panels-menu')).toHaveCount(0)
  await page.getByTestId('publish-menu').click()
  await expect(page.getByRole('menu').locator('[data-action="document.duplicate"]')).toBeVisible()
  await page.keyboard.press('Escape')
})
