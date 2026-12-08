// TES-522 (0.77): linked views in a page (the `databaseView` block of rich text). A page shows a view of another
// database in its layout, compact, with Open to the full view; the slash menu inserts one and its panel picks the
// database and the view. A reader who cannot read the view's type, and a deleted view, show a placeholder and never
// rows or counts. The block's code loads with the first linked view: the desk's list and a page without one do not
// fetch it. A project of its own; runs at desktop width and at 375 px (no horizontal page scroll).
// TES-522: a view filtered by "This page" shows the tasks of the page it sits in (and says so in its database); a
// block's own Filter and Sort change the block, not the view.
import { test, expect, uid, adminApi, seeded, type APIRequestContext } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const DS = 'production'
const PASSWORD = 'linked-password-1'
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'horizontal overflow').toBeLessThanOrEqual(1)
const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const linked = (key: string, view: string) => ({ _type: 'databaseView', _key: key, view })
const TODAY = new Date().toISOString().slice(0, 10)
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
/** Every layout but the map (its own spec stubs the map tiles): what a linked view of it shows. */
const LAYOUT_VIEWS: Record<string, Record<string, unknown>> = {
  'tasks-list': { type: 'task', name: 'Reading list', kind: 'list', columns: ['state'] },
  'tasks-gallery': { type: 'task', name: 'Cards', kind: 'gallery', cover: 'none', columns: ['state'] },
  'tasks-calendar': { type: 'task', name: 'Due dates', kind: 'calendar', date: 'due' },
  'tasks-timeline': { type: 'task', name: 'Plan', kind: 'timeline', date: 'due', endDate: 'ends' },
  'tasks-chart': { type: 'task', name: 'Points', kind: 'chart', chart: { by: 'state', sum: 'points' } },
  'tasks-record': { type: 'task', name: 'New task', kind: 'record', columns: ['title', 'state'] },
}

let PID = ''
let api: APIRequestContext
let reader = ''
const ids = { page: '', gone: '', empty: '', plain: '', layouts: '', fallback: '', project: '' }
const studio = (path = '') => `/admin/p/${PID}/${DS}${path}`
const views = (id: string) => `/v1/views/documents/${id}?scope=project:${PID}&dataset=${DS}`

test.beforeAll(async () => {
  api = await adminApi()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  PID = (await (await ok(api.post('/v1/projects', { data: { name: uid('Linked ') } }))).json()).project.id
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    { name: 'project', type: 'document', title: 'Projects', editor: { mode: 'document' }, fields: [
      { name: 'title', type: 'string', title: 'Title' }, { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }, { type: 'databaseView' }] },
    ] },
    { name: 'task', type: 'document', title: 'Tasks', fields: [
      { name: 'title', type: 'string', title: 'Title' }, { name: 'state', type: 'string', title: 'State', options: { list: [{ value: 'todo', title: 'To do' }, { value: 'done', title: 'Done' }] } },
      { name: 'points', type: 'number', title: 'Points' }, { name: 'due', type: 'date', title: 'Due' }, { name: 'ends', type: 'date', title: 'Ends' },
      { name: 'project', type: 'reference', title: 'Project', to: [{ type: 'project' }] }, // TES-522: "This page"
    ] },
  ] } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
    { createOrReplace: { _id: 't1', _type: 'task', title: 'Write the brief', state: 'todo', points: 3, due: TODAY, ends: plus(TODAY, 2) } },
    { createOrReplace: { _id: 't2', _type: 'task', title: 'Ship the launch', state: 'done', points: 5, due: plus(TODAY, 1), ends: plus(TODAY, 4) } },
  ] } }))
  await ok(api.put(views('tasks-table'), { data: { type: 'task', name: 'All tasks', kind: 'table', columns: ['state', 'points'] } }))
  await ok(api.put(views('tasks-board'), { data: { type: 'task', name: 'By state', kind: 'board', groupBy: 'state' } }))
  await ok(api.put(views('tasks-gone'), { data: { type: 'task', name: 'Gone', kind: 'list' } }))
  for (const [id, v] of Object.entries(LAYOUT_VIEWS)) await ok(api.put(views(id), { data: v }))
  const create = async (title: string, body: unknown[]) => {
    const id = uid('p-')
    await ok(api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'project', title, body } }] } }))
    return id
  }
  ids.page = await create('Launch', [block('b1', 'What is left before the launch:'), linked('lv1', 'tasks-table'), block('b2', 'Thanks, everyone.')])
  ids.gone = await create('Old plan', [block('b1', 'The old list:'), linked('lv1', 'tasks-gone')])
  ids.empty = await create('New plan', [block('b1', 'Start here.')])
  ids.plain = await create('Plain page', [block('b1', 'Nothing linked here.')])
  ids.fallback = await create('Default view', [linked('d1', 'default.task.table')]) // task has shared views: no longer a tab
  ids.layouts = await create('Every layout', [block('b1', 'Every layout:'), linked('l1', 'tasks-board'), ...Object.keys(LAYOUT_VIEWS).map((v, i) => linked(`l${i + 2}`, v))])
  await ok(api.delete(views('tasks-gone')))
  // TES-522: a shared view of "the tasks of this page", and a page with it and with a general view to filter in the block.
  await ok(api.put(views('tasks-of-page'), { data: { type: 'task', name: 'Tasks here', kind: 'list', columns: ['state'], filter: [{ field: 'project', op: '==', value: '@page' }] } }))
  ids.project = await create('Website relaunch', [block('b1', 'This project\'s tasks:'), linked('lp1', 'tasks-of-page'), block('b2', 'Every task:'), linked('lp2', 'tasks-table')])
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [{ patch: { id: 't1', set: { project: { _type: 'reference', _ref: ids.project, _weak: true } } } }] } }))
  // A member who reads projects only: the linked view's type is out of reach.
  const role = await ok(api.post(`/v1/projects/${PID}/roles`, { data: { name: 'Project reader', permissions: ['content:read'], types: { read: ['project'] } } }))
  reader = `${uid('reader-')}@linked.test`
  await ok(api.post('/v1/instance/users', { data: { email: reader, name: 'Project reader', password: PASSWORD } }))
  await ok(api.post(`/v1/projects/${PID}/members`, { data: { email: reader, role: (await role.json()).role.id } }))
})
test.afterAll(async () => { await api.delete(`/v1/projects/${PID}?confirm=${PID}`); await api.dispose() })

