// TES-522: the calendar, timeline, map, chart and record layouts of a type's views, and the database header (cover and
// description; 0.77: the type's, the same in every view), at the desktop and phone widths. A project of its own: events with dates, places, kinds and prices, a
// private type, and a viewer. Dragging (or Move to…, or the arrow keys) changes dates as a draft edit; a viewer cannot
// move or create; the layouts load lazily (the desk's list does not fetch their code); no page overflows at 375 px.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid, seeded, adminApi } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

test.use({ timezoneId: 'UTC' })

const DS = 'production'
const PASSWORD = 'layouts-password-1'
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'horizontal overflow').toBeLessThanOrEqual(1)
// Next month: every day in one month grid, whatever today is.
const NEXT = (() => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 8) })()
const day = (n: number) => `${NEXT}${String(n).padStart(2, '0')}`
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

let PID = ''
let viewer = ''
const studio = (path = '') => `/admin/p/${PID}/${DS}${path}`
const views = (id: string) => `/v1/views/documents/${id}?scope=project:${PID}&dataset=${DS}`

test.beforeAll(async () => {
  const api = await adminApi()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  PID = (await (await ok(api.post('/v1/projects', { data: { name: uid('Layouts ') } }))).json()).project.id
  await ok(api.post(`/v1/projects/${PID}/schema/deploy`, { data: { schema: { types: [
    { name: 'event', type: 'document', title: 'Events', description: 'Talks, parties and trips.', fields: [
      { name: 'title', type: 'string', title: 'Title', validation: { required: true } }, { name: 'starts', type: 'date', title: 'Starts' }, { name: 'ends', type: 'date', title: 'Ends' },
      { name: 'at', type: 'datetime', title: 'At' }, { name: 'place', type: 'geopoint', title: 'Place' },
      { name: 'kind', type: 'string', title: 'Kind', options: { list: [{ value: 'talk', title: 'Talk' }, { value: 'party', title: 'Party' }] } }, { name: 'price', type: 'number', title: 'Price' },
    ] },
    { name: 'vault', type: 'document', title: 'Vault', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'due', type: 'date', title: 'Due' }] },
  ] } } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
    { createOrReplace: { _id: 'e-talk', _type: 'event', title: 'Opening talk', starts: day(3), ends: day(5), at: `${day(3)}T09:00:00Z`, place: { _type: 'geopoint', lat: 48.14, lng: 17.1 }, kind: 'talk', price: 10 } },
    { createOrReplace: { _id: 'e-party', _type: 'event', title: 'Summer party', starts: day(10), ends: day(12), at: `${day(10)}T18:00:00Z`, place: { _type: 'geopoint', lat: 48.2, lng: 16.37 }, kind: 'party', price: 20 } },
    { createOrReplace: { _id: 'e-trip', _type: 'event', title: 'Mountain trip', starts: day(20), kind: 'talk', price: 5 } },
    { createOrReplace: { _id: 'e-none', _type: 'event', title: 'Someday event' } },
    // 23:30 UTC: the next day in Bratislava (the project's zone), the same day in New York (a browser's zone).
    { createOrReplace: { _id: 'e-late', _type: 'event', title: 'Late show', at: `${day(15)}T23:30:00Z` } },
    { createOrReplace: { _id: 'v-1', _type: 'vault', title: 'Secret plan', due: day(7) } },
  ] } }))
  for (const [id, v] of Object.entries({
    'ev-cal': { type: 'event', name: 'Calendar', kind: 'calendar', date: 'starts', columns: ['kind'] },
    'ev-tl': { type: 'event', name: 'Timeline', kind: 'timeline', date: 'starts', endDate: 'ends' },
    'ev-map': { type: 'event', name: 'Map', kind: 'map', geo: 'place', columns: ['kind'] },
    'ev-chart': { type: 'event', name: 'Chart', kind: 'chart', chart: { by: 'kind', sum: 'price' } },
    'ev-record': { type: 'event', name: 'Record', kind: 'record', columns: ['kind', 'starts', 'price'] },
    'ev-table': { type: 'event', name: 'Table', kind: 'table', columns: ['starts', 'kind'] },
    'ev-at': { type: 'event', name: 'At', kind: 'calendar', date: 'at' },
    'ev-party-record': { type: 'event', name: 'Party record', kind: 'record', columns: ['kind', 'price'], filter: [{ field: 'kind', op: '==', value: 'party' }] },
    'vault-cal': { type: 'vault', name: 'Due', kind: 'calendar', date: 'due' },
  })) await ok(api.put(views(id), { data: v }))
  // The project's time zone: calendars and timelines place documents on its days (the browser here is UTC or New York).
  await ok(api.patch(`/v1/projects/${PID}`, { data: { settings: { timeZone: 'Europe/Bratislava' } } }))
  viewer = `${uid('viewer-')}@layouts.test`
  await ok(api.post('/v1/instance/users', { data: { email: viewer, name: 'Layout viewer', password: PASSWORD } }))
  await ok(api.post(`/v1/projects/${PID}/members`, { data: { email: viewer, role: 'viewer' } }))
  await api.dispose()
})
test.afterAll(async () => { const api = await adminApi(); await api.delete(`/v1/projects/${PID}?confirm=${PID}`); await api.dispose() })

