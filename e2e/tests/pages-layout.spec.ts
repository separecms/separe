// 0.54 (TES-447, TES-448): the layout of a Notion-style type in the desk, and the private lock. Covers the structure
// pane collapsing for a pages home (and coming back with "‹ Content" and when the type is left), the page sidebar's
// resize handle (drag, keyboard, double-click, kept after a reload), hiding it (header buttons, ⌘\ / Ctrl+\, the command
// palette, kept after a reload) with the page at full width, the tight tree (a depth-3 title keeps its room, status only
// for drafts), the table view's Sub-pages (expand and collapse with the arrows and the keyboard, sorting within a level,
// filters with their ancestors, saved with the view), the sheet at 375 px, and the lock on private types and datasets
// (structure item, sidebar and database headers, editor header, dataset switcher). Own throwaway server and schema.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const DS = 'production'
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const DEEP = 'Accessibility checklist for code reviewers'

test.beforeAll(async () => {
  const name = uid('layout-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the layout server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@layout.test', password: 'owner-password-1', projectName: 'Layout' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiCtx()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    { name: 'wiki', type: 'document', title: 'Wiki', visibility: 'private', tree: { maxDepth: 6 },
      editor: { mode: 'document', properties: ['stage', 'points'], icon: true },
      fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'stage', type: 'string', title: 'Stage', options: { list: ['idea', 'final'] } },
        { name: 'points', type: 'number', title: 'Points' },
        { name: 'body', type: 'array', of: [{ type: 'block' }] },
      ] },
    { name: 'post', type: 'document', title: 'Posts', fields: [{ name: 'title', type: 'string' }] },
  ] } }))
  // Company handbook › Engineering practices › Code review guidelines › DEEP; Team rituals; Roadmap; a draft-only page.
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
    { createOrReplace: { _id: 'w-handbook', _type: 'wiki', title: 'Company handbook', icon: '📘', points: 1, order: 10 } },
    { createOrReplace: { _id: 'w-eng', _type: 'wiki', title: 'Engineering practices', icon: '🛠️', points: 2, parent: ref('w-handbook'), order: 10 } },
    { createOrReplace: { _id: 'w-review', _type: 'wiki', title: 'Code review guidelines', icon: '🔍', points: 3, parent: ref('w-eng'), order: 10 } },
    { createOrReplace: { _id: 'w-deep', _type: 'wiki', title: DEEP, icon: '♿', stage: 'final', points: 4, parent: ref('w-review'), order: 10 } },
    { createOrReplace: { _id: 'w-rituals', _type: 'wiki', title: 'Team rituals', icon: '🔁', points: 9, parent: ref('w-handbook'), order: 20 } },
    { createOrReplace: { _id: 'w-roadmap', _type: 'wiki', title: 'Roadmap', icon: '🗺️', points: 5, order: 20 } },
    { createOrReplace: { _id: 'drafts.w-ideas', _type: 'wiki', title: 'Draft ideas', points: 7, order: 30 } },
    { createOrReplace: { _id: 'p-1', _type: 'post', title: 'Hello world' } },
  ] } }))
  await ok(api.post(`/v1/projects/${PID}/datasets`, { data: { name: 'staging', visibility: 'private' } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

const apiCtx = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser, mobile: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile })
  const [n, value] = auth.cookie.split('=')
  await context.addCookies([{ name: n, value, url }])
  return { context, page: await context.newPage() }
}
const content = (...rest: string[]) => `/admin/p/${PID}/${DS}/content${rest.length ? `/${rest.join('/')}` : ''}`
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const rootPane = (page: Page) => page.locator('[data-desk-pane^="l:"]').first()
const width = async (page: Page, testId: string) => Math.round((await page.getByTestId(testId).boundingBox())!.width)
const rowTitles = (page: Page) => page.getByTestId('view-title-cell').evaluateAll((els) => els.map((e) => e.querySelector('a')?.textContent ?? ''))
const savedViews = async (api: APIRequestContext) => (await (await api.get(`/v1/views/documents?scope=project:${PID}&dataset=${DS}&type=wiki`)).json()).views as any[]

