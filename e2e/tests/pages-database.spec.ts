// 0.54 (workstream P, TES-447, TES-448): Notion-style pages in the Studio. A document-mode type opens as its home: a
// sidebar with its pages (the page tree, or a flat list without `tree`) and its database (saved table and board views).
// Covers the sidebar (open, collapse persistence, add a child with the hover +, rename, duplicate, move by drag and by
// Move to, delete with children), the flat sidebar, the default views, adding table and board views, columns
// (show, hide, reorder), sort, each filter kind, group, inline edits of several property kinds (also per-document
// properties), opening a row as a page, new rows and cards, moving cards between board columns, saved views after a
// reload, permission denials (read-only cells, no saving), a classic type on the classic desk, and 375 px. The spec
// starts its own throwaway server with its own schema (the seeded demo stays untouched).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const DS = 'production'
const PASSWORD = 'pages-password-1'
const users = { viewer: 'viewer@pages.test', postWriter: 'posts@pages.test' }
const ref = (id: string) => ({ _type: 'reference', _ref: id })

const STAGES = [{ value: 'idea', title: 'Idea' }, { value: 'draft', title: 'Draft' }, { value: 'final', title: 'Final' }]
const pageType = (name: string, title: string, tree: boolean) => ({
  name, type: 'document', title, ...(tree ? { tree: { maxDepth: 4 } } : {}),
  editor: { mode: 'document', properties: ['stage', 'points', 'urgent', 'due', 'labels', 'summary'], icon: true, cover: true },
  fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'stage', type: 'string', title: 'Stage', options: { list: STAGES } },
    { name: 'points', type: 'number', title: 'Points' },
    { name: 'urgent', type: 'boolean', title: 'Urgent' },
    { name: 'due', type: 'date', title: 'Due' },
    { name: 'labels', type: 'array', title: 'Labels', of: [{ type: 'string' }], options: { layout: 'tags' } },
    { name: 'summary', type: 'string', title: 'Summary' },
    // TES-650: what only some pages fill in is a field too (not a property listed at the top).
    { name: 'owner', type: 'string', title: 'Owner' },
    { name: 'level', type: 'string', title: 'Level', options: { list: ['Low', 'High'] } },
    { name: 'team', type: 'string', title: 'Team', options: { list: ['Red', 'Blue'] } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
  ],
})

test.beforeAll(async () => {
  const name = uid('pages-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the pages server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@pages.test', password: 'owner-password-1', projectName: 'Pages' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiCtx()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>, status?: number) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); if (status) expect(x.status()).toBe(status); return x }
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    pageType('wiki', 'Wiki', true),
    pageType('task', 'Tasks', false),
    { name: 'note', type: 'document', title: 'Notes', editor: { mode: 'document', icon: true }, fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'category', type: 'string', options: { list: ['news', 'howto'] } },
      { name: 'body', type: 'array', of: [{ type: 'block' }] },
    ] },
    { name: 'post', type: 'document', title: 'Posts', fields: [{ name: 'title', type: 'string' }] },
  ] } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
    // Wiki: Handbook › Onboarding, Security; Roadmap. Sidebar and inline edits.
    { createOrReplace: { _id: 'w-handbook', _type: 'wiki', title: 'Handbook', icon: '📘', stage: 'final', order: 10 } },
    { createOrReplace: { _id: 'w-onboarding', _type: 'wiki', title: 'Onboarding', icon: '🧭', stage: 'idea', points: 3, parent: ref('w-handbook'), order: 10,
      owner: 'Ana', level: 'High' } },
    { createOrReplace: { _id: 'w-security', _type: 'wiki', title: 'Security', icon: '🔒', stage: 'final', points: 2, parent: ref('w-handbook'), order: 20, owner: 'Ben' } },
    { createOrReplace: { _id: 'w-roadmap', _type: 'wiki', title: 'Roadmap', icon: '🗺️', stage: 'draft', points: 5, order: 20 } },
    // Tasks: views, filters and sorting (values chosen so every filter kind gives a distinct answer).
    { createOrReplace: { _id: 't-1', _type: 'task', title: 'Write brief', icon: '📝', stage: 'idea', points: 1, urgent: true, due: '2026-01-10', labels: ['writing'], summary: 'First draft of the brief', team: 'Red' } },
    { createOrReplace: { _id: 't-2', _type: 'task', title: 'Review copy', stage: 'draft', points: 3, urgent: false, due: '2026-02-20', labels: ['writing', 'review'], team: 'Blue' } },
    { createOrReplace: { _id: 't-3', _type: 'task', title: 'Ship release', stage: 'final', points: 8, due: '2026-03-30', labels: ['ops'] } },
    { createOrReplace: { _id: 't-4', _type: 'task', title: 'Plan party', stage: 'idea', points: 5, summary: 'Cake and music' } },
    { createOrReplace: { _id: 'drafts.t-5', _type: 'task', title: 'Draft only task', stage: 'draft', points: 2 } },
    // Notes: a type without tree (flat sidebar).
    { createOrReplace: { _id: 'n-1', _type: 'note', title: 'Alpha note', icon: '🅰️', category: 'news' } },
    { createOrReplace: { _id: 'n-2', _type: 'note', title: 'Beta note', category: 'howto' } },
    { createOrReplace: { _id: 'p-1', _type: 'post', title: 'Classic post' } },
  ] } }))
  // A viewer, and a role that may write posts only (it reads the pages but cannot change them).
  const role = await ok(api.post(`/v1/projects/${PID}/roles`, { data: { name: 'Post writer', permissions: ['content:read', 'content:write'], types: { write: ['post'] } } }))
  const roleId = (await role.json()).role.id
  for (const [email, member] of [[users.viewer, { role: 'viewer' }], [users.postWriter, { roleId }]] as const) {
    await ok(api.post('/v1/instance/users', { data: { email, name: email.split('@')[0], password: PASSWORD } }))
    await ok(api.post(`/v1/projects/${PID}/members`, { data: { email, ...member } }))
  }
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