async function draftOf(api: APIRequestContext, id: string) {
  const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_id == $id][0]', params: { id: `drafts.${id}` }, perspective: 'raw' } })
  return (await r.json()).result as Record<string, any> | null
}
/** The full-width database on desktop, the desk pane on phones. */
const open = (page: Page, view: string, type = 'event') => page.goto(studio(`/content/${type}?view=${view}`))

test('calendar: the month and the week, drag a document to another day, Move to…, and the undated ones', async ({ page, api }) => {
  await open(page, 'ev-cal')
  const cal = page.getByTestId('view-calendar')
  await expect(cal).toBeVisible()
  await expect(page.getByTestId('layout-missing')).toContainText('2 matching documents have no starts')
  await page.getByTestId('view-calendar-next').click()
  const entry = (id: string) => cal.locator(`[data-testid="calendar-entry"][data-entry="${id}"]`)
  if (!isPhone(page)) {
    await expect(entry('e-talk')).toHaveAttribute('data-movable', 'true')
    const target = cal.locator(`[data-testid="calendar-day"][data-date="${day(8)}"]`)
    const from = (await entry('e-talk').boundingBox())!
    await page.mouse.move(from.x + 20, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + 30, from.y + from.height / 2 + 12, { steps: 3 })
    await expect.poll(async () => {
      const at = (await target.boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 5 })
      return target.getAttribute('data-over')
    }).toBe('true')
    await page.mouse.up()
    // A draft edit: the published document keeps its day until it is published.
    await expect.poll(async () => (await draftOf(api, 'e-talk'))?.starts).toBe(day(8))
    await expect(target).toContainText('Opening talk')
    await page.getByTestId('view-calendar-mode').getByText('Week').click()
    await expect(cal.getByTestId('calendar-week')).toBeVisible()
  } else {
    // Phones: the compact month, a day's entries under it, Move to… from the entry's card.
    await expect(cal).toHaveAttribute('data-compact', 'true')
    await cal.locator(`[data-testid="calendar-day"][data-date="${day(10)}"]`).click()
    await entry('e-party').click()
    await page.getByTestId('calendar-entry-move').click()
    const dialog = page.getByTestId('calendar-move-dialog')
    await dialog.getByLabel('Date').fill(day(14))
    await dialog.getByTestId('calendar-move-submit').click()
    await expect.poll(async () => (await draftOf(api, 'e-party'))?.starts).toBe(day(14))
  }
  await noOverflow(page)
})