test('desk: the structure pane collapses for a pages home, "‹ Content" brings it back, leaving the type restores it; locks', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'one pane at a time below 1024 px')
  const { context, page } = await signedIn(browser, false)
  try {
    await page.goto(content())
    await expect(rootPane(page)).toBeVisible()
    await expect(rootPane(page)).not.toHaveAttribute('data-collapsed', /.*/)
    // The lock on the private type's structure item only.
    const wikiItem = rootPane(page).getByRole('link', { name: /^Wiki\s*\(private\)$/ })
    await expect(wikiItem.getByTestId('private-icon')).toBeVisible()
    await expect(rootPane(page).getByRole('link', { name: 'Posts', exact: true }).getByTestId('private-icon')).toHaveCount(0)
    // The dataset switcher: production is public (no lock); staging is private in the menu.
    const ds = page.getByTestId('dataset-switcher')
    await expect(ds.getByTestId('private-icon')).toHaveCount(0)
    await ds.click()
    await expect(page.getByRole('menuitem', { name: /staging/ }).getByTestId('private-icon')).toHaveAttribute('data-kind', 'dataset')
    await page.keyboard.press('Escape')

    await wikiItem.click()
    await expect(page.getByTestId('pages-home')).toBeVisible()
    await expect(rootPane(page)).toHaveAttribute('data-collapsed', 'true')
    const side = page.getByTestId('pages-sidebar')
    await expect(side.getByTestId('private-icon')).toBeVisible()
    await expect(page.getByTestId('pages-database').getByTestId('private-badge')).toBeVisible()
    const back = side.getByTestId('pages-back')
    await expect(back).toHaveText('Content')
    await back.click()
    await expect(rootPane(page)).not.toHaveAttribute('data-collapsed', /.*/)
    await expect(side.getByTestId('pages-back')).toHaveCount(0)
    // Opening a page of the type keeps the structure open as the person left it.
    await side.getByRole('treeitem', { name: 'Roadmap', exact: true }).click()
    await expect(page.getByTestId('editor-title')).toHaveText('Roadmap')
    await expect(rootPane(page)).not.toHaveAttribute('data-collapsed', /.*/)
    // The editor header: a "Private" badge next to the trail.
    await expect(page.getByTestId('editor-title-block').getByTestId('private-badge')).toBeVisible()
    // A classic type: its list opens wide, the structure folded into the breadcrumb (TES-793, TES-822); its crumb shows
    // it again; back to the pages: collapsed again.
    await rootPane(page).getByRole('link', { name: 'Posts', exact: true }).click()
    await expect(page.getByTestId('pages-home')).toHaveCount(0)
    await expect(page.getByTestId('pages-database')).toBeVisible()
    await expect(rootPane(page)).toHaveAttribute('data-folded')
    await page.getByTestId('structure-crumb').first().click()
    await expect(rootPane(page)).not.toHaveAttribute('data-folded', /.*/)
    await rootPane(page).getByRole('link', { name: /^Wiki\s*\(private\)$/ }).click()
    await expect(rootPane(page)).toHaveAttribute('data-collapsed', 'true')
    await page.goto(content('post'))
    await expect(rootPane(page)).toHaveAttribute('data-folded')
    // A private dataset: the lock before its name in the top bar.
    await page.goto(`/admin/p/${PID}/staging/content`)
    await expect(page.getByTestId('dataset-switcher')).toHaveAttribute('data-visibility', 'private')
    await expect(page.getByTestId('dataset-switcher').getByTestId('private-icon')).toBeVisible()
  } finally { await context.close() }
})