const apiCtx = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser, mobile: boolean, as?: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile })
  if (as) expect((await context.request.post('/v1/auth/login', { data: { email: as, password: PASSWORD } })).ok()).toBe(true)
  else { const [name, value] = auth.cookie.split('='); await context.addCookies([{ name, value, url }]) }
  return { context, page: await context.newPage() }
}
const home = (type: string, rest = '') => `/admin/p/${PID}/${DS}/content/${type}${rest}`
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
async function getDoc(api: APIRequestContext, id: string) {
  const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_id == $id][0]', params: { id }, perspective: 'drafts' } })
  return (await r.json()).result
}
async function query<T = unknown>(api: APIRequestContext, q: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: q, params, perspective: 'drafts' } })
  return (await r.json()).result
}
const serverTree = async (api: APIRequestContext, type = 'wiki') => {
  const r = await api.get(`/p/${PID}/v1/tree/${DS}/${type}`)
  expect(r.ok()).toBe(true)
  return (await r.json()).nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.title}`)
}
const savedViews = async (api: APIRequestContext, type: string) => (await (await api.get(`/v1/views/documents?scope=project:${PID}&dataset=${DS}&type=${type}`)).json()).views as any[]
/** The sidebar: on the page from 1024 px up, in a sheet below (opened from the database; from a page, its back link leads there). */
async function sidebar(page: Page, mobile: boolean): Promise<Locator> {
  if (!mobile) { const s = page.getByTestId('pages-sidebar'); await expect(s).toBeVisible(); return s }
  const s = page.locator('[data-testid=pages-sheet][data-state=open]') // not one that is closing
  if (await s.isVisible()) return s
  if (await page.getByTestId('editor-title').isVisible()) await page.getByRole('link', { name: 'Back to list' }).click()
  await page.getByTestId('pages-sidebar-open').click()
  await expect(s).toBeVisible()
  return s
}
const titles = (page: Page) => page.getByTestId('view-title-cell').locator('a').first()
const rowTitles = (page: Page) => page.getByTestId('view-title-cell').evaluateAll((els) => els.map((e) => e.querySelector('a')?.textContent ?? ''))
/**
 * TES-822: the list's one toolbar. The view's own filter rows are the Advanced dimension of Filter (its chip edits
 * them once there is one); columns, layout and grouping are in Display.
 */
async function openPropertyFilters(page: Page) {
  const chip = page.getByTestId('filter-chip-properties')
  if (await chip.count()) await chip.getByRole('button', { name: /^Edit filter/ }).click()
  else {
    await page.getByTestId('add-filter').click()
    await page.getByRole('option', { name: /^Advanced/ }).click()
  }
  await expect(page.getByTestId('doc-filter-properties')).toBeVisible()
}
async function openDisplay(page: Page) {
  await page.getByTestId('list-display').click()
  await expect(page.getByTestId('list-display-panel')).toBeVisible()
  return page.getByTestId('list-display-panel')
}
const cell = (page: Page, title: string, field: string) => page.getByTestId('view-row').filter({ has: page.getByRole('link', { name: title, exact: true }) }).locator(`[data-testid=view-cell][data-field="${field}"]`)

test('sidebar: pages with icons, collapse kept, add a child, rename, duplicate, move, delete with children', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  const tag = uid()
  try {
    // Pages of its own: Archive › Old notes, Keep.
    const archive = `Archive ${tag}`
    expect((await api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
      { createOrReplace: { _id: `w-archive-${tag}`, _type: 'wiki', title: archive, icon: '🗄️', order: 900 } },
      { createOrReplace: { _id: `w-old-${tag}`, _type: 'wiki', title: `Old ${tag}`, parent: ref(`w-archive-${tag}`), order: 10 } },
      { createOrReplace: { _id: `w-keep-${tag}`, _type: 'wiki', title: `Keep ${tag}`, order: 910 } },
    ] } })).ok()).toBe(true)
    await page.goto(home('wiki'))
    await expect(page.getByTestId('pages-database')).toBeVisible()
    let side = await sidebar(page, mobile)
    const tree = side.getByTestId('page-tree')
    await expect(tree).toHaveAttribute('data-variant', 'notion')
    const row = (t: string) => tree.getByRole('treeitem', { name: t, exact: true })
    await expect(row('Handbook').getByTestId('sidebar-page-icon')).toHaveText('📘')
    await expect(row('Onboarding')).toHaveAttribute('aria-level', '2')
    await expect(side.getByTestId('pages-database-link')).toHaveAttribute('aria-current', 'page')
    if (mobile) await noOverflow(page)

    // Collapse Handbook: kept after a reload.
    await row('Handbook').getByRole('button', { name: 'Collapse Handbook' }).click()
    await expect(row('Onboarding')).toHaveCount(0)
    await page.reload()
    side = await sidebar(page, mobile)
    await expect(side.getByRole('treeitem', { name: 'Handbook', exact: true })).toBeVisible()
    await expect(side.getByRole('treeitem', { name: 'Onboarding', exact: true })).toHaveCount(0)
    await side.getByRole('button', { name: 'Expand Handbook' }).click()
    await expect(side.getByRole('treeitem', { name: 'Onboarding', exact: true })).toBeVisible()

    // Add a child with the row's +: the new page opens in the editor.
    await side.getByRole('treeitem', { name: archive }).hover()
    await side.getByRole('button', { name: `Add a page inside ${archive}` }).click()
    await side.getByTestId('page-tree-new-title').fill(`Child ${tag}`)
    await side.getByTestId('page-tree-new-title').press('Enter')
    await expect(page.getByTestId('editor-title')).toHaveText(`Child ${tag}`)
    await expect(page.getByTestId('editor-title-block')).toContainText(archive)
    await expect.poll(() => serverTree(api)).toContain(`-Child ${tag}`)

    // Rename from the row menu.
    side = await sidebar(page, mobile)
    await side.getByRole('button', { name: `Actions for Keep ${tag}` }).click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const input = side.getByTestId('page-tree-rename')
    await expect(input).toBeFocused()
    await input.fill(`Kept ${tag}`)
    await input.press('Enter')
    await expect.poll(async () => (await getDoc(api, `w-keep-${tag}`))?.title).toBe(`Kept ${tag}`)
    await expect(side.getByRole('treeitem', { name: `Kept ${tag}` })).toBeVisible()

    // Change the page's icon from the sidebar (the page editor's emoji picker).
    await side.getByRole('button', { name: `Change the icon of Kept ${tag}` }).click()
    await page.getByRole('combobox', { name: 'Search emoji' }).fill('rocket')
    await page.getByRole('combobox', { name: 'Search emoji' }).press('Enter')
    await expect.poll(async () => (await getDoc(api, `w-keep-${tag}`))?.icon).toBe('🚀')
    await expect(side.getByRole('treeitem', { name: `Kept ${tag}` }).getByTestId('sidebar-page-icon')).toHaveText('🚀')

    // Duplicate: a new draft with the same title opens.
    await side.getByRole('button', { name: `Actions for Kept ${tag}` }).click()
    await page.getByRole('menuitem', { name: 'Duplicate' }).click()
    await expect.poll(async () => (await query<number>(api, 'count(*[_type == "wiki" && title == $t])', { t: `Kept ${tag}` }))).toBe(2)
    await expect(page.getByTestId('editor-title')).toHaveText(`Kept ${tag}`)

    // Move to…: Kept under Archive.
    side = await sidebar(page, mobile)
    await side.locator(`[data-page-id="w-keep-${tag}"]`).getByRole('button', { name: `Actions for Kept ${tag}` }).click()
    await page.getByRole('menuitem', { name: /Move to/ }).click()
    const dialog = page.getByRole('dialog').filter({ hasText: 'Move' })
    await dialog.getByPlaceholder(/under/).fill(archive)
    await dialog.getByRole('option', { name: archive, exact: true }).click()
    await expect.poll(async () => (await getDoc(api, `w-keep-${tag}`))?.parent?._ref).toBe(`w-archive-${tag}`)

    // Drag Roadmap above Handbook (pointer; desktop).
    if (!mobile) {
      const handle = side.getByRole('button', { name: 'Drag Roadmap' })
      await side.getByRole('treeitem', { name: 'Roadmap', exact: true }).hover()
      const from = (await handle.boundingBox())!
      const to = (await side.getByRole('treeitem', { name: 'Handbook', exact: true }).boundingBox())!
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(from.x + 4, from.y - 10, { steps: 4 })
      await page.mouse.move(from.x + from.width / 2, to.y + 2, { steps: 12 })
      await page.mouse.up()
      await expect.poll(async () => (await serverTree(api)).filter((x: string) => !x.startsWith('-'))[0]).toBe('Roadmap')
    }

    // Delete Archive: its child pages move up.
    side = await sidebar(page, mobile)
    await side.getByRole('button', { name: `Actions for ${archive}` }).click()
    await page.getByRole('menuitem', { name: /Delete/ }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: /Delete and move \d pages? up/ }).click()
    await expect.poll(async () => (await getDoc(api, `w-old-${tag}`))?.parent ?? null).toBe(null)
    expect(await getDoc(api, `w-archive-${tag}`)).toBeNull()
    if (mobile) await noOverflow(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('flat sidebar: a document-mode type without tree lists its pages A–Z (TES-527: the document list\'s rows)', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  const tag = uid()
  try {
    await page.goto(home('note'))
    const side = await sidebar(page, mobile)
    const list = side.getByTestId('page-list')
    await expect(list).toBeVisible()
    await expect(side.getByTestId('page-tree')).toHaveCount(0)
    const rows = list.getByTestId('doc-list')
    await expect(rows.getByRole('link').first()).toHaveAccessibleName('Alpha note')
    await expect(rows.locator('li').first().getByTestId('sidebar-page-icon')).toHaveText('🅰️')
    // ↓ moves between the rows from the filter box; Enter opens the page, which the sidebar then marks.
    await list.getByLabel('Filter pages').press('ArrowDown')
    await expect(rows.getByRole('link').first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(rows.getByRole('link').nth(1)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('editor-title')).toHaveText('Alpha note')
    if (!mobile) await expect(side.getByTestId('doc-list').getByRole('link', { name: 'Alpha note', exact: true })).toHaveAttribute('aria-current', 'page')
    // New page from the sidebar opens it (on phones opening a page closed the sheet: open it again).
    const list2 = (await sidebar(page, mobile)).getByTestId('page-list')
    await list2.getByTestId('page-tree-new').click()
    await list2.getByTestId('page-tree-new-title').fill(`Gamma ${tag}`)
    await list2.getByTestId('page-tree-new-title').press('Enter')
    await expect(page.getByTestId('editor-title')).toHaveText(`Gamma ${tag}`)
    // Rename with F2 from the keyboard.
    const s2 = await sidebar(page, mobile)
    const row = s2.getByRole('link', { name: `Gamma ${tag}` })
    await row.focus()
    await page.keyboard.press('F2')
    await s2.getByTestId('page-tree-rename').fill(`Delta ${tag}`)
    await page.keyboard.press('Enter')
    await expect.poll(async () => query<number>(api, 'count(*[_type == "note" && title == $t])', { t: `Delta ${tag}` })).toBe(1)
    if (mobile) await noOverflow(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('database: default views, add table and board views, saved after a reload', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the 375 px layout has its own test')
  const { context, page } = await signedIn(browser, false)
  const api = await apiCtx()
  try {
    // The note type has no saved views: the default Table and Board (grouped by its list field).
    await page.goto(home('note'))
    const tabs = page.getByTestId('view-tab')
    await expect(tabs).toHaveText(['Table', 'Board'])
    await expect(page.getByTestId('view-row')).toHaveCount(await query<number>(api, 'count(*[_type == "note"])'))
    expect((await savedViews(api, 'note')).every((v) => v.default)).toBe(true)
    await tabs.filter({ hasText: 'Board' }).click()
    await expect(page).toHaveURL(/view=default\.note\.board/)
    await expect(page.getByTestId('board-column')).toHaveCount(3) // news, howto, No value

    // + Add view › Table stores the defaults too, so no tab disappears.
    await page.getByTestId('view-add').click()
    await page.getByTestId('view-add-table').click()
    await expect(tabs).toHaveText(['Table', 'Board', 'Table 2'])
    await expect(tabs.filter({ hasText: 'Table 2' })).toHaveAttribute('aria-selected', 'true')
    let views = await savedViews(api, 'note')
    expect(views.map((v) => v.name)).toEqual(['Table', 'Board', 'Table 2'])
    expect(views.slice(0, 2).map((v) => v.id)).toEqual(['note-table', 'note-board'])
    expect(views.some((v) => v.default)).toBe(false)

    // + Add view › Board groups by the first groupable field.
    await expect(page.getByTestId('view-add')).toBeEnabled()
    await page.getByTestId('view-add').click()
    await page.getByTestId('view-add-board').click()
    await expect(tabs).toHaveText(['Table', 'Board', 'Table 2', 'Board 2'])
    await expect(page.getByTestId('view-board')).toBeVisible()
    views = await savedViews(api, 'note')
    expect(views.at(-1)).toMatchObject({ name: 'Board 2', kind: 'board', groupBy: 'category' })

    // Rename and delete a view from its tab menu.
    await page.getByRole('button', { name: 'Actions for the view Board 2' }).click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    await page.getByTestId('view-rename-input').fill('By category')
    await page.getByRole('button', { name: 'Rename', exact: true }).click()
    await expect(tabs).toHaveText(['Table', 'Board', 'Table 2', 'By category'])
    await page.reload()
    await expect(tabs).toHaveText(['Table', 'Board', 'Table 2', 'By category'])
    await page.getByRole('button', { name: 'Actions for the view By category' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete view' }).click()
    await expect(tabs).toHaveText(['Table', 'Board', 'Table 2'])
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('views: columns, sort, every filter kind and group, saved for everyone', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the 375 px layout has its own test')
  const { context, page } = await signedIn(browser, false)
  const api = await apiCtx()
  try {
    await page.goto(home('task'))
    await expect(page.getByTestId('view-tab')).toHaveText(['Table', 'Board'])
    await expect(page.getByTestId('view-row')).toHaveCount(5)
    const headers = () => page.getByTestId('view-column').evaluateAll((els) => els.map((e) => e.getAttribute('data-field')))
    await expect.poll(headers).toEqual(['status', 'stage', 'points', 'urgent', 'due', 'labels', 'summary']) // TES-883: the status first

    // Columns: hide Summary and Status, show Status again (now last), move Points left.
    const menu = await openDisplay(page)
    await menu.getByRole('button', { name: 'Hide Summary' }).click()
    await menu.getByRole('button', { name: 'Hide Status' }).click()
    await menu.getByRole('button', { name: 'Show Status' }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('list-display')).toBeFocused()
    expect(await headers()).toEqual(['stage', 'points', 'urgent', 'due', 'labels', 'status'])
    // TES-474: a closed menu hands the focus back to its trigger on a timer after its closing animation. Wait for that
    // before the next menu opens: the late focus would land outside the new popover and close it.
    const pointsMenu = page.getByRole('button', { name: 'Points column' })
    await pointsMenu.click()
    await page.getByRole('menuitem', { name: 'Move left' }).click()
    await expect(pointsMenu).toBeFocused()
    expect(await headers()).toEqual(['points', 'stage', 'urgent', 'due', 'labels', 'status'])
    await expect(cell(page, 'Draft only task', 'status')).toContainText(/draft/i)
    await expect(page.getByTestId('view-unsaved')).toBeVisible()

    // Sort from a column header: Points, highest first.
    await pointsMenu.click()
    await page.getByRole('menuitem', { name: 'Sort descending' }).click()
    await expect(pointsMenu).toBeFocused()
    await expect.poll(() => rowTitles(page)).toEqual(['Ship release', 'Plan party', 'Review copy', 'Draft only task', 'Write brief'])

    // Filters: each kind, one at a time (row titles after each).
    const filterMenu = page.getByTestId('doc-filter-properties')
    const setFilter = async (field: string, op: string, value?: { fill?: string; pick?: string }) => {
      await openPropertyFilters(page)
      // The first call adds filter 1; later calls change its field (which resets its operator and value).
      if (!(await filterMenu.getByTestId('view-filter-row').count())) await filterMenu.getByTestId('view-filter-add').click()
      await filterMenu.getByRole('combobox', { name: 'Filter 1 field' }).click()
      await page.getByRole('option', { name: new RegExp(`^${field}`) }).click()
      await filterMenu.getByRole('combobox', { name: 'Filter 1 operator' }).click()
      await page.getByRole('option', { name: op, exact: true }).click()
      if (value?.fill !== undefined) await filterMenu.getByLabel('Filter 1 value').fill(value.fill)
      if (value?.pick) { await filterMenu.getByRole('combobox', { name: 'Filter 1 value' }).click(); await page.getByRole('option', { name: new RegExp(`^${value.pick}`) }).click() }
      await expect(page.locator('[data-slot=select-content]')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(filterMenu).toBeHidden()
    }
    const expectRows = (want: string[]) => expect.poll(async () => (await rowTitles(page)).sort()).toEqual([...want].sort())
    await setFilter('Stage', 'is', { pick: 'Idea' }) // a select
    await expectRows(['Write brief', 'Plan party'])
    await setFilter('Points', 'at least', { fill: '3' }) // a number
    await expectRows(['Review copy', 'Ship release', 'Plan party'])
    await setFilter('Urgent', 'is true') // a boolean
    await expectRows(['Write brief'])
    await setFilter('Due', 'before', { fill: '2026-03-01' }) // a date
    await expectRows(['Write brief', 'Review copy'])
    await setFilter('Summary', 'contains', { fill: 'cake' }) // text
    await expectRows(['Plan party'])
    await setFilter('Summary', 'is not set') // defined
    await expectRows(['Review copy', 'Ship release', 'Draft only task'])
    await setFilter('Labels', 'includes', { fill: 'review' }) // a list of strings
    await expectRows(['Review copy'])
    await setFilter('Team', 'is', { pick: 'Red' }) // a field that is not a property
    await expectRows(['Write brief'])
    await setFilter('Status', 'is', { pick: 'Draft' }) // the publication status
    await expectRows(['Draft only task'])
    await setFilter('Title', 'contains', { fill: 'release' }) // the title
    await expectRows(['Ship release'])
    // A second filter narrows further; removing it keeps the menu open.
    await openPropertyFilters(page)
    await filterMenu.getByTestId('view-filter-add').click()
    await expect(filterMenu.getByTestId('view-filter-row')).toHaveCount(2)
    await filterMenu.getByRole('button', { name: 'Remove filter 2' }).click()
    await expect(filterMenu.getByTestId('view-filter-row')).toHaveCount(1)
    await expect(filterMenu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(filterMenu).toBeHidden()

    // Save: stored for everyone (the defaults become saved views), and kept after a reload.
    await page.getByTestId('view-actions').click() // TES-825: Save view and Save for me are in the tab's ⋯
    await page.getByTestId('view-save').click()
    await expect(page.getByTestId('view-unsaved')).toHaveCount(0)
    const views = await savedViews(api, 'task')
    expect(views.map((v) => v.id)).toEqual(['task-table', 'task-board']) // a view id is unique per dataset: the type leads it
    expect(views[0]).toMatchObject({ columns: ['points', 'stage', 'urgent', 'due', 'labels', 'status'], sort: [{ field: 'points', dir: 'desc' }], filter: [{ field: 'title', op: 'match', value: 'release' }] })
    await page.reload()
    await expect(page).toHaveURL(/view=task-table/)
    await expect.poll(headers).toEqual(['points', 'stage', 'urgent', 'due', 'labels', 'status'])
    await expectRows(['Ship release'])
    await expect(page.getByTestId('add-filter')).toHaveAttribute('data-filters', '1')

    // Group: the board by Urgent (a boolean) shows Yes, No and No value with counts.
    await page.getByTestId('view-tab').filter({ hasText: 'Board' }).click()
    await expect(page.getByTestId('board-column')).toHaveCount(4) // Idea, Draft, Final, No value
    await (await openDisplay(page)).getByTestId('view-group').click()
    await page.getByRole('option', { name: 'Urgent' }).click()
    await page.keyboard.press('Escape')
    const columns = page.getByTestId('board-column')
    await expect(columns).toHaveCount(3)
    await expect(columns.nth(0)).toHaveAttribute('aria-label', 'Yes: 1 page')
    await expect(columns.nth(1)).toHaveAttribute('aria-label', 'No: 1 page')
    await expect(columns.nth(2)).toHaveAttribute('aria-label', 'No value: 3 pages')
    // The columns reorder from a column's menu (and by dragging its header); the order is saved with the view.
    await columns.nth(0).hover()
    await columns.nth(0).getByTestId('board-column-menu').click()
    await page.getByRole('menuitem', { name: 'Move right' }).click()
    await expect(columns.nth(0)).toHaveAttribute('aria-label', 'No: 1 page')
    await expect(columns.nth(1)).toHaveAttribute('aria-label', 'Yes: 1 page')
    await page.getByTestId('view-actions').click() // TES-825: Save view and Save for me are in the tab's ⋯
    await page.getByTestId('view-save').click()
    await expect.poll(async () => (await savedViews(api, 'task')).find((v) => v.id === 'task-board')?.groupBy).toBe('urgent')
    expect((await savedViews(api, 'task')).find((v) => v.id === 'task-board')?.groupOrder).toEqual([false, true, null])
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('table: inline edits of several kinds, fields shown as columns, open a row, new rows', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  const tag = uid()
  try {
    await page.goto(home('wiki'))
    await expect(page.getByTestId('view-row').first()).toBeVisible()
    const editor = page.getByTestId('cell-editor')

    // A narrower title leaves no empty strip: another column takes the room. Double-click gives the width back.
    if (!mobile) {
      const frame = page.getByTestId('view-table-frame')
      const free = () => frame.evaluate((el) => { const last = [...el.querySelectorAll('[data-testid=view-column]')].at(-1)!; return Math.round(el.getBoundingClientRect().right - last.getBoundingClientRect().right) })
      const title = page.getByRole('separator', { name: 'Resize Title' })
      const before = await title.getAttribute('aria-valuenow')
      await title.focus()
      await title.press('ArrowLeft')
      await expect(title).not.toHaveAttribute('aria-valuenow', before!)
      expect(await free()).toBeLessThanOrEqual(1)
      await title.dblclick()
      await expect(title).toHaveAttribute('aria-valuenow', before!)
    }

    // Text: type, Enter commits and closes.
    await cell(page, 'Onboarding', 'summary').click()
    await editor.getByRole('textbox').fill(`Start here ${tag}`)
    await editor.getByRole('textbox').press('Enter')
    await expect(editor).toHaveCount(0)
    await expect.poll(async () => (await getDoc(api, 'w-onboarding'))?.summary).toBe(`Start here ${tag}`)
    await expect(cell(page, 'Onboarding', 'summary')).toContainText(`Start here ${tag}`)

    // Number.
    await cell(page, 'Roadmap', 'points').click()
    await editor.getByRole('textbox').fill('13')
    await editor.getByRole('textbox').press('Enter')
    await expect.poll(async () => (await getDoc(api, 'w-roadmap'))?.points).toBe(13)

    // Select: one pick closes the editor.
    await cell(page, 'Security', 'stage').click()
    await page.getByRole('option', { name: 'Draft' }).click()
    await expect(editor).toHaveCount(0)
    await expect.poll(async () => (await getDoc(api, 'w-security'))?.stage).toBe('draft')
    await expect(cell(page, 'Security', 'stage')).toContainText('Draft')

    // Checkbox: toggles in place.
    await cell(page, 'Roadmap', 'urgent').getByRole('checkbox').click()
    await expect.poll(async () => (await getDoc(api, 'w-roadmap'))?.urgent).toBe(true)

    // Date.
    await cell(page, 'Handbook', 'due').click()
    await editor.locator('input').first().fill('2026-12-24')
    await editor.locator('input').first().press('Enter')
    await expect.poll(async () => (await getDoc(api, 'w-handbook'))?.due).toBe('2026-12-24')

    // Fields that are not properties: show Owner and Level, edit text and select (also on a page that has no value yet).
    const display = await openDisplay(page)
    await display.getByRole('button', { name: 'Show Owner' }).click()
    await display.getByRole('button', { name: 'Show Level' }).click()
    await page.keyboard.press('Escape')
    await expect(cell(page, 'Onboarding', 'owner')).toContainText('Ana')
    await cell(page, 'Security', 'owner').click()
    await editor.getByRole('textbox').fill('Bea')
    await editor.getByRole('textbox').press('Enter')
    await expect.poll(async () => (await getDoc(api, 'w-security'))?.owner).toBe('Bea')
    await cell(page, 'Roadmap', 'level').click()
    await page.getByRole('option', { name: 'Low' }).click()
    await expect.poll(async () => (await getDoc(api, 'w-roadmap'))?.level).toBe('Low')

    // Keyboard: arrows move between cells, Enter on a title opens the page (once the edited Roadmap leads the table).
    await expect(page.getByTestId('view-title-cell').first()).toContainText('Roadmap')
    const first = page.getByTestId('view-title-cell').first()
    await first.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('[data-cell="0:1"]')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    const firstTitle = await titles(page).textContent()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('editor-title')).toHaveText(firstTitle!)

    // Open a row from its title link; the trail shows the parent page's icon.
    await page.goto(home('wiki'))
    await page.getByTestId('view-title-cell').getByRole('link', { name: 'Onboarding', exact: true }).click()
    await expect(page).toHaveURL(/\/content\/wiki\/w-onboarding/)
    await expect(page.getByTestId('editor-title-block')).toContainText('📘')

    // New row: a page filtered by "Stage is Final" starts as Final.
    await page.goto(home('wiki'))
    await openPropertyFilters(page)
    const fm = page.getByTestId('doc-filter-properties')
    await fm.getByTestId('view-filter-add').click()
    await fm.getByRole('combobox', { name: 'Filter 1 field' }).click()
    await page.getByRole('option', { name: /^Stage/ }).click()
    await fm.getByRole('combobox', { name: 'Filter 1 value' }).click()
    await page.getByRole('option', { name: /^Final/ }).click()
    await page.keyboard.press('Escape')
    await page.getByTestId('view-new-row').click()
    await page.getByTestId('view-new-title').fill(`New row ${tag}`)
    await page.getByTestId('view-new-title').press('Enter')
    await expect(page.getByTestId('view-title-cell').getByRole('link', { name: `New row ${tag}`, exact: true })).toBeVisible()
    const created = await query<any>(api, '*[_type == "wiki" && title == $t][0]', { t: `New row ${tag}` })
    expect(created).toMatchObject({ stage: 'final' })
    // TES-810: the header's + New opens the editor with a new page in Classic too (no inline row).
    if (!mobile) {
      const list = page.url()
      await page.getByTestId('database-new').click()
      await expect(page).not.toHaveURL(list)
      await expect(page.getByTestId('editor-title-block')).toBeVisible()
      await expect(page.getByTestId('view-new-title')).toHaveCount(0)
      const id = new URL(page.url()).pathname.split('/').pop()!.replace(/^drafts\./, '')
      await api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [{ delete: { id } }, { delete: { id: `drafts.${id}` } }] } })
    }
    if (mobile) {
      await noOverflow(page)
      const frame = page.getByTestId('view-table-frame')
      expect(await frame.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    }
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('board: drag a card to another column, move from the card menu, new card in a column', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  const tag = uid()
  try {
    expect((await api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
      { createOrReplace: { _id: `w-card-${tag}`, _type: 'wiki', title: `Card ${tag}`, stage: 'idea', order: 950 } },
    ] } })).ok()).toBe(true)
    await page.goto(home('wiki', '?view=default.wiki.board'))
    const col = (v: string) => page.locator(`[data-testid=board-column][data-group='"${v}"']`)
    const card = page.getByTestId('board-card').filter({ hasText: `Card ${tag}` })
    await expect(col('idea').getByTestId('board-card').filter({ hasText: `Card ${tag}` })).toBeVisible()

    if (!mobile) {
      // Drag to Draft (the next column).
      const before = Number(await col('draft').getByTestId('board-count').textContent())
      const from = (await card.boundingBox())!
      await page.mouse.move(from.x + 20, from.y + 10)
      await page.mouse.down()
      await page.mouse.move(from.x + 40, from.y + 20, { steps: 3 })
      // TES-474: drop only once the board itself has Draft under the pointer (data-over). Measured boxes alone were not
      // enough on a loaded machine: the drop landed in Final. Move to the column's current centre until it is the target.
      await expect.poll(async () => {
        const at = (await col('draft').boundingBox())!
        await page.mouse.move(at.x + at.width / 2, at.y + 60, { steps: 5 })
        return col('draft').getAttribute('data-over')
      }).toBe('true')
      await page.mouse.up()
      await expect.poll(async () => (await getDoc(api, `w-card-${tag}`))?.stage).toBe('draft')
      await expect(col('draft').getByTestId('board-card').filter({ hasText: `Card ${tag}` })).toBeVisible()
      await expect(col('draft').getByTestId('board-count')).toHaveText(String(before + 1))
    }

    // The card menu moves it too (keyboard and touch).
    await card.hover()
    await card.getByRole('button', { name: `Actions for Card ${tag}` }).click()
    await page.getByRole('menuitem', { name: 'Final', exact: true }).click()
    await expect.poll(async () => (await getDoc(api, `w-card-${tag}`))?.stage).toBe('final')
    await expect(col('final').getByTestId('board-card').filter({ hasText: `Card ${tag}` })).toBeVisible()

    // New card in the Idea column starts as Idea.
    await col('idea').getByTestId('board-new').click()
    await col('idea').getByTestId('board-new-title').fill(`Fresh ${tag}`)
    await col('idea').getByTestId('board-new-title').press('Enter')
    await expect(col('idea').getByTestId('board-card').filter({ hasText: `Fresh ${tag}` })).toBeVisible()
    expect(await query<any>(api, '*[_type == "wiki" && title == $t][0]', { t: `Fresh ${tag}` })).toMatchObject({ stage: 'idea' })
    if (mobile) {
      await noOverflow(page)
      const frame = page.getByTestId('view-board')
      expect(await frame.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    }
  } finally {
    // Its cards go again: the Idea column shows its first page only, and a repeated run must find its new card there.
    const fresh = await query<string[]>(api, '*[_type == "wiki" && title == $t]._id', { t: `Fresh ${tag}` })
    await api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [`w-card-${tag}`, ...(fresh ?? [])].map((id) => id.replace(/^drafts\./, '')).flatMap((id) => [{ delete: { id } }, { delete: { id: `drafts.${id}` } }]) } })
    await api.dispose()
    await context.close()
  }
})

test('permissions: a viewer and a role without write on the type get read-only cells and cannot save views', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  for (const who of [users.viewer, users.postWriter]) {
    const { context, page } = await signedIn(browser, mobile, who)
    try {
      await page.goto(home('task'))
      await expect(page.getByTestId('view-row').first()).toBeVisible()
      // TES-487: Add view offers only personal views.
      await page.getByTestId('view-add').click()
      await expect(page.getByTestId('view-add-personal-table')).toBeVisible()
      await expect(page.getByTestId('view-add-table')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('view-new-row')).toHaveCount(0)
      const c = page.getByTestId('view-cell').first()
      await expect(c).toHaveAttribute('aria-readonly', 'true')
      await c.click()
      await expect(page.getByTestId('cell-editor')).toHaveCount(0)
      await expect(page.getByTestId('cell-toggle').first()).toBeDisabled()
      // A view change applies for this person only: no Save, but Save for me (a personal view).
      await openDisplay(page)
      await page.getByTestId('content-list-sort').click()
      await page.getByRole('option', { name: 'Title', exact: true }).click()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('view-unsaved')).toBeVisible()
      await page.getByTestId('view-actions').click()
      await expect(page.getByTestId('view-save-mine')).toBeVisible()
      await expect(page.getByTestId('view-save')).toHaveCount(0)
      await page.keyboard.press('Escape')
      // The sidebar has no New page; the server refuses a save anyway.
      const side = await sidebar(page, mobile)
      await expect(side.getByTestId('page-tree-new')).toHaveCount(0)
      const r = await page.request.put(`/v1/views/documents/sneaky?scope=project:${PID}&dataset=${DS}`, { data: { type: 'task', name: 'Sneaky', kind: 'table' }, headers: { 'x-csrf-token': (await (await page.request.get('/v1/auth/me')).json()).csrfToken } })
      expect(r.status()).toBe(403)
    } finally { await context.close() }
  }
})

// TES-487, TES-489: a viewer keeps a personal view with an OR group and a date relative to today, exports it as CSV;
// the owner imports a CSV file into a classic type.
test('personal views with OR groups and relative dates, CSV export and import', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the filter menu is covered on desktop; 375 px has its own test')
  const { context, page } = await signedIn(browser, false, users.viewer)
  const owner = await apiCtx()
  // A shared view of every task to start from (other tests save filtered views of this type).
  const start = uid('all-tasks-')
  expect((await owner.put(`/v1/views/documents/${start}?scope=project:${PID}&dataset=${DS}`, { data: { type: 'task', name: 'All tasks', kind: 'table' } })).ok()).toBe(true)
  try {
    await page.goto(home('task', `?view=${start}`))
    await expect(page.getByTestId('view-row')).toHaveCount(5)
    const filterMenu = page.getByTestId('doc-filter-properties')
    const pick = async (label: string, option: RegExp | string) => {
      await filterMenu.getByRole('combobox', { name: label }).click()
      await page.getByRole('option', typeof option === 'string' ? { name: option, exact: true } : { name: option }).click()
      await expect(page.locator('[data-slot=select-content]')).toHaveCount(0)
    }
    // An OR group: Stage is Idea, or Stage is Final.
    await openPropertyFilters(page)
    await filterMenu.getByTestId('view-filter-add-group').click()
    await expect(filterMenu.getByTestId('view-filter-group')).toBeVisible()
    for (const [n, stage] of [[1, 'Idea'], [2, 'Final']] as const) {
      await pick(`Filter ${n} field`, /^Stage/)
      await pick(`Filter ${n} operator`, 'is')
      await pick(`Filter ${n} value`, new RegExp(`^${stage}`))
    }
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await rowTitles(page)).sort()).toEqual(['Plan party', 'Ship release', 'Write brief'])

    // Save for me: a personal view only this viewer sees.
    await page.getByTestId('view-actions').click() // TES-825: Save view and Save for me are in the tab's ⋯
    await page.getByTestId('view-save-mine').click()
    await expect(page.getByTestId('view-personal')).toBeVisible()
    await expect(page).toHaveURL(/view=my-all-tasks/)
    const mine = (await (await page.request.get(`/v1/views/documents?scope=project:${PID}&dataset=${DS}&type=task`)).json()).views.find((v: any) => v.personal)
    expect(mine).toMatchObject({ personal: true, filter: [{ any: [{ field: 'stage', op: '==', value: 'idea' }, { field: 'stage', op: '==', value: 'final' }] }] })
    expect((await savedViews(owner, 'task')).some((v) => v.id === mine.id)).toBe(false)

    // A date relative to today: due before today (the tasks are due in early 2026).
    await openPropertyFilters(page)
    await filterMenu.getByTestId('view-filter-add').click()
    await pick('Filter 3 field', /^Due/)
    await pick('Filter 3 operator', 'before')
    await pick('Filter 3 date: relative or exact', 'Today')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await rowTitles(page)).sort()).toEqual(['Ship release', 'Write brief'])
    await page.getByTestId('view-actions').click() // TES-825: Save view and Save for me are in the tab's ⋯
    await page.getByTestId('view-save').click()
    await expect.poll(async () => JSON.stringify((await (await page.request.get(`/v1/views/documents/${mine.id}?scope=project:${PID}&dataset=${DS}`)).json()).view.filter)).toContain('@today')

    // Export what the view shows.
    await page.getByRole('button', { name: /^Actions for the view/ }).click()
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('view-export-csv').click()])
    expect(download.suggestedFilename()).toMatch(/^task-.*\.csv$/)
    const csv = readFileSync(await download.path(), 'utf8')
    expect(csv.replace(/^﻿/, '').split('\r\n')[0]).toMatch(/^_id,title,/)
    expect(csv).toContain('Write brief')
    expect(csv).toContain('Ship release')
    expect(csv).not.toContain('Plan party')
  } finally {
    await owner.delete(`/v1/views/documents/${start}?scope=project:${PID}&dataset=${DS}`)
    await owner.dispose()
    await context.close()
  }

  // Import CSV into the classic Posts type, as the owner.
  const o = await signedIn(browser, false)
  const api = await apiCtx()
  try {
    await o.page.goto(home('post', '/p-1')) // the list in its pane beside a document
    await expect(o.page.getByTestId('desk-list').getByText('Classic post')).toBeVisible()
    await o.page.getByTestId('desk-list').getByTestId('list-menu').click()
    await o.page.getByTestId('doc-list-import-csv').click()
    const dialog = o.page.getByTestId('csv-import-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('csv-import-input').setInputFiles({ name: 'posts.csv', mimeType: 'text/csv', buffer: Buffer.from('Title;Notes\nImported one;x\nImported two;y\n') })
    await expect(dialog.getByTestId('csv-import-check')).toContainText('2 new')
    await expect(dialog.getByTestId('csv-import-columns')).toContainText('Notes')
    // TES-742: "Rows that exist" takes the whole row, so "Update the document with the same <field>" is not cut off.
    expect((await dialog.getByTestId('csv-import-match').boundingBox())!.width).toBeGreaterThan(400)
    await dialog.getByTestId('csv-import-run').click()
    await expect(dialog).toBeHidden()
    await expect.poll(() => query<number>(api, 'count(*[_type == "post" && title in ["Imported one", "Imported two"]])')).toBe(2)
  } finally {
    await api.dispose()
    await o.context.close()
  }
})

test('a classic type keeps the classic desk', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  try {
    await page.goto(home('post'))
    await expect(page.getByText('Classic post')).toBeVisible()
    await expect(page.getByTestId('pages-home')).toHaveCount(0)
    await page.goto(home('post', '/p-1'))
    await expect(page.getByTestId('editor-title')).toHaveText('Classic post')
    await expect(page.getByTestId('pages-home')).toHaveCount(0)
  } finally { await context.close() }
})

test('375 px: the sidebar is a sheet, the table and the board scroll inside their frames', async ({ browser }, info) => {
  test.skip(info.project.name !== 'mobile', 'phone layout')
  const { context, page } = await signedIn(browser, true)
  try {
    await page.goto(home('task'))
    await expect(page.getByTestId('pages-database')).toBeVisible()
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    await noOverflow(page)
    const frame = page.getByTestId('view-table-frame')
    expect(await frame.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    // The sheet lists the pages; opening one closes it and shows the editor.
    const side = await sidebar(page, true)
    await side.getByRole('link', { name: 'Plan party' }).click()
    await expect(page.getByTestId('pages-sheet')).toHaveCount(0)
    await expect(page.getByTestId('editor-title')).toHaveText('Plan party')
    await noOverflow(page)
    await page.goto(home('task', '?view=default.task.board'))
    await expect(page.getByTestId('view-board')).toBeVisible()
    await noOverflow(page)
  } finally { await context.close() }
})