test('timeline: bars from start to end, zoom, drag and the arrow keys change the dates', async ({ page, api }) => {
  await open(page, 'ev-tl')
  const tl = page.getByTestId('view-timeline')
  await expect(tl).toBeVisible()
  await tl.getByTestId('view-timeline-next').click()
  const bar = (id: string) => tl.locator(`[data-testid="view-timeline-row"][data-id="${id}"]`).getByTestId('view-timeline-bar')
  await expect(bar('e-trip')).toHaveAttribute('data-start', day(20))
  await expect(bar('e-trip')).toHaveAttribute('data-end', day(20)) // no end: a one-day bar
  // The keyboard: Shift+→ twice makes the trip end two days later (saved a moment after the last key).
  await bar('e-trip').focus()
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(async () => (await draftOf(api, 'e-trip'))?.ends, { timeout: 8000 }).toBe(plus(day(20), 2))
  if (!isPhone(page)) {
    // Drag the party three days later: both dates move.
    const party = bar('e-party')
    const before = await party.getAttribute('data-start')
    const box = (await party.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 3 * 28, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    expect(before).toBe(day(10))
    await expect.poll(async () => { const d = await draftOf(api, 'e-party'); return [d?.starts, d?.ends] }).toEqual([plus(day(10), 3), plus(day(12), 3)])
  }
  await tl.getByTestId('view-timeline-zoom-quarter').click()
  await expect(tl).toHaveAttribute('data-zoom', 'quarter')
  await noOverflow(page)
})

test('map: pins of the location field, the places as links, and the documents without one', async ({ page }) => {
  await open(page, 'ev-map')
  const map = page.getByTestId('view-map')
  await expect(map.getByTestId('view-map-place')).toHaveCount(2)
  await expect(page.getByTestId('layout-missing')).toContainText('3 matching documents have no place')
  if (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
    await expect(map.locator('.separe-pin')).toHaveCount(2)
    await expect(map.locator('.separe-pin').first()).toHaveAttribute('aria-label', /: open the document$/)
  } else await expect(map.getByTestId('map-error')).toBeVisible()
  await map.getByTestId('view-map-place').filter({ hasText: 'Summer party' }).getByRole('link').click()
  await expect(page).toHaveURL(/e-party/)
  await noOverflow(page)
})

test('chart: the sum of a number field per kind, as bars and as a line, with the exact numbers in a ranked list', async ({ page }) => {
  await open(page, 'ev-chart')
  const chart = page.getByTestId('view-chart')
  await expect(chart.getByTestId('view-chart-summary')).toContainText('Sum of Price by Kind')
  const rows = chart.getByTestId('view-chart-row')
  await expect(rows).toHaveText([/Talk\s*15\s*2 /, /Party\s*20\s*1 /, /No value\s*0\s*2 /]) // TES-863: the sum, then the document count
  await expect(chart.getByTestId('view-chart-canvas')).toBeVisible()
  if (!isPhone(page)) {
    await page.getByTestId('list-display').click() // TES-822: the layout's options are in Display
    await page.getByTestId('list-display-panel').getByTestId('view-chart-type-line').click()
    await expect(chart).toHaveAttribute('data-type', 'line')
    await page.keyboard.press('Escape')
  }
  await noOverflow(page)
})

test('record: creates a draft document with the values; a required field is checked first', async ({ page, api }) => {
  await open(page, 'ev-record')
  const form = page.getByTestId('view-record')
  await expect(form).toBeVisible()
  await form.getByTestId('view-record-submit').click()
  await expect(form.getByText('Required').first()).toBeVisible()
  const title = uid('Form event ')
  await form.getByRole('textbox', { name: 'Title' }).fill(title)
  await form.getByRole('spinbutton', { name: 'Price' }).fill('42')
  await form.getByTestId('view-record-submit').click()
  await expect(page.getByText(`Created “${title}”`)).toBeVisible()
  await expect.poll(async () => {
    const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_type == "event" && title == $t][0]{price}', params: { t: title }, perspective: 'drafts' } })
    return (await r.json()).result?.price
  }).toBe(42)
  await expect(form.getByRole('textbox', { name: 'Title' })).toHaveValue('')
  await noOverflow(page)
})