async function open(page: Page, id: string) {
  await page.goto(studio(`/content/project/${id}`))
  await expect(page.getByTestId('pt-page-editor')).toBeVisible()
}

test('a page shows the linked view\'s rows in its layout; Open goes to the full view', async ({ page }) => {
  await open(page, ids.page)
  const lv = page.getByTestId('linked-view')
  await expect(lv).toHaveAttribute('data-state', 'ready')
  await expect(lv).toHaveAttribute('data-layout', 'table')
  await expect(lv.getByTestId('linked-view-name')).toHaveText('All tasks')
  await expect(lv.getByTestId('linked-view-total')).toHaveText('2 documents')
  await expect(lv.getByRole('link', { name: 'Write the brief', exact: true })).toBeVisible()
  await expect(lv.getByRole('link', { name: 'Ship the launch', exact: true })).toBeVisible()
  await expect(lv.locator('[data-testid=view-column] button')).toHaveCount(0) // the columns have no menus here
  await noSideScroll(page)
  if (!isPhone(page)) await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: test.info().outputPath(`linked-view-${isPhone(page) ? 375 : 1280}.png`), fullPage: false })
  // The keyboard reaches Open; it opens the view in its database.
  const openLink = lv.getByTestId('linked-view-open')
  await openLink.focus()
  await expect(openLink).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/content\/task\?view=tasks-table/)
  await expect(page.getByTestId('view-tabs').getByRole('tab', { name: /All tasks/ })).toHaveAttribute('aria-selected', 'true')
})

test('every layout shows compact in a linked view, without horizontal page scroll', async ({ page }) => {
  await open(page, ids.layouts)
  const block = (layout: string) => page.locator(`[data-testid=linked-view][data-layout=${layout}]`)
  for (const layout of ['board', 'list', 'gallery', 'calendar', 'timeline', 'chart', 'record']) await expect(block(layout), layout).toHaveAttribute('data-state', 'ready')
  await expect(block('board').getByText('Write the brief')).toBeVisible()
  await expect(block('list').getByText('Ship the launch')).toBeVisible()
  await expect(block('gallery').getByText('Write the brief')).toBeVisible()
  await expect(block('calendar').getByText('Write the brief').first()).toBeVisible()
  await expect(block('timeline').getByText('Ship the launch').first()).toBeVisible()
  await expect(block('chart').getByTestId('linked-view-body')).toBeVisible()
  await expect(block('record').getByRole('link', { name: 'Open the form' })).toBeVisible()
  for (const layout of ['calendar', 'timeline', 'board']) {
    // A tall layout stays inside the block: at most its 28rem body plus the header.
    const h = await block(layout).evaluate((el) => el.getBoundingClientRect().height)
    expect(h, layout).toBeLessThanOrEqual(28 * 16 + (isPhone(page) ? 112 : 80)) // TES-522: a phone's header wraps to two lines (Filter, Sort)
  }
  await noSideScroll(page)
  if (!isPhone(page)) await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: test.info().outputPath(`linked-layouts-${isPhone(page) ? 375 : 1280}.png`), fullPage: true })
})

