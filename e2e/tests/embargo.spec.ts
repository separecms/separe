// TES-559: an embargo (options.embargo) in the Studio, at the desktop and phone widths. A project of its own with a
// press release type whose embargo field is "embargoUntil": the editor shows the notice above the publish controls with
// Publish disabled, "Schedule for the embargo time" opens the schedule dialog at that time and schedules the publish,
// the document list marks the draft "Embargoed", and the calendar shows an "Embargo" entry at the embargo time.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
// Three days from now at 10:00 UTC: a whole minute, so the schedule dialog's inputs hold it exactly.
const UNTIL = (() => { const d = new Date(Date.now() + 3 * 86_400_000); d.setUTCHours(10, 0, 0, 0); return d.toISOString() })()

async function project(api: APIRequestContext) {
  const created = await api.post('/v1/projects', { data: { name: uid('Embargo ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${PID}/schema/deploy`, { data: { schema: { types: [
    { name: 'pressRelease', type: 'document', title: 'Press release', options: { embargo: 'embargoUntil' }, fields: [
      { name: 'title', type: 'string', title: 'Title' }, { name: 'embargoUntil', type: 'datetime', title: 'Embargo until' }, { name: 'summary', type: 'text', title: 'Summary' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const id = uid('launch-')
  const draft = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ create: { _id: `drafts.${id}`, _type: 'pressRelease', title: 'Launch on Thursday', embargoUntil: UNTIL } }] } })
  expect(draft.status(), await draft.text()).toBe(200)
  return { PID, id, studio: (path = '') => `/admin/p/${PID}/production${path}`, cleanup: () => api.delete(`/v1/projects/${PID}?confirm=${PID}`) }
}

test('embargo: the notice, Publish disabled, schedule for the embargo time, the list badge and the calendar entry', async ({ page, api }) => {
  const p = await project(api)
  try {
    // The list beside the document marks the draft (TES-822: a type's list alone opens wide on desktop).
    await page.goto(p.studio(`/content/pressRelease/${p.id}`))
    const row = page.getByTestId('desk-list').locator('[data-desk-item]').filter({ hasText: 'Launch on Thursday' })
    await expect(row.getByTestId('row-embargoed')).toBeVisible()
    await expect(row.getByTestId('row-embargoed')).toHaveAttribute('aria-label', /^Embargoed until /)
    await noOverflow(page)

    // The editor: the notice above the publish controls, and Publish disabled with the reason.
    await page.goto(p.studio(`/content/pressRelease/${p.id}`))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    const notice = page.getByTestId('embargo-notice')
    await expect(notice).toContainText('Embargoed until')
    await expect(notice).toContainText('Publish is available then, or schedule it.')
    await expect(page.getByTestId('publish-button')).toBeDisabled()
    await noOverflow(page)

    // Schedule for the embargo time: the dialog opens at that time; scheduling it is accepted.
    await notice.getByTestId('embargo-schedule').click()
    const dialog = page.getByRole('dialog', { name: 'Schedule this document' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Date')).not.toHaveValue('')
    await dialog.getByRole('button', { name: 'Schedule', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(async () => {
      const r = await api.get(`/p/${p.PID}/v1/schedules/production?documentId=${p.id}&state=scheduled`)
      return ((await r.json()).schedules ?? []).map((s: { runAt: string }) => s.runAt)
    }).toEqual([UNTIL])
    // The notice says when it goes live and offers no second schedule; Publish stays disabled.
    await expect(notice).toContainText('Publish is scheduled for')
    await expect(notice.getByTestId('embargo-schedule')).toHaveCount(0)
    await expect(page.getByTestId('publish-button')).toBeDisabled()

    // The calendar marks the embargo time (list layout, the day of the embargo).
    await page.goto(p.studio(`/calendar?view=list&date=${UNTIL.slice(0, 10)}`))
    await expect(page.locator(`[data-testid="calendar-entry"][data-entry="embargo:${p.id}"]`)).toBeVisible()
    await expect(page.locator(`[data-testid="calendar-entry"][data-entry="embargo:${p.id}"]`)).toHaveAttribute('data-kind', 'embargo')
    await noOverflow(page)

    // 375 px: the notice and the footer fit without horizontal scroll.
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto(p.studio(`/content/pressRelease/${p.id}`))
    await expect(page.getByTestId('embargo-notice')).toBeVisible()
    await expect(page.getByTestId('publish-button')).toBeDisabled()
    await noOverflow(page)
  } finally {
    await p.cleanup()
  }
})
