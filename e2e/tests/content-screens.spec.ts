// TES-792, TES-793, TES-794, TES-822: the Content screens, the same in both looks. The content root lists Recently edited; a type list
// opens wide (the type's database view) until a document opens, then narrows to the pane beside the editor; the
// structure folds into the breadcrumb and a crumb shows it again; the list has one toolbar (Search, Filter, Display,
// the count, Copy link, ⋯) with its view, filters and sort in the URL; the editor header keeps a few controls and one
// Document panels menu. TES-803: the pane's count sits in its toolbar, and the list's crumb (or ⌘K) opens the list
// wide in place of the pane's Open full width. TES-803: the wide table has the pane's keys (J / K move, X
// selects, Enter opens). TES-807: + New opens the editor with the new document; the table's new row names the type.
// TES-822: the Classic look has the same screens (only the style differs). TES-863: a first-level Filter entry per field
// (chips in the URL), TES-883: pinned types, recent edits beside every open place, a list that keeps its place, the status first in Filter;
// TES-863: Language and Sites as columns, +N chips, and a chart group that opens the filtered list. Desktop only.
import { test, expect, studio, uid, createDoc, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const LIST = '/content/collections/post'
const DOC = `${LIST}/hello-world`
const look = (page: Page, value: 'calm' | 'classic') => page.addInitScript((v) => localStorage.setItem('separe.look', v), value)
const flex = (page: Page) => page.locator('[data-desk-pane="flex"]')

test.describe('Content', () => {
  test.beforeEach(async ({ page }) => { await look(page, 'calm') })

  test('the content root shows Recently edited, and a row opens the document', async ({ page }) => {
    await page.goto(studio('/content'))
    const recent = page.getByTestId('content-recent')
    await expect(recent.getByRole('heading', { name: 'Recently edited' })).toBeVisible()
    await expect(page.getByTestId('content-recent-row').first()).toBeVisible()
    await page.getByTestId('content-recent-row').first().click()
    await expect(page.getByTestId('editor-footer')).toBeVisible()
  })

  test('the content root: the rest by day, narrowed to my edits and to what is not published', async ({ page }) => {
    await page.goto(studio('/content'))
    const recent = page.getByTestId('content-recent')
    const rows = recent.getByTestId('content-recent-row')
    await expect(recent.getByRole('region', { name: 'Today' }).or(recent.getByRole('region', { name: 'Yesterday' })).or(recent.getByRole('region', { name: 'Last 7 days' })).or(recent.getByRole('region', { name: 'Earlier' })).first()).toBeVisible()
    await expect(recent.getByTestId('content-upcoming').getByRole('link').first()).toBeVisible()
    await recent.getByRole('radio', { name: 'Not published' }).click()
    await expect(recent.getByRole('radio', { name: 'Not published' })).toBeChecked()
    // Every document left is a draft or has changes.
    await expect.poll(async () => { const n = await rows.count(); return n > 0 && n === await rows.getByText(/^(Draft|Changed)$/).count() }).toBe(true)
    await recent.getByRole('radio', { name: 'By me' }).click()
    await expect(rows.first().or(recent.getByText('Nothing of yours yet'))).toBeVisible()
  })

  // The cards show when one of the four newest documents has a picture. The seeded project gets documents without one from the
  // other specs all the time, so this has a project of its own.
  test('the content root: the newest documents are cards with their picture', async ({ page, api }) => {
    const created = await api.post('/v1/projects', { data: { name: uid('Covers ') } })
    expect(created.status(), await created.text()).toBe(201)
    const pid = (await created.json()).project.id as string
    try {
      const schema = await api.put(`/v1/projects/${pid}/schema`, { data: { types: [{ name: 'story', type: 'document', title: 'Story', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }], preview: { select: { title: 'title', media: 'cover' } } }] } })
      expect(schema.ok(), await schema.text()).toBe(true)
      const image = await api.post(`/p/${pid}/v1/assets/images/production?filename=cover.svg`, { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 25" width="40" height="25"><rect width="40" height="25" fill="#2563eb"/></svg>'), headers: { 'content-type': 'image/svg+xml' } })
      expect(image.ok(), await image.text()).toBe(true)
      const cover = { _type: 'image', asset: { _type: 'reference', _ref: (await image.json()).document._id } }
      const made = await api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [1, 2, 3, 4, 5].map((n) => ({ create: { _id: `drafts.story-${n}`, _type: 'story', title: `Story ${n}`, cover } })) } })
      expect(made.ok(), await made.text()).toBe(true)
      await page.goto(`/admin/p/${pid}/production/content`)
      const recent = page.getByTestId('content-recent')
      await expect(recent.getByTestId('content-recent-row')).toHaveCount(5)
      await expect(recent.getByTestId('gallery-cover')).toHaveCount(4)
      await expect(recent.getByRole('region', { name: 'Today' }).getByTestId('content-recent-row')).toHaveCount(1)
    } finally { await api.delete(`/v1/projects/${pid}?confirm=${pid}`) }
  })

  test('a type list opens wide with the structure folded; a document narrows it to the pane; a crumb shows the structure', async ({ page }) => {
    await page.goto(studio(LIST))
    // Wide: the database view in the flexible column, one toolbar, no pane list, the structure folded into the crumbs.
    await expect(flex(page).getByTestId('content-list-toolbar')).toBeVisible()
    await expect(flex(page).getByTestId('list-count')).toHaveText(/^\d+ documents$/)
    await expect(page.getByTestId('desk-list')).toHaveCount(0)
    await expect(page.locator('[data-desk-pane][data-folded]')).toHaveCount(2)
    // One strip at the left edge is the way back to the folded structure; no other rails while everything fits.
    await expect(page.getByRole('button', { name: /^Expand / })).toHaveCount(1)
    await expect(page.getByTestId('desk-fold-strip').getByRole('button', { name: 'Expand Content collections' })).toBeVisible()

    // The breadcrumb opens the folded structure beside the list, and closes it again.
    const crumb = page.getByTestId('structure-crumb').filter({ hasText: 'Content collections' })
    await expect(crumb).toHaveAttribute('aria-expanded', 'false')
    await crumb.click()
    await expect(crumb).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('navigation', { name: 'Content collections' }).getByRole('link', { name: 'Blog posts' })).toBeVisible()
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

  test('TES-937: a post added by someone else moves the rows; the focus stays on its document, and Tab comes back to it', async ({ page, api }) => {
    await page.goto(studio(LIST))
    const table = flex(page).getByTestId('view-table')
    await expect(table.getByTestId('view-row').nth(1)).toBeVisible()
    await page.keyboard.press('j')
    await page.keyboard.press('j')
    const id = await page.evaluate(() => document.activeElement!.closest('[data-id]')!.getAttribute('data-id'))
    const added = uid('live-')
    await createDoc(api, 'post', { title: `Added ${added}`, slug: { current: added } }, { id: added })
    try {
      await expect(table.locator(`[data-id="${added}"]`)).toBeVisible()
      const cell = table.locator(`[data-id="${id}"]`).getByTestId('view-title-cell')
      await expect(cell).toBeFocused()
      await expect(cell).toHaveAttribute('tabindex', '0')
      await expect(table.locator('[data-cell][tabindex="0"]')).toHaveCount(1)
    } finally { await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ delete: { id: added } }, { delete: { id: `drafts.${added}` } }] } }) }
  })

  test('TES-803: the wide table: J and K move the focus, X selects, Enter opens; Space opens no Peek', async ({ page }) => {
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

    // Space opens no Peek in Content (the editor opens beside the list) and does not select the row.
    // By document: another spec may add a post meanwhile, and the rows move (TES-937).
    const row = table.locator(`[data-testid=view-row][data-id="${await page.evaluate(() => document.activeElement?.closest('[data-id]')?.getAttribute('data-id'))}"]`)
    await page.keyboard.press('Space')
    await expect(page.getByTestId('peek-panel')).toHaveCount(0)
    await expect(row).toHaveAttribute('aria-selected', 'false')
    await expect(row.getByTestId('view-title-cell')).toBeFocused()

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
    await expect(page.getByTestId('view-unsaved')).toBeVisible()

    await page.getByTestId('list-copy-link').click()
    const link = await page.evaluate(() => navigator.clipboard.readText())
    expect(link).toContain('language=de')
    expect(link).toContain('sort=title%3Aasc')
    await page.goto(link)
    await expect(count).toHaveText(filtered)
    await expect(page.getByTestId('content-list-chips')).toContainText('German')
    await expect(page.getByTestId('view-unsaved')).toBeVisible()
    await expect(page.getByTestId('list-display')).toHaveAccessibleName('Display (changed)')
  })

  test('TES-863: Filter has an entry per field: Categories and Tags as chips, in the URL, kept on reload, removed', async ({ page }) => {
    await page.goto(studio(LIST))
    const list = flex(page)
    const count = list.getByTestId('list-count')
    await expect(count).toHaveText(/^\d+ documents$/)
    const all = await count.textContent()
    const cells = (field: string) => list.locator(`[data-testid=view-cell][data-field="${field}"]`)

    // Categories is any of News: a first-level entry under Fields, a value picker, a chip.
    await list.getByTestId('add-filter').click()
    await page.getByTestId('filter-dim-field-categories').click()
    const picker = page.getByTestId('field-filter-picker')
    // Searched for: without text the picker lists the newest, and document-picker adds 205 categories meanwhile.
    await picker.getByRole('combobox', { name: 'Search categories' }).fill('News')
    await picker.getByTestId('field-filter-value').filter({ hasText: /^News$/ }).click()
    await picker.getByTestId('field-filter-apply').click()
    const chip = list.getByTestId('filter-chip-field-categories')
    await expect(chip).toContainText(/Categories:\s*News/)
    await expect(count).not.toHaveText(all!)
    for (const t of await cells('categories').allTextContents()) expect(t).toContain('News')

    // Tags is none of "agents": "!in" in the URL, a second chip.
    await list.getByTestId('add-filter').click()
    await page.getByTestId('filter-dim-field-tags').click()
    await picker.getByTestId('field-filter-mode').getByText('Is none of').click()
    await picker.getByTestId('field-filter-value').filter({ hasText: /^agents$/ }).click()
    await picker.getByTestId('field-filter-apply').click()
    await expect(list.getByTestId('filter-chip-field-tags')).toContainText(/Tags:\s*not agents/)
    await expect(page).toHaveURL(/[?&]filter=[^&]*%22(!|%21)in%22/)
    for (const t of await cells('tags').allTextContents()) expect(t).not.toContain('agents')

    // The URL keeps them; Remove takes one away, then the other.
    const narrowed = await count.textContent()
    await page.reload()
    await expect(count).toHaveText(narrowed!)
    await expect(chip).toContainText(/Categories:\s*News/)
    await list.getByTestId('filter-chip-field-tags').getByRole('button', { name: 'Remove filter Tags' }).click()
    await expect(list.getByTestId('filter-chip-field-tags')).toHaveCount(0)
    await chip.getByRole('button', { name: 'Remove filter Categories' }).click()
    await expect(chip).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&]filter=/)
    // The whole list again (other specs may add posts meanwhile, so at least as many as at the start).
    const n = (t: string | null) => Number(t?.match(/\d+/)?.[0] ?? NaN)
    await expect.poll(async () => n(await count.textContent())).toBeGreaterThanOrEqual(n(all))
  })

  test('TES-869: Clear all removes a field chip (Status: Draft) together with the language', async ({ page }) => {
    await page.goto(studio(`${LIST}?language=en`))
    const list = flex(page)
    const count = list.getByTestId('list-count')
    await expect(list.getByTestId('filter-chip-language')).toBeVisible()
    await expect(count).toHaveText(/^\d+ documents?$/)
    await list.getByTestId('add-filter').click()
    await page.getByTestId(/^filter-dim-field-_?status$/).click()
    await page.getByRole('option', { name: 'Draft' }).click() // TES-883: one pick applies the status
    const chip = list.getByTestId(/^filter-chip-field-_?status$/)
    await expect(chip).toContainText(/Status\s*is\s*Draft/)
    await expect(page).toHaveURL(/[?&]filter=/)
    // One click takes every filter away: the field chip, the language, the URL's parameters and the button itself.
    await list.getByTestId('list-clear-filters').click()
    await expect(chip).toHaveCount(0)
    await expect(list.getByTestId('filter-chip-language')).toHaveCount(0)
    await expect(list.getByTestId('list-clear-filters')).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&](filter|language)=/)
  })

  test('TES-907: Clear all removes a saved view\'s own filter rows with the language; the view then shows as changed', async ({ page }) => {
    // Reading list keeps the posts with a publish date (its own filter row); the language is a filter of the list.
    await page.goto(studio(`${LIST}?view=reading-list&language=en`))
    const list = flex(page)
    const clear = list.getByTestId('list-clear-filters')
    await expect(list.getByTestId('filter-chip-language')).toBeVisible()
    await expect(list.getByTestId('list-count')).toHaveText(/^\d+ documents?$/)
    await expect(page.getByTestId('view-unsaved')).toHaveCount(0)
    await clear.click()
    // One click, one write of the URL: the language and the view's rows both go, and the view says it was changed.
    await expect(list.getByTestId('filter-chip-language')).toHaveCount(0)
    await expect(clear).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&]language=/)
    await expect(page).toHaveURL(/[?&]view=reading-list\b/)
    await expect(page).toHaveURL(/[?&]filter=/)
    await expect(page.getByTestId('view-unsaved')).toBeVisible()
  })

  test('TES-863: the title cell holds the title; Language and Sites are columns Display shows or hides; chips that do not fit show +N', async ({ page }) => {
    await page.goto(studio(LIST))
    const list = flex(page)
    await expect(list.getByTestId('view-title-cell').first()).toBeVisible()
    await expect(list.getByTestId('view-title-cell').getByTestId('row-sites')).toHaveCount(0)
    await expect(list.getByTestId('view-title-cell').filter({ hasText: 'Hallo Welt' })).not.toContainText('DE')
    await expect(list.locator('[data-testid=view-column][data-field="_lang"]')).toBeVisible()
    await expect(list.locator('[data-testid=view-column][data-field="_sites"]')).toBeVisible()
    await expect(list.getByTestId('cell-lang').first()).toBeVisible()
    await expect(list.getByTestId('cell-sites').filter({ hasText: 'All sites' }).first()).toBeVisible()
    // A list of chips wider than its column: the chips that fit, then +N with the rest in its label.
    const more = list.locator('[data-testid=view-cell][data-field="tags"]').getByTestId('cell-more').first()
    await expect(more).toHaveText(/^\+\d+$/)
    await expect(more).toHaveAttribute('aria-label', /more: /)

    await list.getByTestId('list-display').click()
    const display = page.getByTestId('list-display-panel')
    await display.getByRole('button', { name: 'Hide Language' }).click()
    await display.getByRole('button', { name: 'Hide Sites' }).click()
    await page.keyboard.press('Escape')
    await expect(list.locator('[data-testid=view-column][data-field="_lang"]')).toHaveCount(0)
    await expect(list.locator('[data-testid=view-column][data-field="_sites"]')).toHaveCount(0)
    await list.getByTestId('list-display').click()
    await display.getByRole('button', { name: 'Show Language' }).click()
    await page.keyboard.press('Escape')
    await expect(list.locator('[data-testid=view-column][data-field="_lang"]')).toBeVisible()
  })

  test('TES-863: a chart group opens the list filtered to it, in a table view, with a removable chip', async ({ page }) => {
    await page.goto(studio(`${LIST}?view=posts-by-category`))
    const chart = page.getByTestId('view-chart')
    await expect(chart.getByTestId('view-chart-summary')).toContainText('Documents by Categories')
    await expect(chart.getByTestId('view-chart-multi')).toBeVisible() // a post in two categories counts in both
    const news = chart.locator('[data-testid=view-chart-row][data-value="news"]')
    const n = Number((await news.locator('.tabular-nums').first().textContent())?.trim())
    expect(n).toBeGreaterThan(0)
    await news.getByTestId('view-chart-link').focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/[?&]view=all-posts\b/)
    const list = flex(page)
    await expect(list.getByTestId('filter-chip-field-categories')).toContainText(/Categories:\s*News/)
    await expect(list.getByTestId('list-count')).toHaveText(`${n} documents`)
    await list.getByTestId('filter-chip-field-categories').getByRole('button', { name: 'Remove filter Categories' }).click()
    await expect(list.getByTestId('filter-chip-field-categories')).toHaveCount(0)
    await expect(list.getByTestId('list-count')).not.toHaveText(`${n} documents`)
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

    // TES-916: the publishing actions are in the same menu; the footer has Publish alone.
    await expect(page.getByTestId('publish-menu')).toHaveCount(0)
    await menu.click()
    await expect(page.getByRole('menu').getByText('Publishing', { exact: true })).toBeVisible()
    await expect(page.getByRole('menu').locator('[data-action="document.duplicate"]')).toBeVisible()
    await page.keyboard.press('Escape')

    await menu.click()
    await page.getByTestId('menu-history').click()
    await expect(page).toHaveURL(/[?&]history=revisions\b/)
    await expect(page.getByTestId('history-view')).toBeVisible()
  })
})

