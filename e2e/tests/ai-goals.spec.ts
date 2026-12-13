// TES-773: standing goals on a custom agent's page (Settings › AI › Agents › SEO reviewer), desktop. The demo seed gives
// the SEO reviewer the goal "Every blog post has an SEO description" with a stored report. The spec reads that report,
// adds a goal with the keyboard-friendly dialog, checks it now (a dry run: no content changes), opens the full report,
// turns the goal on and off, and deletes it. "Run the fixes as proposals" stays disabled: the demo agent is off, and the
// report says why. No model is called.
import { test, expect, uid, PID } from '../support/fixtures.ts'

const AGENT = `/admin/p/${PID}/production/settings/ai/agents/seo-reviewer`

test('standing goals: the seeded report, a new goal checked now, the full report, on and off, delete', async ({ page, api }) => {
  const title = uid('Every post has a title ')
  await page.goto(AGENT)
  const card = page.getByTestId('agent-goals')
  await expect(card.getByRole('heading', { name: 'Standing goals' })).toBeVisible()

  // The seeded goal and its stored report.
  const seeded = card.getByTestId('goal-row').filter({ hasText: 'Every blog post has an SEO description' })
  await expect(seeded).toBeVisible()
  await expect(seeded.getByTestId('goal-when')).toContainText('Off: checked only on demand')
  await expect(seeded.getByTestId('goal-last-report')).toContainText(/miss it|meet it/)
  await seeded.getByTestId('goal-last-report').click()
  const report = page.getByTestId('goal-report-dialog')
  await expect(report).toBeVisible()
  await expect(report.getByTestId('goal-report-counts')).toContainText('Checked')
  await expect(report.getByTestId('goal-report-blocked')).toContainText(/turned off/)
  await expect(report.getByTestId('goal-report-fix')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(report).toBeHidden()

  // A new goal: a query, off by default.
  await card.getByTestId('goal-new').click()
  const dialog = page.getByTestId('goal-dialog')
  await dialog.getByLabel('Goal', { exact: true }).fill(title)
  await dialog.getByTestId('goal-filter').fill('!defined(title)')
  await expect(dialog.getByTestId('goal-enabled')).not.toBeChecked()
  await dialog.getByTestId('goal-save').click()
  await expect(dialog).toBeHidden()
  const row = card.getByTestId('goal-row').filter({ hasText: title })
  await expect(row.getByTestId('goal-no-report')).toBeVisible()

  // Check now: a report, and no document changed.
  const before = await (await api.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "post"])')}`)).json()
  await row.getByTestId('goal-check').click()
  await expect(row.getByTestId('goal-last-report')).toContainText(/meet it|miss it/)
  const after = await (await api.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "post"])')}`)).json()
  expect(after.result).toBe(before.result)
  await row.getByTestId('goal-last-report').click()
  await expect(report.getByTestId('goal-report-counts')).toBeVisible()
  await report.getByRole('button', { name: 'Close' }).first().click()
  await expect(report).toBeHidden()

  // On and off with the switch (keyboard).
  const toggle = row.getByTestId('goal-toggle')
  await toggle.focus()
  await page.keyboard.press('Space')
  await expect(row).toHaveAttribute('data-enabled', 'true')
  await expect(row.getByTestId('goal-when')).toContainText('Checked only on demand')
  await page.keyboard.press('Space')
  await expect(row).toHaveAttribute('data-enabled', 'false')

  // Delete it.
  await row.getByTestId('goal-edit').click()
  await dialog.getByTestId('goal-delete').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete goal' }).click()
  await expect(row).toHaveCount(0)
})