test('header: add a description and a cover in place; they belong to the type, the same in every view', async ({ page, api }) => {
  test.skip(isPhone(page), 'the full-width database (desktop); the header shows on phones in the page layouts too')
  const name = `${uid('cover-')}.png`
  const up = await api.post(`/p/${PID}/v1/assets/images/${DS}?filename=${name}`, { data: png(64, 32), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBe(true)
  await page.goto(studio('/content/event?view=ev-table'))
  const header = page.getByTestId('database-header')
  // The type's description shows until the database has its own; editing starts from it.
  await expect(header.getByTestId('database-description')).toHaveText('Talks, parties and trips.')
  await header.getByTestId('database-description').click()
  const input = header.getByTestId('database-description-input')
  await input.fill('Everything on this year.')
  await input.press('ControlOrMeta+Enter')
  await expect(header.getByTestId('database-description')).toHaveText('Everything on this year.')
  const head = `/v1/projects/${PID}/datasets/${DS}/types/event/header`
  await expect.poll(async () => (await (await api.get(head)).json()).header?.description).toBe('Everything on this year.')
  expect((await (await api.get(views('ev-table'))).json()).view.header).toBeUndefined()
  await header.getByTestId('database-cover-menu').click()
  await page.getByTestId('database-cover-library').click()
  const picker = page.getByRole('dialog', { name: 'Select an image' })
  await picker.getByLabel('Search assets').fill(name)
  await picker.getByRole('button', { name: new RegExp(`^${name}`) }).click()
  await expect(header.getByTestId('database-cover-image')).toBeVisible()
  await expect.poll(async () => (await (await api.get(head)).json()).header?.cover).toMatch(/^image-/)
  // Every view shows the same header.
  await page.getByTestId('view-tabs').getByRole('tab', { name: /Chart/ }).click()
  await expect(header.getByTestId('database-description')).toHaveText('Everything on this year.')
  await expect(header.getByTestId('database-cover-image')).toBeVisible()
  // An empty description hides the type's; the cover is removed from the menu.
  await header.getByTestId('database-description').click()
  await header.getByTestId('database-description-input').fill('')
  await header.getByTestId('database-description-input').press('ControlOrMeta+Enter')
  await expect(header.getByTestId('database-description')).toHaveCount(0)
  await expect.poll(async () => (await (await api.get(head)).json()).header).toEqual(expect.objectContaining({ description: '' }))
  await header.getByTestId('database-cover-menu').click()
  await page.getByTestId('database-cover-remove').click()
  await expect(header.getByTestId('database-cover')).toHaveCount(0)
  await expect.poll(async () => (await (await api.get(head)).json()).header).toEqual({ description: '' })
  await api.patch(head, { data: { description: null } })
})

test('permissions: a viewer cannot drag, move or create; the private type works for its readers', async ({ browser, page }) => {
  const mobile = isPhone(page)
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, timezoneId: 'UTC', viewport: page.viewportSize()!, isMobile: mobile, hasTouch: mobile })
  try {
    expect((await context.request.post('/v1/auth/login', { data: { email: viewer, password: PASSWORD } })).ok()).toBe(true)
    const v = await context.newPage()
    await open(v, 'ev-cal')
    await v.getByTestId('view-calendar-next').click()
    await v.getByTestId('view-calendar').locator(`[data-testid="calendar-day"][data-date="${day(3)}"]`).click() // phones: the day's entries
    await expect(v.getByTestId('view-calendar').locator('[data-testid="calendar-entry"]').first()).toBeAttached()
    await expect(v.locator('[data-testid="calendar-entry"][data-movable]')).toHaveCount(0)
    await expect(v.getByTestId('calendar-plan-day')).toHaveCount(0)
    await open(v, 'ev-tl')
    await v.getByTestId('view-timeline-next').click()
    await expect(v.getByTestId('view-timeline-bar').first()).toBeVisible()
    await expect(v.locator('[data-testid="view-timeline-bar"][data-movable]')).toHaveCount(0)
    await open(v, 'ev-record')
    await expect(v.getByTestId('view-record-denied')).toBeVisible()
    await noOverflow(v)
  } finally { await context.close() }
  // The owner reads the private type: its calendar shows the document.
  await open(page, 'vault-cal', 'vault')
  await page.getByTestId('view-calendar-next').click()
  await page.getByTestId('view-calendar').locator(`[data-testid="calendar-day"][data-date="${day(7)}"]`).click() // phones: the day's entries
  await expect(page.getByTestId('view-calendar').locator('[data-testid="calendar-entry"][data-entry="v-1"]')).toBeAttached()
})