test('sidebar: 300 px by default, resized by drag and keyboard (kept after a reload), double-click resets; a tight tree', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the sidebar is a sheet below 1024 px')
  const { context, page } = await signedIn(browser, false)
  try {
    await page.goto(content('wiki', 'w-deep'))
    await expect(page.getByTestId('editor-title')).toHaveText(DEEP)
    await expect.poll(() => width(page, 'pages-sidebar')).toBe(300)
    const handle = page.getByTestId('pages-sidebar-resize')
    await expect(handle).toHaveAttribute('role', 'separator')
    await expect(handle).toHaveAttribute('aria-valuenow', '300')
    await expect(handle).toHaveAttribute('aria-valuemin', '220')
    await expect(handle).toHaveAttribute('aria-valuemax', '480')

    // The depth-3 page shows (its ancestors open) with most of its title; the full title is its tooltip.
    const side = page.getByTestId('pages-sidebar')
    const deep = side.getByRole('treeitem', { name: DEEP })
    await expect(deep).toHaveAttribute('aria-level', '4')
    const title = deep.getByTestId('page-tree-title')
    await expect(title).toHaveAttribute('title', DEEP)
    expect((await title.boundingBox())!.width, 'the deep title keeps its room').toBeGreaterThan(150)
    // Status only for drafts: none on published pages, a dot on the draft-only page.
    await expect(deep.getByTestId('page-status')).toHaveCount(0)
    await expect(side.getByRole('treeitem', { name: 'Draft ideas' }).getByTestId('page-status')).toHaveAttribute('data-status', 'draft')

    // Drag the edge 80 px to the right; kept after a reload.
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + 200, { steps: 4 })
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 200, { steps: 4 })
    await page.mouse.up()
    await expect.poll(() => width(page, 'pages-sidebar')).toBe(380)
    await page.reload()
    await expect(page.getByTestId('editor-title')).toHaveText(DEEP)
    await expect.poll(() => width(page, 'pages-sidebar')).toBe(380)
    // Keyboard: ← twice (16 px each), End to the maximum; kept after a reload.
    await handle.focus()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect(handle).toHaveAttribute('aria-valuenow', '348')
    await page.keyboard.press('End')
    await expect(handle).toHaveAttribute('aria-valuenow', '480')
    await page.reload()
    await expect(page.getByTestId('pages-sidebar-resize')).toHaveAttribute('aria-valuenow', '480')
    // Double-click resets to 300.
    await page.getByTestId('pages-sidebar-resize').dblclick()
    await expect(page.getByTestId('pages-sidebar-resize')).toHaveAttribute('aria-valuenow', '300')
    await expect.poll(() => width(page, 'pages-sidebar')).toBe(300)
  } finally { await context.close() }
})

test('sidebar: hidden with the header buttons, ⌘\\ and the command palette (kept after a reload); the page takes the full width', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the sheet is covered below')
  const { context, page } = await signedIn(browser, false)
  try {
    await page.goto(content('wiki', 'w-eng'))
    await expect(page.getByTestId('editor-title')).toHaveText('Engineering practices')
    await expect(page.getByTestId('pages-sidebar')).toBeVisible()
    const main = () => width(page, 'pages-main')
    const withSidebar = await main()
    // The page header's button hides it: the page grows by the sidebar's width, the trail keeps the page icons.
    await page.getByTestId('pages-sidebar-toggle').click()
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    await expect(page.getByTestId('pages-home')).toHaveAttribute('data-sidebar', 'hidden')
    expect(await main()).toBeGreaterThanOrEqual(withSidebar + 300)
    await expect(page.getByTestId('editor-title-block')).toContainText('📘')
    await page.reload()
    await expect(page.getByTestId('editor-title')).toHaveText('Engineering practices')
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    // "Pages" brings it back; ⌘\ / Ctrl+\ toggles it.
    await page.getByTestId('pages-sidebar-show').click()
    await expect(page.getByTestId('pages-sidebar')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Backslash')
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Backslash')
    await expect(page.getByTestId('pages-sidebar')).toBeVisible()
    // The sidebar's own button, then the database's "Pages" button.
    await page.getByTestId('pages-sidebar-hide').click()
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    await page.goto(content('wiki'))
    await expect(page.getByTestId('pages-database')).toBeVisible()
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    await page.getByTestId('pages-database').getByTestId('pages-sidebar-show').click()
    await expect(page.getByTestId('pages-sidebar')).toBeVisible()
    // The command palette lists the toggle.
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox').fill('page sidebar')
    await page.getByRole('option', { name: /Hide the page sidebar/ }).click()
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Backslash')
    await expect(page.getByTestId('pages-sidebar')).toBeVisible()
  } finally { await context.close() }
})

test('phones: "Pages" opens the sidebar as a sheet from the database and from a page; no sideways scroll', async ({ browser }, info) => {
  test.skip(info.project.name !== 'mobile', 'phone layout')
  const { context, page } = await signedIn(browser, true)
  try {
    await page.goto(content('wiki'))
    await expect(page.getByTestId('pages-database')).toBeVisible()
    await expect(page.getByTestId('pages-sidebar')).toHaveCount(0)
    await page.getByTestId('pages-sidebar-open').click()
    const sheet = page.locator('[data-testid=pages-sheet][data-state=open]')
    await expect(sheet.getByRole('treeitem', { name: 'Company handbook', exact: true })).toBeVisible()
    await noOverflow(page)
    await sheet.getByRole('treeitem', { name: 'Roadmap', exact: true }).click()
    await expect(page.getByTestId('editor-title')).toHaveText('Roadmap')
    await expect(page.getByTestId('editor-title-block').getByTestId('private-badge')).toBeVisible()
    await page.getByTestId('pages-sidebar-open').click()
    await expect(sheet.getByRole('treeitem', { name: 'Roadmap', exact: true })).toHaveAttribute('aria-selected', 'true')
    await noOverflow(page)
  } finally { await context.close() }
})

