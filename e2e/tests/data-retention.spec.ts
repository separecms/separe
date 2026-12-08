// TES-517 (B14): Settings › Data retention lists every log with how long it is kept, edits the days in one place
// (saved where they were) and holds the revision history options that were in General. Desktop and 375 px.
import { test, expect, studio, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

async function noHorizontalScroll(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])
  expect(sw, 'horizontal overflow').toBeLessThanOrEqual(cw)
}
const row = (page: Page, id: string) => page.locator(`[data-testid="retention-row"][data-id="${id}"]`)

test('Data retention: one list of every log; the days are edited here and saved where they were', async ({ page, api }) => {
  const before = (await (await api.get(`/v1/projects/${PID}/retention`)).json()).items as { id: string; days: number | null }[]
  const emailDays = before.find((i) => i.id === 'email')!.days!
  const keepLast = (before.find((i) => i.id === 'history') as { keepLast?: { value: number } } | undefined)?.keepLast?.value ?? 50
  try {
    await page.goto(studio('/settings/retention'))
    await expect(page.getByRole('heading', { name: 'Data retention', level: 1 })).toBeVisible()
    const table = page.getByRole('table', { name: 'Data retention' })
    for (const id of ['activity', 'email', 'history', 'trash', 'webhooks']) await expect(row(page, id), id).toBeVisible()
    await expect(row(page, 'webhooks')).toContainText('30 days')
    await expect(row(page, 'webhooks')).toContainText('Fixed')
    await expect(row(page, 'trash')).toContainText('Follows revision history')
    await expect(table.getByRole('link', { name: 'Open Activity log' })).toHaveAttribute('href', /\/activity$/)
    await noHorizontalScroll(page)

    // Nothing to save yet; an invalid value is explained and blocks the save.
    const save = page.getByTestId('retention-save')
    await expect(save).toBeDisabled()
    const email = page.getByLabel('Email log: days kept')
    await expect(email).toHaveValue(String(emailDays))
    await email.fill('0')
    await expect(row(page, 'email').getByRole('alert')).toContainText('From 1 to 365 days')
    await expect(save).toBeDisabled()
    const next = emailDays === 21 ? 22 : 21
    await email.fill(String(next))
    await expect(save).toHaveText('Save 1 change')
    await save.click()
    await expect(page.getByText('Retention saved')).toBeVisible()
    await expect(save).toBeDisabled()
    // Saved in the email settings, where the value lives; the email settings show it with a link back.
    expect((await (await api.get(`/v1/projects/${PID}/email`)).json()).settings.log.retentionDays).toBe(next)
    await page.goto(studio('/settings/email'))
    const kept = page.getByTestId('kept-for')
    await expect(kept).toContainText(`${next} days`)
    await kept.getByRole('link', { name: 'Change in Data retention' }).click()
    await expect(page.getByRole('heading', { name: 'Data retention', level: 1 })).toBeVisible()

    // Revision history: the age limit is a row; what always stays and the grouping are below, with the clean-up.
    const history = page.locator('#revision-history')
    const keep = history.getByLabel('Always keep the newest (per document)')
    await expect(keep).toHaveValue(String(keepLast))
    await expect(history.getByLabel('Group autosaves within (minutes)')).toHaveValue(/\d+/)
    // TES-527: what always stays is saved through the retention route, like the days (PATCH …/retention historyKeepLast).
    const nextKeep = keepLast === 40 ? 41 : 40
    await keep.fill(String(nextKeep))
    await history.getByTestId('history-save').click()
    await expect(page.getByText('Revision history saved')).toBeVisible()
    const after = (await (await api.get(`/v1/projects/${PID}/retention`)).json()).items.find((i: { id: string }) => i.id === 'history')
    expect(after.keepLast.value).toBe(nextKeep)
    await expect(row(page, 'history')).toContainText(`newest ${nextKeep} revisions`)
    await expect(history.getByTestId('retention-last-run')).toBeVisible()
    await history.getByRole('button', { name: 'Clean up now…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Clean up old revisions' })
    await expect(dialog.getByTestId('retention-plan')).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await noHorizontalScroll(page)
  } finally {
    await api.patch(`/v1/projects/${PID}/retention`, { data: { email: emailDays, historyKeepLast: keepLast } })
  }
})

test('General links to Data retention instead of holding the history options', async ({ page }) => {
  await page.goto(studio('/settings/general'))
  await expect(page.getByRole('heading', { name: 'General', level: 1 })).toBeVisible()
  await expect(page.getByLabel('Always keep the newest (per document)')).toHaveCount(0)
  await page.getByRole('button', { name: 'Advanced' }).click()
  await page.getByRole('link', { name: 'Open Settings › Data retention' }).click()
  await expect(page).toHaveURL(/\/settings\/retention$/)
  await expect(page.getByRole('heading', { name: 'Data retention', level: 1 })).toBeVisible()
})