test('add view and layout: a new view of each layout starts with fitting fields; switching a view to a timeline is saved', async ({ page, api }) => {
  await page.goto(studio('/content/vault')) // the wide list; the private type has a date but no location
  // Add view is at the end of the view tabs (in the pane it is in the list's menu, TES-636).
  await page.getByTestId('view-add').click()
  // TES-825: without a location field the map is not offered; the others can be added.
  await expect(page.getByTestId('view-add-map')).toHaveCount(0)
  await expect(page.getByTestId('view-add-calendar')).toBeVisible() // the type has a date
  await page.getByTestId('view-add-chart').click()
  await expect(page.getByTestId('view-chart')).toBeVisible()
  await expect(page.getByTestId('view-chart-summary')).toContainText('Documents by Status')
  // Display: switch the view to a timeline and pick its fields there; Save view keeps it.
  await page.getByTestId('list-display').click()
  const panel = page.getByTestId('list-display-panel')
  await panel.getByTestId('view-layout-timeline').click()
  await expect(panel.getByTestId('view-date-field')).toContainText('Due')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('view-timeline')).toBeVisible()
  await page.getByTestId('view-actions').click() // TES-825: Save view and Save for me are in the tab's ⋯
  await page.getByTestId('view-save').click()
  await expect.poll(async () => {
    const list = (await (await api.get(`/v1/views/documents?scope=project:${PID}&dataset=${DS}&type=vault`)).json()).views as { kind: string; date?: string }[]
    return list.filter((v) => v.kind === 'timeline').map((v) => v.date)
  }).toEqual(['due'])
  await noOverflow(page)
})

test('record view of a filtered view: the filter\'s value starts the form, and a changed value is what is created', async ({ page, api }) => {
  await open(page, 'ev-party-record')
  const form = page.getByTestId('view-record')
  const kind = form.getByRole('combobox', { name: 'Kind' })
  await expect(kind).toContainText('Party')
  await kind.click()
  await page.getByRole('option', { name: 'Talk' }).click()
  const title = uid('Talk not party ')
  await form.getByRole('textbox', { name: 'Title' }).fill(title)
  await form.getByTestId('view-record-submit').click()
  await expect(page.getByText(`Created “${title}”`)).toBeVisible()
  await expect.poll(async () => {
    const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_type == "event" && title == $t][0].kind', params: { t: title }, perspective: 'drafts' } })
    return (await r.json()).result
  }).toBe('talk')
})

test.describe('a browser in New York, a project in Bratislava', () => {
  test.use({ timezoneId: 'America/New_York' })
  test('a calendar places a datetime on the project\'s day and says which zone', async ({ page }) => {
    await open(page, 'ev-at')
    const cal = page.getByTestId('view-calendar')
    await page.getByTestId('view-calendar-next').click()
    await expect(cal.getByTestId('layout-zone')).toHaveText('Days in Europe/Bratislava')
    // 23:30 UTC on the 15th is the 16th in Bratislava (and still the 15th in New York).
    await cal.locator(`[data-testid="calendar-day"][data-date="${day(16)}"]`).click() // phones: the day's entries
    await expect(cal.locator(`[data-testid="calendar-entry"][data-entry="e-late"]`)).toBeAttached()
    if (!isPhone(page)) await expect(cal.locator(`[data-testid="calendar-day"][data-date="${day(16)}"]`)).toContainText('Late show')
    await expect(cal.locator(`[data-testid="calendar-day"][data-date="${day(15)}"]`)).not.toContainText('Late show')
  })
})

test('lazy: the list loads no layout code; a calendar view loads its own', async ({ page }) => {
  const layouts = /\/(CalendarView|TimelineView|MapView|ChartView|FormView)-[\w-]+\.js$/
  const loaded: string[] = []
  page.on('request', (r) => { if (layouts.test(new URL(r.url()).pathname)) loaded.push(new URL(r.url()).pathname) })
  await page.goto(studio('/content/event?view=ev-table'))
  await expect(page.getByText('Opening talk').first()).toBeVisible()
  expect(loaded).toEqual([])
  await page.getByTestId('view-tabs').getByRole('tab', { name: /Calendar/ }).click()
  await expect(page.getByTestId('view-calendar')).toBeVisible()
  expect(loaded.some((u) => u.includes('/CalendarView-'))).toBe(true)
  expect(loaded.some((u) => /MapView|ChartView|FormView|TimelineView/.test(u))).toBe(false)
})
