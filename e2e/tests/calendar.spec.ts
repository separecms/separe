// TES-501: the publishing calendar (the calendar module) in the Studio, at the desktop and phone widths. A project of
// its own with a small schema: month, week and list (phones start with the list), colours by status, empty days and
// filters; drag a planned draft to another day and Move to… (the keyboard path); a schedule moves after a
// confirmation; plan a draft on a day; a private iCal feed made and revoked in the Subscribe dialog; the module
// switched off and on for the project.
import { request, type APIRequestContext, type Page } from '@playwright/test'
import { test, expect, uid, seeded } from '../support/fixtures.ts'

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640
const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
// Next month: every day is in the future and in one month grid, whatever today is.
const NEXT = (() => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 8) })()
const day = (n: number) => `${NEXT}${String(n).padStart(2, '0')}`

async function project(api: APIRequestContext) {
  const created = await api.post('/v1/projects', { data: { name: uid('Calendar ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${PID}/schema/deploy`, { data: { schema: { types: [
    { name: 'post', type: 'document', title: 'Post', options: { dates: { published: 'publishedAt', planned: 'plannedFor' } }, fields: [
      { name: 'title', type: 'string', title: 'Title' }, { name: 'publishedAt', type: 'datetime', title: 'Published at' }, { name: 'plannedFor', type: 'date', title: 'Planned for' }] },
    { name: 'page', type: 'document', title: 'Page', fields: [{ name: 'title', type: 'string', title: 'Title' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const cal = `/p/${PID}/v1/calendar/production`
  const plan = async (title: string, date: string) => {
    const r = await api.post(`${cal}/plan`, { data: { type: 'post', title, date } })
    expect(r.status(), await r.text()).toBe(201)
    return (await r.json()).documentId as string
  }
  const doc = async (id: string) => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents?.[0]
  return { PID, cal, plan, doc, studio: (path = '') => `/admin/p/${PID}/production${path}`, cleanup: () => api.delete(`/v1/projects/${PID}?confirm=${PID}`) }
}
const entry = (page: Page, id: string) => page.locator(`[data-testid="calendar-entry"][data-entry="${id}"]`)

test('calendar: month, week and list; colours, empty days, filters and a saved view', async ({ page, api }) => {
  const p = await project(api)
  try {
    const title = uid('Planned ')
    const id = await p.plan(title, day(10))
    const pageId = uid('page-')
    expect((await api.post(`/p/${p.PID}/v1/data/actions/production`, { data: { actions: [
      { actionType: 'sanity.action.document.create', publishedId: pageId, attributes: { _type: 'page', title: 'About us' } }, { actionType: 'sanity.action.document.publish', publishedId: pageId }] } })).ok()).toBe(true)

    // The sidebar has Calendar in the Content section (the sheet on phones).
    await page.goto(p.studio('/content'))
    if (isPhone(page)) { await page.getByRole('button', { name: 'Open navigation' }).click(); await page.getByRole('dialog').locator('[data-nav="calendar"]').click() }
    else await page.getByRole('navigation', { name: 'Project' }).first().locator('[data-nav="calendar"]').click()
    await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible()
    // Phones start with the list; wider screens with the month.
    await expect(page.getByTestId(isPhone(page) ? 'calendar-list' : 'calendar-month')).toBeVisible()
    await expect(page.getByTestId(`calendar-mode-${isPhone(page) ? 'list' : 'month'}`)).toHaveAttribute('data-state', 'on')
    await expect(entry(page, `published:${pageId}`)).toBeVisible() // published today
    await noOverflow(page)

    // Next month: the planned draft, in each layout.
    await page.getByTestId('calendar-next').click()
    await expect(page).toHaveURL(new RegExp(`date=${NEXT}01`))
    await page.getByTestId('calendar-mode-month').click()
    await expect(page.getByTestId('calendar-month')).toBeVisible()
    if (isPhone(page)) {
      // The compact month: a day shows that it holds something; its entries are listed under the grid.
      await page.locator(`[data-testid="calendar-day"][data-date="${day(10)}"]`).click()
      await expect(page.getByTestId('calendar-selected-day')).toContainText(title)
    } else await expect(page.locator(`[data-testid="calendar-day"][data-date="${day(10)}"]`)).toContainText(title)
    await noOverflow(page)
    await page.goto(p.studio(`/calendar?view=week&date=${day(10)}`))
    await expect(page.getByTestId('calendar-week')).toBeVisible()
    await expect(page.getByTestId('calendar-day')).toHaveCount(7)
    await expect(entry(page, `planned:${id}`)).toBeVisible()
    await noOverflow(page)
    await page.getByTestId('calendar-mode-list').click()
    await expect(page.getByTestId('calendar-list')).toBeVisible()
    await expect(entry(page, `planned:${id}`)).toContainText(title)
    await expect(entry(page, `planned:${id}`)).toHaveAttribute('data-status', 'planned')

    // Colour is fixed by status (TES-517 C11): the legend names the statuses, and there is no colour or views menu.
    await expect(page.getByTestId('calendar-legend')).toContainText('Planned')
    await expect(page.getByTestId('calendar-color')).toHaveCount(0)
    await expect(page.getByTestId('calendar-views')).toHaveCount(0)

    // Empty days: every other day of the month has nothing planned.
    await page.getByTestId('calendar-empty-toggle').click()
    await expect(page.locator(`[data-testid="calendar-day"][data-date="${day(11)}"][data-empty]`)).toBeVisible()
    await expect(page.locator(`[data-testid="calendar-day"][data-date="${day(10)}"][data-empty]`)).toHaveCount(0)
    await page.getByTestId('calendar-empty-toggle').click()

    // Filters: another type hides the draft; the filter is in the URL.
    await page.getByTestId('calendar-filter').click()
    await page.getByTestId('calendar-filter-types-page').click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/type=page/)
    await expect(page.getByTestId('calendar-filter-count')).toHaveText('1')
    await expect(entry(page, `planned:${id}`)).toHaveCount(0)
    await expect(page.getByText('Nothing matches these filters')).toBeVisible()
    await page.getByTestId('calendar-clear-filters').click()
    await expect(entry(page, `planned:${id}`)).toBeVisible()

    await noOverflow(page)
  } finally { await p.cleanup() }
})

test('calendar: drag a planned draft, Move to…, and a schedule that moves after a confirmation', async ({ page, api }) => {
  const p = await project(api)
  try {
    const title = uid('Movable ')
    const id = await p.plan(title, day(10))
    const scheduled = await p.plan(uid('Scheduled '), day(20))
    const s = await api.post(`/p/${p.PID}/v1/schedules/production`, { data: { documentId: scheduled, action: 'publish', at: `${day(15)}T12:00:00Z` } })
    expect(s.status(), await s.text()).toBe(201)
    const scheduleId = (await s.json()).id as string

    if (!isPhone(page)) {
      // Drag the card to the 12th: drop once the day is the target.
      await page.goto(p.studio(`/calendar?view=month&date=${day(10)}`))
      const chip = entry(page, `planned:${id}`)
      await expect(chip).toHaveAttribute('data-movable', 'true')
      const target = page.locator(`[data-testid="calendar-day"][data-date="${day(12)}"]`)
      const from = (await chip.boundingBox())!
      await page.mouse.move(from.x + 20, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(from.x + 30, from.y + from.height / 2 + 12, { steps: 3 })
      await expect.poll(async () => {
        const at = (await target.boundingBox())!
        await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 5 })
        return target.getAttribute('data-over')
      }).toBe('true')
      await page.mouse.up()
      await expect.poll(async () => (await p.doc(id))?.plannedFor).toBe(day(12))
      await expect(target).toContainText(title)
      await expect(page.getByText('Planned date moved')).toBeVisible()
    }

    // Move to… from the entry: the path for the keyboard and for phones.
    await page.goto(p.studio(`/calendar?view=list&date=${day(10)}`))
    await expect(entry(page, `planned:${id}`)).toBeVisible()
    await entry(page, `planned:${id}`).getByTestId('calendar-entry-menu').click()
    await page.getByTestId('calendar-entry-move').click()
    const dialog = page.getByTestId('calendar-move-dialog')
    await expect(dialog).toContainText(title)
    await dialog.getByLabel('Date').fill(day(18))
    await dialog.getByTestId('calendar-move-submit').click()
    await expect.poll(async () => (await p.doc(id))?.plannedFor).toBe(day(18))
    await expect(page.locator(`[data-testid="calendar-day"][data-date="${day(18)}"]`)).toContainText(title)

    // A scheduled publish asks first; Cancel leaves it, Move reschedules it.
    const row = entry(page, `schedule:${scheduleId}`)
    await expect(row).toHaveAttribute('data-status', 'scheduled')
    const runAt = async () => (await (await api.get(`/p/${p.PID}/v1/schedules/production?documentId=${scheduled}`)).json()).schedules[0].runAt as string
    const before = await runAt()
    await row.getByTestId('calendar-entry-menu').click()
    await page.getByTestId('calendar-entry-move').click()
    await dialog.getByLabel('Date').fill(day(16))
    await dialog.getByTestId('calendar-move-submit').click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('Move this scheduled publish?')
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    expect(await runAt()).toBe(before)
    await dialog.getByTestId('calendar-move-submit').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Move' }).click()
    await expect(page.getByText('Rescheduled')).toBeVisible()
    await expect.poll(runAt).not.toBe(before)
    expect((await runAt()).slice(0, 10)).toBe(day(16))
    // A day in the past is refused by the server, with its message.
    await expect(dialog).toHaveCount(0)
    await entry(page, `schedule:${scheduleId}`).getByTestId('calendar-entry-menu').click()
    await page.getByTestId('calendar-entry-move').click()
    await dialog.getByLabel('Date').fill('2020-01-01')
    await dialog.getByTestId('calendar-move-submit').click()
    await expect(page.getByText(/is in the past/)).toBeVisible()
    await noOverflow(page)
  } finally { await p.cleanup() }
})

test('calendar: plan a draft on a day', async ({ page, api }) => {
  const p = await project(api)
  try {
    await page.goto(p.studio(`/calendar?view=${isPhone(page) ? 'list' : 'month'}&date=${day(10)}`))
    // An empty month says so and offers to plan.
    await expect(page.getByText('Nothing this month')).toBeVisible()
    if (isPhone(page)) await page.getByTestId('calendar-plan').click()
    else {
      const cell = page.locator(`[data-testid="calendar-day"][data-date="${day(14)}"]`)
      await cell.hover()
      await cell.getByTestId('calendar-plan-day').click()
    }
    const dialog = page.getByTestId('calendar-plan-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('calendar-plan-type')).toContainText('Post')
    const title = uid('Idea ')
    await dialog.getByTestId('calendar-plan-title').fill(title)
    await dialog.getByLabel('Planned for').fill(day(14))
    await dialog.getByTestId('calendar-plan-submit').click()
    await expect(page.getByText('Draft planned')).toBeVisible()
    await expect(page.locator(`[data-testid="calendar-day"][data-date="${day(14)}"]`)).toContainText(title)
    const listed = (await (await api.get(`${p.cal}?from=${day(14)}&to=${day(14)}`)).json()).entries as { id: string; title: string; kind: string; field: string }[]
    expect(listed.map((e) => [e.title, e.kind, e.field])).toEqual([[title, 'planned', 'plannedFor']])
    // The entry's card opens the draft in the editor.
    if (!isPhone(page)) {
      await entry(page, listed[0].id).click()
      await page.getByTestId('calendar-entry-open').click()
      await expect(page.getByTestId('editor-footer')).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title)
    }
    await noOverflow(page)
  } finally { await p.cleanup() }
})

test('calendar: a private iCal feed, made and revoked in the Subscribe dialog', async ({ page, api }) => {
  const p = await project(api)
  const anonymous = await request.newContext({ baseURL: seeded.url })
  try {
    const title = uid('Feed post ')
    await p.plan(title, day(10))
    await page.goto(p.studio('/calendar'))
    await page.getByTestId('calendar-subscribe').click()
    const dialog = page.getByTestId('calendar-feed-dialog')
    const name = uid('Feed ')
    await dialog.getByTestId('calendar-feed-name').fill(name)
    await dialog.getByTestId('calendar-feed-create').click()
    const url = await dialog.getByTestId('calendar-feed-url').inputValue()
    expect(url).toMatch(/\/calendar-feed\/cal_[A-Za-z0-9_-]+\.ics$/)
    await expect(dialog.getByTestId('calendar-feed-list')).toContainText(name)
    await noOverflow(page)
    // The address needs no sign-in and serves the calendar as iCal.
    const ics = await anonymous.get(new URL(url).pathname)
    expect(ics.status()).toBe(200)
    expect(ics.headers()['content-type']).toContain('text/calendar')
    expect(await ics.text()).toContain(`SUMMARY:Planned: ${title}`)
    await page.keyboard.press('Escape')

    // TES-517 C11: the Subscribe dialog lists the feed (Account › Sessions does not); Revoke ends it.
    await page.reload()
    await page.getByTestId('calendar-subscribe').click()
    const row = dialog.getByTestId('calendar-feed-list').getByRole('listitem').filter({ hasText: name })
    await expect(row).toBeVisible()
    await row.getByTestId('calendar-feed-revoke').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
    await expect(page.getByText('Feed revoked')).toBeVisible()
    await expect(row).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.goto('/admin/account/sessions')
    await expect(page.getByTestId('account-feeds')).toHaveCount(0)
    expect((await anonymous.get(new URL(url).pathname)).status()).toBe(404)
  } finally { await anonymous.dispose(); await p.cleanup() }
})

test('calendar off for a project: no navigation item, the page says so, the API answers 404; on again: it is back', async ({ page, api }) => {
  const p = await project(api)
  const navHas = async () => {
    if ((page.viewportSize()?.width ?? 1440) < 1024) {
      await page.getByRole('button', { name: 'Open navigation' }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      const n = await dialog.locator('[data-nav="calendar"]').count()
      await page.keyboard.press('Escape')
      return n > 0
    }
    await expect(page.getByRole('navigation', { name: 'Project' }).first()).toBeVisible()
    return (await page.getByRole('navigation', { name: 'Project' }).first().locator('[data-nav="calendar"]').count()) > 0
  }
  const set = async (on: boolean) => expect((await api.patch(`/v1/projects/${p.PID}/modules`, { data: { modules: { calendar: on } } })).status()).toBe(200)
  try {
    await page.goto(p.studio('/content'))
    expect(await navHas()).toBe(true)
    await set(false)
    await page.goto(p.studio('/calendar'))
    await expect(page.getByTestId('module-off')).toHaveAttribute('data-module', 'calendar')
    await expect(page.getByText('module_disabled')).toHaveCount(0)
    expect(await navHas()).toBe(false)
    const off = await api.get(p.cal)
    expect([off.status(), (await off.json()).error.code]).toEqual([404, 'module_disabled'])
    await set(true)
    await page.goto(p.studio('/calendar'))
    await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible()
    expect(await navHas()).toBe(true)
    expect((await api.get(p.cal)).status()).toBe(200)
  } finally { await p.cleanup() }
})
