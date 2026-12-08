// TES-482: connected pages. Mentions ("@" menu, chips with the target's live title), backlinks (the section at the end
// of a Notion-style page and the Referenced by popover), block links (?block=<key>) and two-way relations (an inverse
// property with + Add and Remove that patch the source document). Each run creates its own project with a live schema:
// a `wiki` page tree with mentions and a relation to `project`, shown on the project as "Wiki pages". Runs at desktop
// width and at 375 px (the mobile project): the "@" menu and the pickers are bottom sheets there.
import { test, expect, uid, adminApi, type APIRequestContext, editorControl } from '../support/fixtures.ts'
import type { Page, Locator } from '@playwright/test'

const DS = 'production'

const schema = { types: [
  { name: 'project', type: 'document', title: 'Project', editor: { mode: 'document' }, fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
  ] },
  { name: 'wiki', type: 'document', title: 'Wiki page', tree: {}, editor: { mode: 'document', icon: true, mentions: true }, fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'project', type: 'reference', title: 'Project', to: [{ type: 'project' }], inverse: { name: 'wikiPages', title: 'Wiki pages' } },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
  ] },
  // A classic form type with the same relation: the inverse field shows in the normal form too.
  { name: 'author', type: 'document', title: 'Author', fields: [{ name: 'name', type: 'string', title: 'Name' }] },
  { name: 'post', type: 'document', title: 'Post', fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'author', type: 'reference', title: 'Author', to: [{ type: 'author' }], inverse: { name: 'posts', title: 'Posts' } },
  ] },
] }

const block = (key: string, text: string, style = 'normal') => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: key + 's', text, marks: [] }] })
const mentionBlock = (key: string, before: string, ref: string, after: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [
  { _type: 'span', _key: key + 'a', text: before, marks: [] },
  { _type: 'mention', _key: key + 'm', _ref: ref, _weak: true },
  { _type: 'span', _key: key + 'b', text: after, marks: [] },
] })

let PID = ''
let api: APIRequestContext

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Links ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