test.describe('TES-883: paths to content', () => {
  const DRAFTS = `?filter=${encodeURIComponent(JSON.stringify([{ field: 'status', op: '==', value: 'draft' }]))}`
  const recent = (page: Page) => page.getByTestId('content-recent')

  test('a pinned type is at the top; a folder, a page tree and a taxonomy show their recent edits; New makes a document there', async ({ page, api }) => {
    await page.goto(studio('/content'))
    const root = page.getByRole('navigation', { name: 'Content', exact: true })
    await expect(root.getByText('Pinned')).toBeVisible()
    await expect(root.locator('[data-desk-item]').first()).toHaveText('Blog posts')

    await page.goto(studio('/content/collections'))
    await expect(recent(page).getByRole('heading', { name: 'Recently edited in Content collections' })).toBeVisible()
    await expect(recent(page).getByText(/Blog post ·/).first()).toBeVisible()
    await expect(recent(page).getByText(/Guide page ·/)).toHaveCount(0) // another folder's type
    await page.goto(studio('/content/page'))
    await expect(recent(page).getByRole('heading', { name: 'Recently edited in Pages' })).toBeVisible()
    await expect(page.locator('[data-desk-pane][data-folded]')).toHaveCount(1) // the Structure folds beside a tree too
    await page.goto(studio('/content/collections/category'))
    await expect(recent(page).getByTestId('content-recent-row').first()).toBeVisible()

    await page.goto(studio('/content/collections'))
    await recent(page).getByTestId('content-recent-new').click()
    await page.getByRole('menuitem', { name: 'Author' }).click()
    await expect(page).toHaveURL(/\/content\/collections\/author\/[^/?]+$/)
    const id = new URL(page.url()).pathname.split('/').at(-1)!
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ delete: { id: `drafts.${id}` } }] } })
  })

  test('addresses: a short one goes to the folder of the type; a pinned type opens at the root and in its folder', async ({ page }) => {
    await page.goto(studio('/content/category/news'))
    await expect(page).toHaveURL(/\/content\/collections\/category\/news(\?|$)/)
    for (const place of ['/content/post/hello-world', DOC]) {
      await page.goto(studio(place))
      await expect(page.getByTestId('editor-footer')).toBeVisible()
      expect(new URL(page.url()).pathname.endsWith(place)).toBe(true)
      await page.getByTestId('editor-back').click()
      await expect(page).toHaveURL(new RegExp(`${place.replace(/\/[^/]+$/, '')}(\\?|$)`))
      await expect(flex(page).getByTestId('content-list-toolbar')).toBeVisible()
    }
  })

  test('an admin pins a type for everyone and takes it back', async ({ page, api }) => {
    const restore = () => api.patch(`/v1/projects/${PID}`, { data: { settings: { content: { pinned: ['post'] } } } })
    try {
      await page.goto(studio('/content/collections'))
      const row = page.getByRole('navigation', { name: 'Content collections' }).locator('[data-desk-item]').filter({ hasText: 'Authors' })
      await row.hover()
      await page.getByRole('button', { name: 'Actions for Authors' }).click()
      await page.getByRole('menuitem', { name: 'Pin to the top for everyone' }).click()
      const root = page.getByRole('navigation', { name: 'Content', exact: true })
      await expect(root.locator('[data-desk-item]').filter({ hasText: 'Authors' })).toBeVisible()
      await root.locator('[data-desk-item]').filter({ hasText: 'Authors' }).hover()
      await root.getByRole('button', { name: 'Actions for Authors' }).click()
      await page.getByRole('menuitem', { name: 'Unpin from the top for everyone' }).click()
      await expect(root.locator('[data-desk-item]').filter({ hasText: 'Authors' })).toHaveCount(0)
    } finally { await restore() }
  })

  test('list, document and back keep the place, the filter and the selected rows; the back arrow keeps the filter', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 })
    await page.goto(studio(`${LIST}${DRAFTS}`))
    const rows = flex(page).getByTestId('view-row')
    await expect(rows.nth(6)).toBeAttached()
    const pickedId = await rows.nth(5).getAttribute('data-id')
    const openId = await rows.nth(6).getAttribute('data-id')
    await rows.nth(5).hover()
    await rows.nth(5).getByTestId('select-row').click()
    const frame = flex(page).getByTestId('view-table-frame')
    await rows.nth(6).getByRole('link').first().click()
    const pane = page.getByTestId('desk-list')
    await expect(pane.locator(`li[data-id="${openId}"]`)).toBeInViewport()
    await expect(pane.locator(`li[data-id="${pickedId}"]`).getByTestId('row-marked')).toBeVisible()
    await expect(pane.getByTestId('doc-selection-bar')).toBeVisible()
    await expect(pane.locator(`li[data-id="${openId}"]`).getByTestId('row-status')).toContainText('Draft')

    await page.goBack()
    const row = frame.locator(`[data-id="${openId}"]`)
    await expect(row).toBeInViewport()
    await expect(row.getByTestId('view-title-cell')).toBeFocused()
    await expect(frame.locator(`[data-id="${pickedId}"]`)).toHaveAttribute('aria-selected', 'true')

    await row.getByRole('link').first().click()
    await page.getByTestId('editor-back').click()
    await expect(page).toHaveURL(/[?&]filter=/)
    await expect(row).toBeVisible()
  })

  test('J opens the document that took the place of one that left the list', async ({ page, api }) => {
    const mark = uid('Paths ')
    const ids = [1, 2, 3].map((n) => `${mark.toLowerCase().replace(' ', '-')}-${n}`)
    for (const [i, id] of ids.entries()) await createDoc(api, 'author', { name: `${mark} ${i + 1}` }, { id })
    try {
      await page.goto(studio(`/content/collections/author/${ids[1]}?sort=name:asc&filter=${encodeURIComponent(JSON.stringify([{ field: 'status', op: '==', value: 'draft' }, { field: 'name', op: 'match', value: mark }]))}`))
      const pane = page.getByTestId('desk-list')
      await expect(pane.getByTestId('doc-list').locator('li')).toHaveCount(3)
      await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ patch: { id: `drafts.${ids[1]}`, set: { name: 'Elsewhere' } } }] } })
      await expect(pane.locator(`li[data-id="${ids[1]}"]`)).toHaveCount(0)
      await page.keyboard.press('j')
      await expect(page).toHaveURL(new RegExp(`/author/${ids[2]}\\?`))
    } finally { await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: ids.flatMap((id) => [{ delete: { id } }, { delete: { id: `drafts.${id}` } }]) } }) }
  })
})

test('TES-822: the Classic look has the same Content screens; only the style differs', async ({ page }) => {
  await look(page, 'classic')
  await page.goto(studio('/content'))
  await expect(page.getByTestId('content-recent')).toBeVisible()
  await expect(page.locator('html')).not.toHaveAttribute('data-calm')

  await page.goto(studio(LIST))
  await expect(flex(page).getByTestId('content-list-toolbar')).toBeVisible() // the wide list, one toolbar
  await expect(page.getByTestId('doc-list-expand')).toHaveCount(0)

  await page.goto(studio(DOC))
  await expect(page.getByTestId('desk-list').getByTestId('content-list-toolbar')).toBeVisible()
  await expect(page.getByTestId('list-wide-crumb')).toBeVisible()
  await expect(page.getByTestId('open-history')).toHaveCount(0)
  await page.getByTestId('editor-panels-menu').click()
  await expect(page.getByTestId('menu-history')).toBeVisible()
  await expect(page.getByRole('menu').locator('[data-action="document.duplicate"]')).toBeVisible()
  await page.keyboard.press('Escape')
})
