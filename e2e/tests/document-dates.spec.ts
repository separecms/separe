// 0.29: publishing dates in the Studio (the demo's post has options.dates { published: publishedAt, updated: updatedAt };
// author has options.schedule false): a future published date turns Publish into Schedule, a past one back-dates the
// publish, Minor change keeps the updated date, Document info lists the dates, list date filters narrow the list and
// survive a reload, and a type without scheduling shows no Schedule. Runs on desktop and at 375 px.
import { test, expect, studio, uid, groq, createDoc, openDoc, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const post = (title: string, extra: Record<string, unknown> = {}) => ({
  title, slug: { _type: 'slug', current: title.toLowerCase().replace(/[^a-z0-9]+/g, '-') }, author: 'ada-lovelace', _lang: 'en', _sites: ['main'], ...extra,
})
/** Local calendar day `days` from today (YYYY-MM-DD), as the browser sees it. */
const day = (page: Page, days: number) => page.evaluate((n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }, days)

async function pickDate(page: Page, date: string, time: string) {
  await page.getByTestId('editor-footer').getByTestId('publish-date').click()
  const panel = page.getByTestId('publish-date-panel')
  await panel.getByLabel('Pick a date and time').click()
  await panel.getByTestId('publish-date-day').fill(date)
  await panel.getByTestId('publish-date-time').fill(time)
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect(panel).toBeHidden()
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
}

test('a future published date turns Publish into Schedule and creates a schedule', async ({ page, api }) => {
  const id = await createDoc(api, 'post', post(uid('Future ')))
  await openDoc(page, 'post', id)
  const footer = page.getByTestId('editor-footer')
  await expect(footer.getByTestId('publish-date')).toHaveAttribute('aria-label', 'Date: Immediately')
  await expect(footer.getByTestId('publish-button')).toHaveText(/Publish/)
  const tomorrow = await day(page, 1)
  await pickDate(page, tomorrow, '10:30')
  const button = footer.getByTestId('publish-button')
  await expect(button).toHaveText(/Schedule/)
  await expect(button).toHaveAttribute('data-mode', 'schedule')
  await noOverflow(page)
  await button.click()
  await expect(footer.getByTestId('schedule-chip')).toBeVisible()
  // TES-748: the button shows that it is done; another date offers to reschedule.
  await expect(button).toHaveText(/Scheduled/)
  await expect(button).toBeDisabled()
  const expected = await page.evaluate((d) => new Date(`${d}T10:30`).toISOString(), tomorrow)
  const list = (await (await api.get(`/p/${PID}/v1/schedules/production?documentId=${id}&state=scheduled`)).json()).schedules
  expect(list.map((s: { runAt: string; action: string }) => [s.action, s.runAt])).toEqual([['publish', expected]])
  expect(await groq(api, `*[_id == "${id}"][0]`)).toBeNull() // nothing is live yet
  expect(await groq(api, `*[_id == "drafts.${id}"][0].publishedAt`, 'raw')).toBe(expected)
  // Scheduling again at another time replaces the pending schedule.
  await pickDate(page, tomorrow, '11:00')
  await expect(button).toHaveText(/Reschedule/)
  await button.click()
  await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/schedules/production?documentId=${id}&state=scheduled`)).json()).schedules.length).toBe(1)
})

test('a past published date back-dates the publish; Document info shows the dates', async ({ page, api }) => {
  const id = await createDoc(api, 'post', post(uid('Backdated ')))
  await openDoc(page, 'post', id)
  await pickDate(page, '2020-01-15', '09:15')
  const footer = page.getByTestId('editor-footer')
  await expect(footer.getByTestId('publish-button')).toHaveAttribute('data-mode', 'publish')
  await footer.getByTestId('publish-button').click()
  await expect(footer.getByText('Published', { exact: true })).toBeVisible()
  const expected = await page.evaluate(() => new Date('2020-01-15T09:15').toISOString())
  await expect.poll(() => groq(api, `*[_id == "${id}"][0].publishedAt`)).toBe(expected)
  const updated = await groq(api, `*[_id == "${id}"][0].updatedAt`)
  expect(Date.parse(updated)).toBeGreaterThan(Date.parse('2026-01-01'))

  await page.getByTestId('doc-info').click()
  const info = page.getByTestId('doc-info-panel')
  await expect(info.getByTestId('doc-info-created')).toContainText(/\d{4}/)
  await expect(info.getByTestId('doc-info-first-published')).toContainText(/\d{4}/)
  await expect(info.getByTestId('doc-info-published')).toContainText('2020')
  await expect(info.getByTestId('doc-info-updated')).toContainText(/\d{4}/)
  await noOverflow(page)
  await page.keyboard.press('Escape')
})

test('Minor change keeps the updated date; a normal publish moves it', async ({ page, api }) => {
  const id = await createDoc(api, 'post', post(uid('Minor '), { publishedAt: '2026-11-02T09:00:00Z', updatedAt: '2021-03-04T05:06:00.000Z' }))
  await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: id, minorChange: true }] } })
  expect(await groq(api, `*[_id == "${id}"][0].updatedAt`)).toBe('2021-03-04T05:06:00.000Z')
  await openDoc(page, 'post', id)
  const title = page.getByRole('textbox', { name: 'Title', exact: true })
  await title.fill(`${await title.inputValue()} (typo)`)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  const footer = page.getByTestId('editor-footer')
  await footer.getByTestId('publish-menu').click()
  await page.getByTestId('minor-change').click()
  await expect(page.getByTestId('minor-change')).toHaveAttribute('data-state', 'checked')
  await page.keyboard.press('Escape')
  await expect(footer.getByTestId('minor-badge')).toBeVisible()
  await footer.getByTestId('publish-button').click()
  await expect(footer.getByText('Published', { exact: true })).toBeVisible()
  await expect.poll(() => groq(api, `*[_id == "${id}"][0].title`)).toMatch(/\(typo\)$/)
  expect(await groq(api, `*[_id == "${id}"][0].updatedAt`)).toBe('2021-03-04T05:06:00.000Z')
  await expect(footer.getByTestId('minor-badge')).toHaveCount(0) // one publish only

  await title.fill(`${await title.inputValue()} rewritten`)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await footer.getByTestId('publish-button').click()
  // TES-567: posts keep a corrections log, so a republish asks what changed (corrections.spec.ts covers the prompt).
  await page.getByTestId('what-changed').getByRole('textbox', { name: 'What changed' }).fill('We rewrote the title.')
  await page.getByTestId('what-changed-publish').click()
  await expect.poll(async () => Date.parse(await groq(api, `*[_id == "${id}"][0].updatedAt`))).toBeGreaterThan(Date.parse('2026-01-01'))
})

test('a type with options.schedule false offers no Schedule', async ({ page, api }) => {
  const author = await createDoc(api, 'author', { name: uid('No schedule ') })
  await openDoc(page, 'author', author)
  await page.getByTestId('editor-footer').getByTestId('publish-menu').click()
  await expect(page.getByRole('menuitem', { name: 'Unpublish' })).toBeVisible()
  await expect(page.getByTestId('schedule-item')).toHaveCount(0)
  await expect(page.getByTestId('minor-change')).toHaveCount(0) // no updated date on authors
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('editor-footer').getByTestId('publish-date')).toHaveCount(0)
  // A type with scheduling has it.
  const id = await createDoc(api, 'post', post(uid('Has schedule ')))
  await openDoc(page, 'post', id)
  await page.getByTestId('editor-footer').getByTestId('publish-menu').click()
  await expect(page.getByTestId('schedule-item')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('list date filters: Last 7 days and a custom range narrow the list and survive a reload', async ({ page, api }) => {
  const tag = uid('Datefilter')
  const recent = await createDoc(api, 'post', post(`${tag} recent`), { publish: true }) // publishedAt = now
  const old = await createDoc(api, 'post', post(`${tag} old`, { publishedAt: '2019-06-10T12:00:00Z' }), { publish: true })
  // TES-822: the list in its pane beside a document (a type's list alone opens wide on desktop).
  await page.goto(studio(`/content/post/${recent}`))
  const desk = page.getByTestId('desk-list')
  const list = desk.getByTestId('doc-list')
  const search = desk.getByRole('textbox', { name: 'Search documents' })
  await search.fill(tag)
  await expect(list.getByRole('link')).toHaveCount(2)

  // TES-824: the date filter is a dimension of the list's Filter.
  await desk.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Date/ }).click()
  const panel = page.getByTestId('date-filter-panel')
  await expect(panel.getByTestId('date-filter-field')).toContainText('Published date')
  await panel.getByRole('radio', { name: 'Last 7 days' }).click()
  await expect(list.getByRole('link')).toHaveCount(1)
  await expect(list.getByRole('link', { name: new RegExp(`${tag} recent`) })).toBeVisible()
  const chip = desk.getByTestId('filter-chip-date')
  await expect(chip).toContainText('Published date · Last 7 days')
  await expect(page).toHaveURL(/[?&]date=publishedAt%3A7d/)
  await noOverflow(page)

  // Survives a reload with the search (both are in the URL); the date filter keeps the old post out.
  await page.reload()
  await expect(chip).toContainText('Last 7 days')
  await expect(search).toHaveValue(tag)
  await expect(list.getByRole('link', { name: new RegExp(`${tag} recent`) })).toBeVisible()
  await expect(list.getByRole('link', { name: new RegExp(`${tag} old`) })).toHaveCount(0)

  // Custom range around the old post, from the chip.
  await chip.getByRole('button', { name: /^Edit filter/ }).click()
  await panel.getByTestId('date-filter-custom').click()
  await panel.getByLabel('From').fill('2019-06-01')
  await panel.getByLabel('To').fill('2019-06-30')
  await panel.getByTestId('date-filter-apply').click()
  await expect(list.getByRole('link')).toHaveCount(1)
  await expect(list.getByRole('link', { name: new RegExp(`${tag} old`) })).toBeVisible()
  await expect(page).toHaveURL(/date=publishedAt%3A2019-06-01\.\.2019-06-30/)
  // Opening a document keeps the filter in the URL.
  await list.getByRole('link', { name: new RegExp(`${tag} old`) }).click()
  await expect(page).toHaveURL(new RegExp(`${old}\\?(.*&)?date=`))
  await page.goBack()

  // Clear.
  await chip.getByRole('button', { name: 'Remove filter Date' }).click()
  await expect(chip).toHaveCount(0)
  await expect(page).not.toHaveURL(/date=/)
  expect(recent).toBeTruthy()
})

test('the editor footer stays on one row in the default desk layout', async ({ page, api }) => {
  test.skip(page.viewportSize()!.width < 1024, 'phones stack the footer by design')
  // A published document: the longest status badge and an "Edited …" label, the case that wrapped Publish in 0.29.0.
  const id = await createDoc(api, 'post', post(uid('Footer ')))
  expect((await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.publish', draftId: `drafts.${id}`, publishedId: id }] } })).ok()).toBeTruthy()
  await openDoc(page, 'post', id)
  const footer = page.getByTestId('editor-footer')
  const mid = async (testId: string) => { const b = (await footer.getByTestId(testId).boundingBox())!; return b.y + b.height / 2 }
  for (const width of [1024, 1180, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(footer.getByTestId('publish-button')).toBeVisible()
    await expect.poll(async () => Math.abs((await mid('publish-button')) - (await mid('save-indicator'))), { message: `Publish on the first row at ${width} px` }).toBeLessThanOrEqual(4)
    for (const t of ['publish-date', 'publish-menu']) expect(Math.abs((await mid(t)) - (await mid('save-indicator'))), `${t} at ${width} px`).toBeLessThanOrEqual(4)
  }
  await expect(footer.getByRole('button', { name: 'Preview' })).toBeVisible()
})