async function actions(list: unknown[]) {
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: list } })
  expect(r.ok(), await r.text()).toBe(true)
}
async function create(type: string, attributes: Record<string, unknown>) {
  const id = uid(type + '-')
  await actions([{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } }])
  return id
}
const draft = async (id: string) => {
  const r = await api.get(`/p/${PID}/v1/data/doc/${DS}/drafts.${id}`)
  return (await r.json()).documents?.[0] ?? null
}
async function open(page: Page, id: string, type = 'wiki', query = '') {
  await page.goto(`/admin/p/${PID}/${DS}/content/${type}/${id}${query}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const bodyEditor = (page: Page): Locator => page.getByTestId('pt-page-editor').locator('[contenteditable=true]')
/**
 * What the draft holds once the editor's last change is in it. Autosave runs 800 ms after the last change, so the
 * indicator may still say "Saved" for the save before it: read the draft until it has what was just changed.
 */
const until = async <T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
  let last!: T
  await expect.poll(async () => { last = await read(); return ok(last) }, { timeout: 15_000 }).toBe(true)
  return last
}
const mentionsOf = (doc: any) => (doc?.body ?? []).flatMap((b: any) => (b.children ?? []).filter((c: any) => c._type === 'mention'))

test('@ menu: search, pick a page, the chip shows the live title and follows a rename; Escape keeps the text', async ({ page }) => {
  const target = await create('wiki', { title: 'Alt text guide', icon: '📘', body: [block('a1', 'Write alt text for every image.')] })
  const other = await create('wiki', { title: 'Release notes', parent: { _type: 'reference', _ref: target } })
  const home = await create('wiki', { title: 'Home' })
  await open(page, home)
  await bodyEditor(page).click()
  await page.keyboard.type('See @Alt')
  const menu = page.getByTestId('pt-mention-menu')
  await expect(menu).toBeVisible()
  const option = menu.getByTestId('pt-mention-option').filter({ hasText: 'Alt text guide' })
  await expect(option).toBeVisible()
  await expect(option).toContainText('Wiki page')
  await expect(menu.getByTestId('pt-mention-option').filter({ hasText: 'Release notes' })).toHaveCount(0)
  await expect(menu.getByTestId('pt-mention-create')).toContainText('Create page “Alt”')
  await noSideScroll(page)
  // Keyboard only: the first match is selected, Enter inserts it.
  await expect(option).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  const chip = page.getByTestId('pt-mention')
  await expect(chip).toHaveCount(1)
  await expect(chip).toContainText('Alt text guide')
  await expect(chip).toContainText('📘')
  await expect(bodyEditor(page)).not.toContainText('@Alt')
  await saved(page)
  const stored = await until(async () => mentionsOf(await draft(home)), (m) => m.length === 1)
  expect(stored).toHaveLength(1)
  expect(stored[0]).toMatchObject({ _type: 'mention', _ref: target, _weak: true })
  expect(stored[0].title).toBeUndefined()

  // The title is read live: a rename made elsewhere reaches the chip.
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: target, patch: { set: { title: 'Alt text handbook' } } }])
  await expect(chip).toContainText('Alt text handbook', { timeout: 15_000 })

  // Escape closes the menu and keeps what was typed.
  await page.keyboard.type(' and @Rel')
  // A page of a tree shows its parent page (here the renamed one).
  await expect(menu.getByTestId('pt-mention-option').filter({ hasText: 'Release notes' })).toContainText('Alt text handbook › Wiki page')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(bodyEditor(page)).toContainText('and @Rel')
  await expect(page.getByTestId('pt-mention')).toHaveCount(1)

  // The hover card: type and status (pointer devices).
  if ((page.viewportSize()?.width ?? 1000) >= 640) {
    await chip.getByTestId('pt-mention-link').hover()
    const card = page.getByTestId('pt-mention-card')
    await expect(card).toContainText('Wiki page')
    await expect(card).toContainText('Draft')
  }

  // The chip opens its page.
  await saved(page)
  await chip.getByTestId('pt-mention-link').click()
  await expect(page).toHaveURL(new RegExp(`/${target}(\\?|$)`))
  await expect(page.getByTestId('page-title')).toHaveValue('Alt text handbook')
  expect(other).toBeTruthy()
})

test('[[ menu, Create page, and a mention of a deleted page', async ({ page }) => {
  const gone = await create('wiki', { title: 'Short lived' })
  const home = await create('wiki', { title: 'Index', body: [mentionBlock('m1', 'Old: ', gone, ' (kept).')] })
  await actions([{ actionType: 'sanity.action.document.delete', publishedId: gone }])
  await open(page, home)
  const missing = page.getByTestId('pt-mention').first()
  await expect(missing).toContainText('No access or deleted')

  await bodyEditor(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  const name = uid('Fresh page ')
  await page.keyboard.type(`[[${name}`)
  const menu = page.getByTestId('pt-mention-menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByTestId('pt-mention-create')).toContainText(`Create page “${name}”`)
  await page.keyboard.press('Enter')
  const chip = page.getByTestId('pt-mention').filter({ hasText: name })
  await expect(chip).toBeVisible({ timeout: 15_000 })
  await expect(bodyEditor(page)).not.toContainText('[[')
  await saved(page)
  const stored = await until(async () => mentionsOf(await draft(home)), (m) => m.length === 2)
  expect(stored).toHaveLength(2)
  const made = await draft(stored[1]._ref)
  expect(made).toMatchObject({ _type: 'wiki', title: name })
})

test('backlinks: the target lists the page that mentions it, with the snippet; Referenced by shows the same', async ({ page }) => {
  const target = await create('wiki', { title: 'Style guide' })
  const proj = await create('project', { title: 'Apollo' })
  const source = await create('wiki', { title: 'Onboarding', icon: '🧭', project: { _type: 'reference', _ref: proj }, body: [block('s0', 'Welcome.'), mentionBlock('s1', 'Before you write, read ', target, ' carefully.')] })
  await open(page, target)
  const section = page.getByTestId('backlinks')
  await expect(section).toBeVisible()
  await expect(section.getByTestId('backlinks-count')).toHaveText('1 backlink')
  const row = section.getByTestId('backlink-row')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Onboarding')
  await expect(row.getByTestId('backlink-snippet')).toContainText('Before you write, read @Style guide carefully.')
  await expect(row.locator('mark')).toHaveText('@Style guide')
  await noSideScroll(page)

  // Collapsed and expanded with the keyboard; the choice is kept in the browser.
  const toggle = section.getByTestId('backlinks-toggle')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(row).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('backlinks-toggle')).toHaveAttribute('aria-expanded', 'false')
  await page.getByTestId('backlinks-toggle').click()
  await expect(page.getByTestId('backlink-row')).toHaveCount(1)

  // Referenced by (every type): the project lists the wiki page with the property that points to it.
  await open(page, proj, 'project')
  await editorControl(page, 'links')
  const pop = page.getByTestId('referenced-by-popover')
  await expect(pop.getByTestId('backlink-row')).toContainText('Onboarding')
  await expect(pop.getByTestId('backlink-via')).toContainText('Project')
  await page.keyboard.press('Escape')

  // The backlink opens the linking page at the block that holds the mention.
  await open(page, target)
  await page.getByTestId('backlink-row').click()
  await expect(page).toHaveURL(new RegExp(`/${source}\\?block=s1`))
  await expect(page.locator('[data-block-key="s1"]')).toHaveAttribute('data-block-highlight', '')
})

test('block links: Copy link to block, and the link scrolls to the block and highlights it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const blocks = [...Array.from({ length: 40 }, (_, i) => block(`p${i}`, `Paragraph ${i + 1}. Lorem ipsum dolor sit amet, consectetur adipiscing elit.`)), block('deep', 'The deep block that gets linked.')]
  const id = await create('wiki', { title: 'Long page', body: blocks })
  await open(page, id)
  const target = page.locator('[data-block-key="deep"]')
  await target.scrollIntoViewIfNeeded()
  await target.click()
  await page.getByTestId('pt-handle-grip').click() // the menu of the block with the caret
  await page.getByRole('menuitem', { name: 'Copy link to block' }).click()
  await expect(page.getByText('Link to the block copied')).toBeVisible()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toMatch(new RegExp(`/admin/p/${PID}/${DS}/content/wiki/${id}\\?block=deep$`))

  await page.goto(url)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  const linked = page.locator('[data-block-key="deep"]')
  await expect(linked).toHaveAttribute('data-block-highlight', '')
  await expect(linked).toBeInViewport()
  await noSideScroll(page)
})

test('inverse relation: + Add on the target sets the reference on the source; Remove clears it', async ({ page }) => {
  const proj = await create('project', { title: 'Gemini' })
  const wiki = await create('wiki', { title: 'Launch checklist' })
  await create('wiki', { title: 'Another page' })
  await open(page, proj, 'project')
  const row = page.getByTestId('property-wikiPages')
  await expect(row).toBeVisible()
  await expect(row).toContainText('Wiki pages')
  await row.getByTestId('inverse-add').click()
  await page.getByTestId('inverse-option').filter({ hasText: 'Launch checklist' }).click()
  await expect(row.getByTestId('ref-chip')).toContainText('Launch checklist')
  await expect.poll(async () => (await draft(wiki))?.project?._ref).toBe(proj)
  await noSideScroll(page)

  // The project's table view shows the relation as a column of chips.
  await page.goto(`/admin/p/${PID}/${DS}/content/project`)
  const tableRow = page.getByTestId('view-row').filter({ hasText: 'Gemini' })
  await expect(tableRow.getByTestId('ref-chip')).toContainText('Launch checklist')

  // The source shows the relation in its own property.
  await open(page, wiki)
  await expect(page.getByTestId('property-project').getByTestId('ref-chip')).toContainText('Gemini')

  // Remove from the target's side.
  await open(page, proj, 'project')
  await page.getByTestId('property-wikiPages').getByTestId('inverse-remove').click()
  await expect(page.getByTestId('property-wikiPages').getByTestId('ref-chip')).toHaveCount(0)
  await expect.poll(async () => (await draft(wiki))?.project).toBeUndefined()
})

test('a form-mode type shows its inverse field in the normal form', async ({ page }) => {
  const author = await create('author', { name: 'Ada Lovelace' })
  await create('post', { title: 'Notes on the engine', author: { _type: 'reference', _ref: author } })
  const loose = await create('post', { title: 'Unassigned post' })
  await open(page, author, 'author')
  const field = page.locator('[data-path="posts"]')
  await expect(field).toContainText('Posts')
  await expect(field.getByTestId('ref-chip')).toHaveText(/Notes on the engine/)
  await field.getByTestId('inverse-add').click()
  await page.getByTestId('inverse-option').filter({ hasText: 'Unassigned post' }).click()
  await expect(field.getByTestId('ref-chip')).toHaveCount(2)
  await expect.poll(async () => (await draft(loose))?.author?._ref).toBe(author)
  await noSideScroll(page)
})

const linksOf = (doc: any) => (doc?.body ?? []).flatMap((b: any) => (b.markDefs ?? []).filter((d: any) => d._type === 'link'))
/** Select the whole text of the body (one paragraph in these tests); the floating toolbar shows once the editor has the selection. */
async function selectBody(page: Page) {
  await bodyEditor(page).click()
  await page.keyboard.press('ControlOrMeta+A')
  await expect(page.getByTestId('pt-selection-toolbar')).toBeVisible()
}

test('internal links: the Page tab, a pasted Studio URL and [[ on a selection link the selected text', async ({ page }) => {
  const target = await create('wiki', { title: 'Editorial calendar', body: [block('c1', 'Dates.')] })
  const picked = await create('wiki', { title: 'One', body: [block('t1', 'see the calendar')] })
  await open(page, picked)
  await selectBody(page)
  await page.getByTestId('pt-selection-toolbar').getByRole('button', { name: 'Add link' }).click() // a page formats from the card on the selection
  const pop = page.getByTestId('pt-link-popover')
  await expect(pop.getByRole('tab', { name: 'URL' })).toBeVisible()
  await pop.getByRole('tab', { name: 'Page' }).click()
  await pop.getByPlaceholder(/^Search/).fill('Editorial')
  await pop.getByTestId('pt-page-option').filter({ hasText: 'Editorial calendar' }).click()
  const link = page.getByTestId('pt-internal-link')
  await expect(link).toHaveText('see the calendar')
  await expect(link).toHaveAttribute('title', /Page: Editorial calendar/)
  await saved(page)
  expect(await until(async () => linksOf(await draft(picked)), (l) => l.length === 1)).toEqual([expect.objectContaining({ _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: target, _weak: true } })])
  await noSideScroll(page)

  // Pasting a Studio document URL over a selection links it (with its block).
  const pasted = await create('wiki', { title: 'Two', body: [block('t2', 'the dates are here')] })
  await open(page, pasted)
  await selectBody(page)
  await bodyEditor(page).evaluate((el, url) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', url)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, `${new URL(page.url()).origin}/admin/p/${PID}/${DS}/content/wiki/${target}?block=c1`)
  await expect(page.getByTestId('pt-internal-link')).toHaveText('the dates are here')
  await saved(page)
  expect(await until(async () => linksOf(await draft(pasted)), (l) => l.length === 1)).toEqual([expect.objectContaining({ kind: 'internal', block: 'c1', reference: { _type: 'reference', _ref: target, _weak: true } })])

  // "[[" on a selection opens the page list.
  const typed = await create('wiki', { title: 'Three', body: [block('t3', 'plan')] })
  await open(page, typed)
  await selectBody(page)
  await page.keyboard.type('[[')
  const dialog = page.getByTestId('pt-link-page-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByPlaceholder(/^Search/).fill('Editorial')
  await dialog.getByTestId('pt-page-option').filter({ hasText: 'Editorial calendar' }).click()
  await expect(page.getByTestId('pt-internal-link')).toHaveText('plan')
  await saved(page)
  expect(await until(async () => linksOf(await draft(typed)), (l) => l.length === 1)).toEqual([expect.objectContaining({ kind: 'internal', reference: { _type: 'reference', _ref: target, _weak: true } })])
})