test('table: Sub-pages show the tree (arrows and keyboard), sort within a level, filters keep ancestors, saved with the view', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  try {
    await page.goto(content('wiki'))
    await expect(page.getByTestId('view-row')).toHaveCount(7)
    // Points ascending first, so the order is known (siblings follow the view's sort).
    await page.getByTestId('view-column').filter({ hasText: 'Points' }).click()
    await page.getByRole('menuitem', { name: 'Sort ascending' }).click()
    // TES-822: Sub-pages is a switch in Display.
    await page.getByTestId('list-display').click()
    const toggle = page.getByTestId('list-display-panel').getByTestId('view-subpages')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('list-display-panel')).toHaveCount(0)
    // Top level only.
    await expect(page.getByTestId('view-table')).toHaveAttribute('role', 'treegrid')
    await expect.poll(() => rowTitles(page)).toEqual(['Company handbook', 'Roadmap', 'Draft ideas'])
    const row = (t: string) => page.getByTestId('view-row').filter({ has: page.getByRole('link', { name: t, exact: true }) })
    await expect(row('Company handbook')).toHaveAttribute('aria-expanded', 'false')
    await row('Company handbook').getByTestId('view-row-toggle').click()
    await expect.poll(() => rowTitles(page)).toEqual(['Company handbook', 'Engineering practices', 'Team rituals', 'Roadmap', 'Draft ideas'])
    await expect(row('Engineering practices')).toHaveAttribute('aria-level', '2')
    // Keyboard on a title cell: → expands, ← collapses.
    const eng = row('Engineering practices').getByTestId('view-title-cell')
    await eng.focus()
    await page.keyboard.press('ArrowRight')
    await expect(row('Code review guidelines')).toHaveAttribute('aria-level', '3')
    await page.keyboard.press('ArrowLeft')
    await expect(row('Code review guidelines')).toHaveCount(0)
    if (mobile) await noOverflow(page)

    // Sort by points, descending: each level sorts on its own (Team rituals 9 before Engineering 2, under the handbook).
    await page.getByTestId('view-column').filter({ hasText: 'Points' }).click()
    await page.getByRole('menuitem', { name: 'Sort descending' }).click()
    await expect.poll(() => rowTitles(page)).toEqual(['Draft ideas', 'Roadmap', 'Company handbook', 'Team rituals', 'Engineering practices'])

    // A filter (Stage is set): the match and its ancestors, which are dimmed context rows, opened to show it.
    await page.getByTestId('view-column').filter({ hasText: 'Stage' }).click()
    await page.getByRole('menuitem', { name: 'Filter' }).click()
    await page.keyboard.press('Escape')
    await expect.poll(() => rowTitles(page)).toEqual(['Company handbook', 'Engineering practices', 'Code review guidelines', DEEP])
    await expect(row('Company handbook')).toHaveAttribute('data-context', 'true')
    await expect(row(DEEP)).not.toHaveAttribute('data-context', /.*/)
    await expect(page.getByTestId('pages-database').getByTestId('list-count')).toHaveText('1 page')

    // Save: the view keeps Sub-pages (nested) after a reload.
    await page.getByTestId('view-actions').click() // TES-825: Save view and Save for me are in the tab's ⋯
    await page.getByTestId('view-save').click()
    await expect.poll(async () => (await savedViews(api)).find((v) => v.kind === 'table')?.nested).toBe(true)
    await page.reload()
    await page.getByTestId('list-display').click()
    await expect(page.getByTestId('list-display-panel').getByTestId('view-subpages')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    await expect.poll(() => rowTitles(page)).toEqual(['Company handbook', 'Engineering practices', 'Code review guidelines', DEEP])
  } finally {
    // Back to the defaults for the other tests.
    for (const v of await savedViews(api)) if (!v.default) await api.delete(`/v1/views/documents/${v.id}?scope=project:${PID}&dataset=${DS}`)
    await api.dispose()
    await context.close()
  }
})