test('the slash menu inserts a linked view; its panel picks the database and the view', async ({ page }) => {
  await open(page, ids.empty)
  const editor = page.getByTestId('pt-page-editor').locator('[contenteditable=true]')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/linked')
  await expect(page.getByTestId('pt-slash-menu')).toBeVisible()
  await page.getByTestId('pt-slash-menu').getByRole('option', { name: /Linked view/ }).click()
  const sheet = page.getByTestId('pt-block-sheet')
  await expect(sheet).toBeVisible()
  // Before a view is picked the block says so.
  await expect(page.getByTestId('linked-view')).toHaveAttribute('data-state', 'empty')
  await sheet.getByTestId('linked-view-type').click()
  await page.getByRole('option', { name: 'Tasks' }).click()
  await sheet.getByTestId('linked-view-view').click()
  await expect(page.getByRole('option', { name: /Gone/ })).toHaveCount(0)
  await page.getByRole('option', { name: /By state/ }).click()
  await sheet.getByRole('button', { name: 'Done' }).click()
  const lv = page.getByTestId('linked-view')
  await expect(lv).toHaveAttribute('data-state', 'ready')
  await expect(lv).toHaveAttribute('data-layout', 'board')
  await expect(lv.getByText('Write the brief')).toBeVisible()
  await expect.poll(async () => {
    const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_id == $id][0].body[_type == "databaseView"].view', params: { id: `drafts.${ids.empty}` }, perspective: 'raw' } })
    return (await r.json()).result
  }, { timeout: 15_000 }).toEqual(['tasks-board'])
  await noSideScroll(page)
})

test('a default view the type no longer lists still shows; Open goes to the type, its panel keeps the choice', async ({ page }) => {
  await open(page, ids.fallback)
  const lv = page.getByTestId('linked-view')
  await expect(lv).toHaveAttribute('data-state', 'ready')
  await expect(lv.getByTestId('linked-view-name')).toHaveText('Table')
  const href = await lv.getByTestId('linked-view-open').getAttribute('href')
  expect(href).toMatch(/\/content\/task(\?full=1)?$/)
  await lv.locator('xpath=ancestor::*[@data-testid="pt-block"]').getByRole('button', { name: /^Edit/ }).click()
  await expect(page.getByTestId('linked-view-view')).toHaveText(/Table/)
  await page.getByTestId('pt-block-sheet').getByRole('button', { name: 'Done' }).click()
})

test('a deleted view shows a placeholder; an editor can choose another view', async ({ page }) => {
  await open(page, ids.gone)
  const lv = page.getByTestId('linked-view')
  await expect(lv).toHaveAttribute('data-state', 'unavailable')
  await expect(lv.getByTestId('linked-view-title')).toHaveText('This view is not available')
  await expect(lv.getByRole('button', { name: 'Choose another view' })).toBeVisible()
  await noSideScroll(page)
})

test('a reader who cannot read the view\'s type sees a placeholder, never rows or counts', async ({ browser, page }) => {
  const mobile = isPhone(page)
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport: page.viewportSize()!, isMobile: mobile, hasTouch: mobile })
  try {
    expect((await context.request.post('/v1/auth/login', { data: { email: reader, password: PASSWORD } })).ok()).toBe(true)
    const r = await context.newPage()
    const rowRequests: string[] = []
    r.on('request', (q) => { if (/\/views\/[^/]+\/rows/.test(q.url())) rowRequests.push(q.url()) })
    await open(r, ids.page)
    const lv = r.getByTestId('linked-view')
    await expect(lv).toHaveAttribute('data-state', 'unavailable')
    await expect(r.getByText('What is left before the launch:')).toBeVisible()
    for (const leak of ['Write the brief', 'Ship the launch', 'All tasks', '2 documents']) await expect(r.getByText(leak)).toHaveCount(0)
    await expect(lv.getByRole('button')).toHaveCount(0) // read-only: nothing to choose
    expect(rowRequests, 'no rows are asked for').toEqual([])
    await noSideScroll(r)
  } finally { await context.close() }
})

