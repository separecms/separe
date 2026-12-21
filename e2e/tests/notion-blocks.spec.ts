// TES-722: Notion's basic blocks and the block handle in the body of a Notion-style page. Each run creates its own
// project with a live schema: a private `wiki` page tree whose body holds text (to-do lists included), the media blocks
// and the divider, callout, toggle and table of contents blocks, with mentions of wiki pages. Runs at desktop width and
// at 375 px (the mobile project): there the handle sits inside the text's edge and the page never scrolls sideways.
// TES-723: toggle headings, columns, the block equation (KaTeX, loaded lazily), the button, the breadcrumb and pasting
// HTML with images (one from the clipboard's data, one the server's guard refuses).
import { test, expect, uid, adminApi, type APIRequestContext } from '../support/fixtures.ts'
import { png } from '../support/png.ts'
import type { Page } from '@playwright/test'

const DS = 'production'
const schema = { types: [
  { name: 'wiki', type: 'document', title: 'Wiki page', visibility: 'private', tree: {}, editor: { mode: 'document', icon: true, mentions: true }, fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'body', type: 'array', title: 'Body', of: [
      { type: 'block' }, { type: 'image' }, { type: 'gallery' }, { type: 'video', options: { external: true } }, { type: 'audio' }, { type: 'file' },
      { type: 'callout' }, { type: 'divider' }, { type: 'toggle' }, { type: 'tableOfContents' },
      { type: 'columns' }, { type: 'equation' }, { type: 'button' }, { type: 'breadcrumb' }, // TES-723
    ] },
  ] },
] }
const block = (key: string, text: string, style = 'normal', extra: Record<string, unknown> = {}) => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: key + 's', text, marks: [] }], ...extra })

