// TES-785, TES-786: the palette that knows the screen, and the one shortcut registry. On an open document ⌘K lists its
// actions first and runs them (Publish); with rows selected it lists the selection bar's actions (a bulk dialog opens);
// a viewer is offered no Publish; `?` opens the shortcuts sheet; J / K move through the document list and G then C goes
// to Content; single keys do nothing while typing; ⌘J opens and closes the assistant. Each worker works in a project
// of its own (desktop and phone).
import { test, expect, uid, adminApi, seeded, ASSISTANT_OPEN, withInstanceLlm, type APIRequestContext } from '../support/fixtures.ts'
import type { Browser, Page } from '@playwright/test'

const PASSWORD = 'e2e-Palette-Passw0rd!'
const SCHEMA = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] }
let api: APIRequestContext
let PID = ''
let viewerEmail = ''

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Palette ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  const deploy = await api.post(`/v1/projects/${PID}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const m = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [
    { createOrReplace: { _id: 'alpha', _type: 'post', title: 'Alpha post' } },
    { createOrReplace: { _id: 'drafts.alpha', _type: 'post', title: 'Alpha post edited' } },
    { createOrReplace: { _id: 'drafts.beta', _type: 'post', title: 'Beta post' } },
    { createOrReplace: { _id: 'drafts.gamma', _type: 'post', title: 'Gamma post' } },
  ] } })
  expect(m.ok(), await m.text()).toBe(true)
  viewerEmail = `${uid('viewer-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email: viewerEmail, name: 'Vera Viewer', password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  const mem = await api.post(`/v1/projects/${PID}/members`, { data: { email: viewerEmail, role: 'viewer' } })
  expect(mem.status(), await mem.text()).toBeLessThan(300)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

const at = (path = '') => `/admin/p/${PID}/production${path}`
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
async function openPalette(page: Page) {
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  return palette
}
async function openEditor(page: Page, id: string) {
  await page.goto(at(`/content/post/${id}`))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
/** TES-822: a type's list opens wide on desktop (a table), below 1024 px it is the list pane. */
const wideList = (page: Page) => (page.viewportSize()?.width ?? 1440) >= 1024
const listRows = (page: Page) => (wideList(page) ? page.getByTestId('view-table').getByTestId('view-row') : page.getByTestId('doc-list').getByRole('link'))
const actionsOf = (group: ReturnType<Page['locator']>) => group.locator('[cmdk-item]').evaluateAll((els) => els.map((el) => el.getAttribute('data-action')))

test('⌘K on an open document lists its actions first; Publish runs from the palette', async ({ page }) => {
  await openEditor(page, 'alpha')
  const palette = await openPalette(page)
  const first = palette.locator('[cmdk-group]').first()
  await expect(first).toHaveAttribute('data-testid', 'palette-context')
  await expect(first.locator('[cmdk-group-heading]')).toHaveText('Alpha post edited')
  const actions = await actionsOf(first)
  expect(actions[0]).toBe('document.publish')
  expect(actions).toEqual(expect.arrayContaining(['document.addToRelease', 'document.copyLink']))
  expect(actions.length).toBeLessThanOrEqual(8)
  await noSideScroll(page)
  // Typing finds the others, still first.
  await palette.locator('[cmdk-input]').fill('duplicate')
  await expect(palette.locator('[cmdk-item]').first()).toHaveAttribute('data-action', 'document.duplicate')
  // Publish: the first row; ↵ closes the palette and publishes.
  await palette.locator('[cmdk-input]').fill('publish')
  await expect(palette.locator('[cmdk-item]').first()).toHaveAttribute('data-action', 'document.publish')
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
  await expect.poll(async () => {
    const r = await api.post(`/p/${PID}/v1/data/query/production`, { data: { query: '*[_id == "alpha"][0].title', perspective: 'raw' } })
    return (await r.json()).result
  }).toBe('Alpha post edited')
  // Nothing left to publish: the palette offers no Publish.
  const again = await openPalette(page)
  await expect(again.getByTestId('palette-context').first()).toBeVisible()
  await expect(again.locator('[data-action="document.publish"]')).toHaveCount(0)
  // → previews a found document beside the list (from 1024 px), ← closes it; narrower, → does nothing.
  await again.locator('[cmdk-input]').fill('Gamma')
  await expect(again.locator('[cmdk-item]').first()).toHaveAttribute('data-palette-row', 'doc')
  await page.keyboard.press('ArrowRight')
  if ((page.viewportSize()?.width ?? 0) >= 1024) {
    await expect(again.getByTestId('palette-peek')).toHaveAttribute('data-id', 'gamma')
    await expect(again.getByTestId('palette-peek-title')).toHaveText('Gamma post')
    await noSideScroll(page)
    await page.keyboard.press('ArrowLeft')
  }
  await expect(again.getByTestId('palette-peek')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('a bulk action from the palette on the selected rows', async ({ page }) => {
  await page.goto(at('/content/post'))
  await expect(listRows(page)).toHaveCount(3)
  const list = wideList(page) ? page.getByTestId('view-table') : page.getByTestId('doc-list')
  if (wideList(page)) await listRows(page).first().hover()
  else {
    await page.getByTestId('list-menu').click()
    await page.getByRole('menuitem', { name: 'Select documents…' }).click()
  }
  const bar = page.getByTestId('doc-selection-bar')
  await list.getByRole('checkbox', { name: /Beta post/ }).click()
  await list.getByRole('checkbox', { name: /Gamma post/ }).click()
  await expect(bar).toContainText('2 selected')
  const palette = await openPalette(page)
  const first = palette.locator('[cmdk-group]').first()
  await expect(first.locator('[cmdk-group-heading]')).toHaveText('2 selected')
  expect(await actionsOf(first)).toEqual(expect.arrayContaining(['selection.publish', 'selection.addToRelease', 'selection.trash']))
  await palette.locator('[cmdk-input]').fill('publish')
  await expect(palette.locator('[cmdk-item]').first()).toHaveAttribute('data-action', 'selection.publish')
  await page.keyboard.press('Enter')
  const dialog = page.getByTestId('bulk-dialog')
  await expect(dialog).toHaveAttribute('data-phase', 'review')
  await expect(dialog.getByTestId('bulk-ok-count')).toHaveText('2 documents')
  await noSideScroll(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('? opens the shortcuts sheet; its search filters; Esc closes it', async ({ page }) => {
  await page.goto(at('/content/post'))
  await expect(listRows(page)).toHaveCount(3)
  await page.keyboard.press('?')
  const sheet = page.getByTestId('shortcuts-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('[data-testid="shortcuts-area"][data-area="Go to"]')).toBeVisible()
  await expect(sheet.locator('[data-testid="shortcut-row"][data-id="palette"]')).toBeVisible()
  await noSideScroll(page)
  await sheet.getByTestId('shortcuts-search').fill('assistant')
  await expect(sheet.locator('[data-testid="shortcut-row"][data-id="assistant"]')).toBeVisible()
  await expect(sheet.locator('[data-testid="shortcut-row"][data-id="palette"]')).toHaveCount(0)
  await sheet.getByTestId('shortcuts-search').fill('zzzz-nothing')
  await expect(sheet.getByText(/No shortcut matches/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})

test('J and K move through the document list; G then C goes to Content', async ({ page }) => {
  await page.goto(at('/content/post'))
  await expect(listRows(page)).toHaveCount(3)
  const ids = await (wideList(page) ? listRows(page) : page.getByTestId('doc-list').locator('[data-id]')).evaluateAll((els) => els.map((el) => el.getAttribute('data-id')!))
  expect(ids).toHaveLength(3)
  if (wideList(page)) {
    // The wide table: J focuses the first row, Enter opens it; the list goes to its pane beside the editor.
    await page.keyboard.press('j')
    await expect(page.getByTestId('view-title-cell').first()).toBeFocused()
    await page.keyboard.press('Enter')
  } else await page.keyboard.press('j')
  await expect(page).toHaveURL(new RegExp(`/${ids[0]}(\\?|$)`))
  if (!isPhone(page)) {
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.keyboard.press('j')
    await expect(page).toHaveURL(new RegExp(`/${ids[1]}(\\?|$)`))
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(/post/) // the editor of the second document has loaded
    await page.keyboard.press('k')
    await expect(page).toHaveURL(new RegExp(`/${ids[0]}(\\?|$)`))
  }
  await page.goto(at('/media'))
  await expect(page.getByRole('heading', { name: 'Media', level: 1 })).toBeVisible()
  await page.keyboard.press('g')
  await page.keyboard.press('c')
  await expect(page).toHaveURL(new RegExp(`/p/${PID}/production/content`))
  // TES-879: G I opens the Inbox, G T its All tasks.
  await page.keyboard.press('g')
  await page.keyboard.press('i')
  await expect(page).toHaveURL(new RegExp(`/p/${PID}/production/inbox$`))
  await expect(page.getByTestId('inbox-tab-needs')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('g')
  await page.keyboard.press('t')
  await expect(page).toHaveURL(new RegExp(`/p/${PID}/production/inbox\\?tab=tasks$`))
})

test('single keys do nothing while typing', async ({ page }) => {
  await page.goto(at('/content/post'))
  await expect(listRows(page)).toHaveCount(3)
  // `/` focuses the search field; J, X, ? and G C are typed into it.
  await page.keyboard.press('/')
  const search = page.getByRole('textbox', { name: 'Search documents' })
  await expect(search).toBeFocused()
  const url = page.url()
  await page.keyboard.type('jx?gc')
  await expect(search).toHaveValue('jx?gc')
  expect(new URL(page.url()).pathname).toBe(new URL(url).pathname) // no navigation (the search itself is in the query)
  await expect(page.getByTestId('doc-selection-bar')).toHaveCount(0)
  await expect(page.getByTestId('shortcuts-sheet')).toHaveCount(0)
  // In the editor's form: the title field takes the keys.
  await openEditor(page, 'gamma')
  const title = page.getByRole('textbox', { name: 'Title' })
  await title.click()
  await title.press('End')
  await page.keyboard.type(' jkgc?')
  await expect(title).toHaveValue('Gamma post jkgc?')
  await expect(page).toHaveURL(/\/gamma(\?|$)/)
  await expect(page.getByTestId('shortcuts-sheet')).toHaveCount(0)
})

async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  return ctx.newPage()
}

test('a viewer is offered no Publish, no Delete and no other write in the palette', async ({ browser }) => {
  const page = await signIn(browser, viewerEmail)
  try {
    await openEditor(page, 'beta')
    const palette = await openPalette(page)
    const first = palette.locator('[cmdk-group]').first()
    await expect(first).toHaveAttribute('data-testid', 'palette-context')
    const actions = await actionsOf(first)
    expect(actions).toContain('document.copyLink')
    for (const a of ['document.publish', 'document.unpublish', 'document.discard', 'document.duplicate', 'document.delete', 'document.addToRelease']) expect(actions).not.toContain(a)
    await palette.locator('[cmdk-input]').fill('publish')
    await expect(palette.locator('[data-action="document.publish"]')).toHaveCount(0)
  } finally { await page.context().close() }
})

test('⌘J opens and closes the assistant', async ({ page }) => { await withInstanceLlm(async () => {
  const llm = await (await api.get('/v1/instance/ai')).json()
  test.skip(llm.source === 'stored', 'a saved setting decides')
  try {
    // A connection that is never called: the test only opens the chat.
    const set = await api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1' }], models: [{ provider: 'main', model: 'e2e-palette-1' }], secrets: { main: { apiKey: 'sk-e2e-palette-0123456789' } } } })
    expect(set.ok(), await set.text()).toBe(true)
    expect((await api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } })).ok()).toBe(true)
    await page.goto(at('/content/post'))
    await expect(page.locator(ASSISTANT_OPEN)).toBeVisible()
    await page.keyboard.press('ControlOrMeta+J')
    const panel = page.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    await page.keyboard.press('ControlOrMeta+J')
    await expect(panel).toBeHidden()
  } finally {
    if ((await (await api.get('/v1/instance/ai')).json()).source === 'stored') await api.delete('/v1/instance/ai')
  }
}) })