test('lazy: the desk\'s list and a page without a linked view do not load its code', async ({ page }) => {
  const chunks: string[] = []
  page.on('request', (q) => { if (/\/assets\/(LinkedView|DatabaseViewInput)-[\w-]+\.js$/.test(q.url())) chunks.push(q.url()) })
  await page.goto(studio('/content/task'))
  await expect(page.getByText('Write the brief').first()).toBeVisible()
  expect(chunks, 'the desk loads neither the block nor its panel').toEqual([])
  // A page whose body allows linked views preloads the small panel input (as for every input its type uses), not the block.
  await open(page, ids.plain)
  await expect(page.getByText('Nothing linked here.')).toBeVisible()
  expect(chunks.filter((u) => /LinkedView-/.test(u)), 'not loaded yet').toEqual([])
  await open(page, ids.page)
  await expect(page.getByTestId('linked-view')).toHaveAttribute('data-state', 'ready')
  expect(chunks.some((u) => /LinkedView-/.test(u)), 'loaded with the first linked view').toBe(true)
})

test('TES-522: a view filtered by This page shows the tasks of the page it sits in; its database says so', async ({ page }) => {
  await open(page, ids.project)
  const here = page.locator('[data-testid=linked-view][data-view=tasks-of-page]')
  await expect(here).toHaveAttribute('data-state', 'ready')
  await expect(here.getByTestId('linked-view-total')).toHaveText('1 document')
  await expect(here.getByText('Write the brief')).toBeVisible()
  await expect(here.getByText('Ship the launch')).toHaveCount(0)
  await noSideScroll(page)
  // In its database the view has no page: it says so instead of showing rows or an error.
  await page.goto(studio('/content/task?view=tasks-of-page&full=1'))
  await expect(page.getByTestId('view-needs-page').first()).toBeVisible()
  await expect(page.getByTestId('view-needs-page').first()).toContainText('the page it is linked in')
  await noSideScroll(page)
})

test('TES-522: Filter and Sort in a linked view\'s header change the block, not the view; This page is a choice', async ({ page }) => {
  await open(page, ids.project)
  const lv = page.locator('[data-testid=linked-view][data-view=tasks-table]')
  await expect(lv).toHaveAttribute('data-state', 'ready')
  await expect(lv.getByTestId('linked-view-total')).toHaveText('2 documents')
  const menu = page.getByTestId('linked-view-filter-menu')
  // On the mobile project the first tap can land while the block's header is still settling: tap until the menu is open.
  await expect(async () => { if (!(await menu.isVisible())) await lv.getByTestId('linked-view-filter').click(); await expect(menu).toBeVisible({ timeout: 1500 }) }).toPass({ timeout: 15_000 })
  await menu.getByTestId('view-filter-add').click()
  await menu.getByRole('combobox', { name: 'Filter 1 field' }).click()
  await page.getByRole('option', { name: /^Project/ }).click()
  await menu.getByRole('combobox', { name: 'Filter 1 value' }).click()
  await page.getByTestId('doc-picker-special').click()
  await expect(menu.getByRole('combobox', { name: 'Filter 1 value' })).toHaveText(/This page/)
  await noSideScroll(page)
  await page.screenshot({ path: test.info().outputPath(`linked-filter-menu-${isPhone(page) ? 375 : 1280}.png`), fullPage: false })
  await page.keyboard.press('Escape')
  await expect(lv.getByTestId('linked-view-total')).toHaveText('1 document')
  await expect(lv.getByTestId('linked-view-filter')).toContainText('1')
  // Sort: the block's own, replacing the view's.
  await lv.getByTestId('linked-view-sort').click()
  await expect(page.getByTestId('linked-view-sort-menu')).toContainText('Last edited first.') // the view has no sort of its own
  await page.getByTestId('linked-view-sort-menu').getByTestId('view-sort-add').click()
  await page.keyboard.press('Escape')
  // The block stores them; the saved view is unchanged.
  await expect.poll(async () => {
    const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_id == $id][0].body[_key == "lp2"][0]{"filter": filter[]{field, op, value}, "sorted": count(sort)}', params: { id: `drafts.${ids.project}` }, perspective: 'raw' } })
    return (await r.json()).result
  }, { timeout: 15_000 }).toEqual({ filter: [{ field: 'project', op: '==', value: '@page' }], sorted: 1 })
  const saved = await (await api.get(views('tasks-table'))).json()
  expect(saved.view.filter).toEqual([])
  if (!isPhone(page)) await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: test.info().outputPath(`linked-this-page-${isPhone(page) ? 375 : 1280}.png`), fullPage: true })
  await noSideScroll(page)
})