let PID = ''
let api: APIRequestContext
let IMAGE = ''

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Blocks ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
  // An image already in the media library, to choose from the slash menu.
  const up = await api.post(`/p/${PID}/v1/assets/images/${DS}?filename=library-photo.png`, { data: png(64, 48), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBe(true)
  IMAGE = (await up.json()).document._id
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

async function newPage(attributes: Record<string, unknown>) {
  const id = uid('wiki-')
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'wiki', ...attributes } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  return id
}
const draft = async (id: string) => (await (await api.get(`/p/${PID}/v1/data/doc/${DS}/drafts.${id}`)).json()).documents?.[0] ?? null
const body = async (id: string) => ((await draft(id))?.body ?? []) as any[]
async function open(page: Page, id: string) {
  await page.goto(`/admin/p/${PID}/${DS}/content/wiki/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
const editor = (page: Page) => page.getByTestId('pt-page-editor').locator('[contenteditable=true]').first()
const menu = (page: Page) => page.getByTestId('pt-slash-menu')
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1000) < 640
/** The caret on a new line at the end of the body. */
async function endLine(page: Page) {
  const last = editor(page).locator('[data-slot="pt-block"]').last()
  // A click at the end of the block's last line: the End key does not move the caret on every platform, and a click in
  // the middle of a phone's short line would split it ("des" / "k.").
  const box = (await last.boundingBox())!
  await last.click({ position: { x: box.width - 2, y: box.height - 4 } })
  await page.keyboard.press('End')
  // Enter splits the line where the editor's caret is: wait until it is at the end.
  await expect.poll(() => last.evaluate((el) => {
    const s = getSelection()
    if (!s?.focusNode || !el.contains(s.focusNode)) return true // a block without text (a divider, a table of contents): selected whole
    const r = document.createRange()
    r.selectNodeContents(el)
    r.setStart(s.focusNode, s.focusOffset)
    return r.toString().trim() === ''
  })).toBe(true)
  await page.waitForTimeout(50)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250) // the editor takes the caret from the browser's selectionchange
}
/** "/" and a word on the current line, then the first match. */
async function slash(page: Page, word: string, option: RegExp) {
  await page.keyboard.type('/')
  await expect(menu(page)).toBeVisible()
  await page.keyboard.type(word)
  await expect(menu(page).getByRole('option').first()).toContainText(option)
  await page.keyboard.press('Enter')
  await expect(menu(page)).toBeHidden()
}

test('to-do lists: "[]" starts one, the box and ⌘↵ tick it, Enter continues it unticked', async ({ page }) => {
  const id = await newPage({ title: 'Checklist', body: [block('p1', 'Launch day.')] })
  await open(page, id)
  await endLine(page)
  await page.keyboard.type('[] Book the room')
  const items = editor(page).locator('[data-list-item="todo"]')
  await expect(items).toHaveCount(1)
  await expect(items.first()).toHaveText('Book the room')
  // Enter: the next item, not done.
  await page.keyboard.press('Enter')
  await page.keyboard.type('Send the invite')
  await expect(items).toHaveCount(2)
  // A click on the box ticks the item; the text reads as done.
  await items.first().getByTestId('pt-todo-check').click()
  await expect(items.first().getByTestId('pt-todo-check')).toHaveAttribute('aria-checked', 'true')
  await expect(items.first()).toHaveAttribute('data-checked', '')
  // ⌘↵ in the item with the caret ticks it too (and does not open writing mode).
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(items.nth(1).getByTestId('pt-todo-check')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('writing-mode')).toHaveCount(0)
  // Enter after a done item: the new one is not done.
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Water the plants')
  await expect(items.nth(2).getByTestId('pt-todo-check')).toHaveAttribute('aria-checked', 'false')
  // The slash menu has it in Notion's place, with its shortcut.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter') // an empty item ends the list
  await page.keyboard.type('/')
  await expect(menu(page).getByRole('group', { name: 'Basic blocks' }).getByRole('option').nth(0)).toContainText('Text')
  await expect(menu(page).getByRole('option', { name: /To-do list/ })).toContainText('[]')
  await page.keyboard.press('Escape')
  await saved(page)
  const stored = (await body(id)).filter((b) => b.listItem === 'todo')
  expect(stored.map((b) => [b.children[0].text, b.checked === true])).toEqual([['Book the room', true], ['Send the invite', true], ['Water the plants', false]])
  await noSideScroll(page)
})

test('divider, callout, toggle and a live table of contents', async ({ page }) => {
  const id = await newPage({ title: 'Handbook', body: [block('h1', 'Arrival', 'h2'), block('p1', 'Badges are at the desk.')] })
  await open(page, id)
  // "---" is a divider.
  await endLine(page)
  await page.keyboard.type('---')
  await expect(editor(page).getByTestId('pt-divider-preview')).toHaveCount(1)

  // A callout: its text is written in place, its tone picked from its icon.
  await endLine(page)
  await slash(page, 'callout', /Callout/)
  await expect(page.getByTestId('pt-block-sheet')).toHaveCount(0)
  const callout = editor(page).getByTestId('pt-callout-preview')
  await expect(callout.getByTestId('pt-callout-text')).toBeFocused()
  await page.keyboard.type('Bring an ID.')
  await callout.getByTestId('pt-callout-tone').click()
  await page.getByRole('menuitemradio', { name: 'Warning' }).click()
  await expect(callout).toHaveAttribute('data-tone', 'warning')

  // A toggle: its title in place; its content in the panel; it opens to show it.
  await endLine(page)
  await slash(page, 'toggle', /Toggle/)
  const toggle = editor(page).getByTestId('pt-toggle-preview')
  await expect(toggle.getByTestId('pt-toggle-title')).toBeFocused()
  await page.keyboard.type('Parking')
  await toggle.getByTestId('pt-toggle-open').click()
  await expect(toggle.getByTestId('pt-toggle-body')).toContainText('Empty toggle')
  await toggle.getByTestId('pt-toggle-edit').click()
  const sheet = page.getByTestId('pt-block-sheet')
  await sheet.locator('[contenteditable=true]').click()
  await page.keyboard.type('Level -2, any free spot.')
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(toggle.getByTestId('pt-toggle-body')).toContainText('Level -2, any free spot.')

  // A table of contents lists the headings as they are written; an entry scrolls to its heading.
  await endLine(page)
  await slash(page, 'contents', /Table of contents/)
  const toc = editor(page).getByTestId('pt-toc-preview')
  await expect(toc.getByTestId('pt-toc-entry')).toHaveText(['Arrival'])
  await endLine(page)
  await page.keyboard.type('## Leaving')
  await expect(toc.getByTestId('pt-toc-entry')).toHaveText(['Arrival', 'Leaving'])
  await toc.getByTestId('pt-toc-entry').first().click()
  await expect(editor(page).locator('[data-block-key="h1"]')).toBeInViewport()

  await saved(page)
  const stored = await body(id)
  expect(stored.find((b) => b._type === 'divider')).toBeTruthy()
  expect(stored.find((b) => b._type === 'callout')).toMatchObject({ tone: 'warning', text: 'Bring an ID.' })
  const t = stored.find((b) => b._type === 'toggle')
  expect(t.title).toBe('Parking')
  expect(t.body[0].children[0].text).toBe('Level -2, any free spot.')
  expect(stored.find((b) => b._type === 'tableOfContents')).toBeTruthy()
  await noSideScroll(page)
})

test('the block handle: "+" opens the slash menu below, the grip menu turns, moves, duplicates and deletes, the grip drags', async ({ page }) => {
  const id = await newPage({ title: 'Order', body: [block('a', 'Alpha'), block('b', 'Bravo'), block('c', 'Charlie')] })
  await open(page, id)
  const handle = page.getByTestId('pt-block-handle')
  const show = async (key: string) => {
    const el = editor(page).locator(`[data-block-key="${key}"]`)
    await expect(page.getByTestId('pt-handle-menu')).toHaveCount(0) // a closing menu is not clicked through
    if (isPhone(page)) { await el.click(); await page.keyboard.press('End') } else await el.hover()
    await expect(handle).toHaveAttribute('data-key', key)
  }
  // "+" adds a line below the block with the slash menu open on it.
  await show('a')
  if (isPhone(page)) await expect(handle).toHaveAttribute('data-inside', 'true')
  await handle.getByTestId('pt-handle-plus').click()
  await expect(menu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Backspace') // the "/"
  await page.keyboard.press('Backspace') // the new line
  await expect(editor(page).locator('[data-slot="pt-block"]')).toHaveCount(3)

  // The grip's menu: Turn into, Move down, Duplicate, Delete.
  await show('a')
  await handle.getByTestId('pt-handle-grip').click()
  const gm = page.getByTestId('pt-handle-menu')
  await gm.getByRole('menuitem', { name: 'Turn into' }).click()
  await page.getByTestId('pt-handle-turn-into').getByRole('menuitem', { name: 'Heading 2', exact: true }).click()
  await expect(editor(page).locator('[data-block-key="a"]')).toHaveAttribute('data-style', 'h2')
  await show('a')
  await handle.getByTestId('pt-handle-grip').click()
  await gm.getByRole('menuitem', { name: /Move down/ }).click()
  await expect.poll(async () => (await editor(page).locator('[data-slot="pt-block"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-block-key'))))).toEqual(['b', 'a', 'c'])
  await show('c')
  await handle.getByTestId('pt-handle-grip').click()
  await gm.getByRole('menuitem', { name: /Duplicate/ }).click()
  await expect(editor(page).locator('[data-slot="pt-block"]')).toHaveCount(4)
  await expect(editor(page).locator('[data-slot="pt-block"]').last()).toHaveText('Charlie')
  await show('c')
  await handle.getByTestId('pt-handle-grip').click()
  await gm.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(editor(page).locator('[data-slot="pt-block"]')).toHaveCount(3)

  // The keyboard: ⌘/ opens the menu of the block with the caret; ⌘⇧↑ moves it up.
  await expect(gm).toHaveCount(0)
  // The editor puts the caret back after the menu closes; a tap right then (on a busy machine, later) loses to it.
  await expect(async () => {
    await editor(page).locator('[data-block-key="a"]').click()
    await expect(page.getByTestId('pt-block-handle')).toHaveAttribute('data-caret', 'a', { timeout: 1000 }) // the editor's caret is in the heading
  }).toPass({ timeout: 10_000 })
  await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
  await expect.poll(async () => (await editor(page).locator('[data-slot="pt-block"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-block-key'))))[0]).toBe('a')
  // The moved block gets the caret back a moment later; a key pressed before that (on a busy machine) reaches no block.
  await expect(async () => {
    if (!(await gm.isVisible())) await page.keyboard.press('ControlOrMeta+/')
    await expect(gm).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 10_000 })
  await page.keyboard.press('Escape')
  await expect(gm).toBeHidden()

  // Dragging the grip moves the block; a line shows where it lands.
  if (!isPhone(page)) {
    const order = () => editor(page).locator('[data-slot="pt-block"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-block-key')))
    const before = await order()
    const first = before[0]!
    const last = editor(page).locator(`[data-block-key="${before[before.length - 1]}"]`)
    await show(first)
    const grip = handle.getByTestId('pt-handle-grip')
    const g = (await grip.boundingBox())!
    const l = (await last.boundingBox())!
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2)
    await page.mouse.down()
    await page.mouse.move(g.x + 20, l.y + l.height - 2, { steps: 8 })
    await expect(page.getByTestId('pt-drop-line')).toBeVisible()
    await page.mouse.up()
    await expect.poll(order).toEqual([...before.slice(1), first])
  }
  await saved(page)
  await noSideScroll(page)
})

test('media through the chooser: a library image from "/image", a file attached privately, a cancelled choice adds nothing', async ({ page }) => {
  const id = await newPage({ title: 'Media', body: [block('p1', 'Files for the launch.')] })
  await open(page, id)
  // Cancelled: no empty block.
  await endLine(page)
  await slash(page, 'image', /Image/)
  const chooser = page.getByTestId('pt-media-chooser')
  await expect(chooser).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(chooser).toBeHidden()
  await expect(editor(page).locator('[data-pt-block="object"]')).toHaveCount(0)

  // "/image", Choose from library, the image: the block is there with it.
  await slash(page, 'image', /Image/)
  await chooser.getByTestId('pt-media-library').click()
  const picker = page.getByRole('dialog', { name: 'Select an image' })
  await picker.locator(`[data-asset-id="${IMAGE}"]`).click()
  await expect(editor(page).locator('[data-pt-type="image"]')).toHaveCount(1)

  // "/file", Upload: the file block shows its name, kind and size; a private page's upload is a private file.
  await endLine(page)
  await slash(page, 'file', /File/)
  await chooser.getByTestId('pt-media-file-input').setInputFiles({ name: 'agenda.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% e2e agenda\n%%EOF\n') })
  const file = editor(page).getByTestId('pt-file-preview')
  await expect(file).toContainText('agenda.pdf')
  await expect(file.getByTestId('pt-file-meta')).toContainText('PDF')
  await saved(page)
  await expect.poll(async () => (await body(id)).find((b) => b._type === 'image')?.asset?._ref, { timeout: 15_000 }).toBe(IMAGE)
  await expect.poll(async () => (await body(id)).find((b) => b._type === 'file')?.asset?._ref, { timeout: 15_000 }).toMatch(/^private-file-/)
  await noSideScroll(page)
})

test('"Page" adds a child page and mentions it; "Link to page" opens the page picker', async ({ page }) => {
  const id = await newPage({ title: 'Parent', body: [block('p1', 'Sub pages:')] })
  await open(page, id)
  await endLine(page)
  await slash(page, 'page', /^Page/)
  const chip = editor(page).getByTestId('pt-mention').first()
  await expect(chip).toBeVisible({ timeout: 15_000 })
  await saved(page)
  const ref = (await body(id)).flatMap((b) => b.children ?? []).find((c: any) => c._type === 'mention')?._ref
  expect(ref).toBeTruthy()
  const child = (await (await api.get(`/p/${PID}/v1/data/doc/${DS}/drafts.${ref}`)).json()).documents?.[0]
  expect(child?.parent?._ref).toBe(id)

  await endLine(page)
  await slash(page, 'link', /Link to page/)
  await expect(page.getByTestId('pt-mention-menu')).toBeVisible()
  await page.keyboard.press('Escape')
})

/** "/" and a word on the current line, then the option with that name (another item may match the word first). */
async function pick(page: Page, word: string, name: RegExp) {
  await page.keyboard.type('/')
  await expect(menu(page)).toBeVisible()
  await page.keyboard.type(word)
  await menu(page).getByRole('option', { name }).first().click()
  await expect(menu(page)).toBeHidden()
}

test('toggle headings: closed when the page opens, the chevron and ⌘↵ fold the section, "/Toggle heading 2" makes one', async ({ page }) => {
  const id = await newPage({ title: 'Visitors', body: [
    block('h1', 'Arrival', 'h2', { toggle: true }), block('p1', 'Badges are at the desk.'),
    block('h2', 'Leaving', 'h2'), block('p2', 'Return the badge.'),
  ] })
  await open(page, id)
  const ed = editor(page)
  const chevron = ed.locator('[data-block-key="h1"]').getByTestId('pt-heading-toggle')
  // Closed at load: the section's text is hidden up to the next heading of the same level.
  await expect(chevron).toHaveAttribute('aria-expanded', 'false')
  await expect(ed.locator('[data-block-key="p1"]')).toBeHidden()
  await expect(ed.locator('[data-block-key="p2"]')).toBeVisible()
  await chevron.click()
  await expect(chevron).toHaveAttribute('aria-expanded', 'true')
  await expect(ed.locator('[data-block-key="p1"]')).toBeVisible()

  // A new toggle heading from the slash menu starts open; ⌘↵ in it closes its section.
  await endLine(page)
  await pick(page, 'toggle', /Toggle heading 2/)
  await page.keyboard.type('Questions')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Ask at the desk.')
  const heading = ed.locator('[data-toggle-heading]').filter({ hasText: 'Questions' })
  await expect(heading).toHaveAttribute('data-style', 'h2')
  const answer = ed.locator('[data-slot="pt-block"]').filter({ hasText: 'Ask at the desk.' })
  await expect(answer).toBeVisible()
  // The caret in the heading (the editor takes it from the browser's selection a moment after the click).
  const headingKey = (await heading.getAttribute('data-block-key'))!
  await expect(async () => {
    await heading.click()
    await page.keyboard.press('End')
    await expect(page.getByTestId('pt-block-handle')).toHaveAttribute('data-caret', headingKey, { timeout: 1000 })
  }).toPass({ timeout: 10_000 })
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(answer).toBeHidden()
  await expect(heading.getByTestId('pt-heading-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('writing-mode')).toHaveCount(0)
  await saved(page)
  const stored = await body(id)
  expect(stored.find((b) => b.children?.[0]?.text === 'Questions')).toMatchObject({ style: 'h2', toggle: true })
  expect(stored.find((b) => b._key === 'h2')?.toggle).toBeUndefined()
  await noSideScroll(page)
})

test('columns, a block equation, a button and a breadcrumb: panels, previews and stored values', async ({ page }) => {
  const parent = await newPage({ title: 'Office', body: [block('p0', 'All about the office.')] })
  const id = await newPage({ title: 'Layout', parent: { _type: 'reference', _ref: parent }, body: [block('p1', 'The layout blocks.')] })
  await open(page, id)
  const ed = editor(page)
  const sheet = page.getByTestId('pt-block-sheet')

  // Breadcrumb: the page's place in its tree; nothing to set.
  await endLine(page)
  await pick(page, 'breadcrumb', /Breadcrumb/)
  const crumbs = ed.getByTestId('pt-breadcrumb-preview')
  await expect(crumbs.getByRole('listitem')).toHaveText([/Office/, 'Layout'])
  await expect(sheet).toHaveCount(0)

  // Columns: the panel sets the count and each column's text; the preview shows them.
  await endLine(page)
  await pick(page, 'columns', /^Columns/)
  await expect(sheet.getByTestId('columns-input')).toBeVisible()
  await sheet.getByRole('radio', { name: '3 columns' }).click()
  const colEditors = sheet.getByTestId('columns-input').locator('[contenteditable=true]')
  await expect(colEditors).toHaveCount(3)
  for (const [i, text] of ['Draft', 'Review', 'Published'].entries()) {
    await colEditors.nth(i).click()
    await page.keyboard.type(text)
  }
  await sheet.getByRole('button', { name: 'Done' }).click()
  const cols = ed.getByTestId('pt-columns-preview')
  await expect(cols).toHaveAttribute('data-columns', '3')
  await expect(cols.getByTestId('pt-column')).toHaveText(['Draft', 'Review', 'Published'])

  // Equation: the panel previews the TeX as it is typed (KaTeX, loaded on first use) and names an error.
  await endLine(page)
  await pick(page, 'equation', /Block equation/)
  const latex = sheet.getByTestId('equation-latex')
  await latex.click() // the panel has settled (on a phone it slides in)
  await latex.fill('\\frac{a}{')
  await expect(latex).toHaveValue('\\frac{a}{')
  await expect(sheet.getByTestId('pt-equation-error')).toBeVisible()
  await latex.fill('E = mc^2')
  await expect(sheet.getByTestId('pt-equation-math').locator('math')).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(ed.getByTestId('pt-equation-preview').locator('math')).toHaveCount(1)

  // Button: label, a URL and the outline style; the block shows where it goes.
  await endLine(page)
  await pick(page, 'button', /^Button/)
  await sheet.getByTestId('button-label').fill('Book a desk')
  await sheet.getByRole('radiogroup', { name: 'Link type' }).getByRole('radio', { name: 'URL' }).click()
  await sheet.getByRole('textbox', { name: 'URL' }).fill('https://example.com/desks')
  await sheet.getByRole('radio', { name: 'Outline' }).click()
  await sheet.getByRole('button', { name: 'Done' }).click()
  const button = ed.getByTestId('pt-button-preview')
  await expect(button).toHaveAttribute('data-style', 'outline')
  await expect(button).toContainText('Book a desk')
  await expect(button).toContainText('https://example.com/desks')

  await saved(page)
  await expect.poll(async () => (await body(id)).find((b) => b._type === 'button')?.style, { timeout: 15_000 }).toBe('outline')
  const stored = await body(id)
  expect(stored.find((b) => b._type === 'breadcrumb')).toBeTruthy()
  const c = stored.find((b) => b._type === 'columns')
  expect(c.columns.map((col: any) => col.body[0].children[0].text)).toEqual(['Draft', 'Review', 'Published'])
  expect(stored.find((b) => b._type === 'equation')).toMatchObject({ latex: 'E = mc^2' })
  expect(stored.find((b) => b._type === 'button')).toMatchObject({ label: 'Book a desk', link: { kind: 'external', href: 'https://example.com/desks' } })
  await noSideScroll(page)
})

test('pasting HTML with images: clipboard data is uploaded, a refused address leaves a notice, the text arrives at once', async ({ page }) => {
  const id = await newPage({ title: 'Pasted', body: [block('p1', 'From the web:')] })
  await open(page, id)
  const ed = editor(page)
  await ed.locator('[data-block-key="p1"]').click()
  await page.keyboard.press('End')
  await page.waitForTimeout(300) // the editor has taken the caret (a synthetic paste right after a click can beat it)
  const html = `<h2>Parking</h2><p>Level -2.</p><img src="data:image/png;base64,${png(40, 30).toString('base64')}" alt="The garage"><p>Bikes go by the door.</p><img src="http://127.0.0.1:9/bike.png" alt="Bike rack"><p>The end.</p>`
  await ed.locator('[data-block-key="p1"]').evaluate((el, h) => {
    const dt = new DataTransfer()
    dt.setData('text/html', h)
    dt.setData('text/plain', 'Parking')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, html)
  // The text is there at once, with an image block where each image stood.
  await expect(ed.locator('[data-slot="pt-block"]').filter({ hasText: 'Bikes go by the door.' })).toBeVisible()
  await expect(ed.locator('[data-pt-type="image"]')).toHaveCount(2)
  // The clipboard's image is uploaded; the loopback address is refused with a reason and a way to choose another.
  await expect(ed.locator('[data-pt-type="image"]').first().getByTestId('pt-image-preview')).toBeVisible({ timeout: 15_000 })
  const failed = ed.locator('[data-testid="pt-pasted-image"][data-state="failed"]')
  await expect(failed).toHaveCount(1, { timeout: 15_000 })
  await expect(failed.getByTestId('pt-pasted-image-reason')).not.toBeEmpty()
  await expect(failed.getByRole('button', { name: 'Choose image' })).toBeVisible()
  await saved(page)
  await expect.poll(async () => (await body(id)).filter((b) => b._type === 'image').map((b) => !!b.asset?._ref), { timeout: 15_000 }).toEqual([true, false])
  const stored = await body(id)
  const at = (text: string) => stored.findIndex((b) => b.children?.some((c: any) => c.text === text))
  const images = stored.flatMap((b, i) => b._type === 'image' ? [i] : [])
  expect(images[0]).toBeGreaterThan(at('Level -2.'))
  expect(images[0]).toBeLessThan(at('Bikes go by the door.'))
  expect(images[1]).toBeGreaterThan(at('Bikes go by the door.'))
  expect(stored[images[0]].alt).toBe('The garage')
  await noSideScroll(page)
})
