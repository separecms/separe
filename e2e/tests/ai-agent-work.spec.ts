// TES-772, TES-773: agent work in the Studio, desktop, on the seeded Demo site (src/cli/seed/agent-work.ts). No model is
// called and nothing is saved:
//   - the SEO reviewer's page: Trust per action (the seeded choices, a change and Undo) and Quiet hours;
//   - its standing goal in mode Propose fixes, and the mode in the goal dialog;
//   - Settings › AI › Agent suggestions with the seeded rule;
//   - the Editor in chief's run: its Replays, the replay's page names the run it replays, and the Replay dialog (Dry run
//     by default), closed with Escape.
import { test, expect, PID } from '../support/fixtures.ts'

const studio = (path: string) => `/admin/p/${PID}/production${path}`

test('trust per action and quiet hours on the agent page; a goal that proposes fixes', async ({ page }) => {
  await page.goto(studio('/settings/ai/agents/seo-reviewer'))
  // TES-935: what it does alone, from the server; the choices per action are under Advanced.
  await expect(page.getByTestId('agent-abilities').first().locator('[data-id="delete"]')).toHaveAttribute('data-outcome', /asks|cannot/)
  await page.getByTestId('agent-advanced-toggle').click()
  const trust = page.getByTestId('agent-trust')
  await expect(trust).toBeVisible()
  await expect(trust.locator('[data-entry="content.write"]')).toHaveAttribute('data-choice', 'notify')
  await expect(trust.locator('[data-entry="content.publish"]')).toHaveAttribute('data-choice', 'none') // its role may not publish, whatever is chosen
  await expect(trust.locator('[data-entry="content.publish"]')).toContainText('Its role may not.')
  await expect(trust.locator('[data-entry="content.write"]')).toContainText('It tells the person who started the run.')

  // A change shows the save bar; Undo puts it back.
  await page.getByTestId('agent-trust-media').click()
  await page.getByRole('option', { name: 'Propose' }).click()
  await expect(trust.locator('[data-entry="media"]')).toHaveAttribute('data-choice', 'propose')
  await expect(page.getByTestId('agent-savebar')).toBeVisible()
  await page.getByTestId('agent-savebar').getByRole('button', { name: 'Undo' }).click()
  await expect(trust.locator('[data-entry="media"]')).toHaveAttribute('data-choice', 'ask')
  await expect(page.getByTestId('agent-savebar')).toHaveCount(0)

  // Quiet hours: on, 20:00 to 07:00.
  await expect(page.getByTestId('agent-quiet-switch')).toBeChecked()
  await expect(page.getByTestId('agent-quiet-from')).toHaveValue(/^(20:00|8:00\s?PM)$/)
  await expect(page.getByTestId('agent-quiet-to')).toHaveValue(/^(07:00|7:00\s?AM)$/)

  // The goal in mode Propose fixes, and the mode in its dialog.
  const goal = page.getByTestId('goal-row').filter({ hasText: 'Every post has an excerpt' })
  await expect(goal.getByTestId('goal-mode')).toHaveText('Propose fixes')
  await expect(page.getByTestId('goal-row').filter({ hasText: 'Every blog post has an SEO description' }).getByTestId('goal-mode')).toHaveText('Report only')
  await goal.getByTestId('goal-edit').click()
  const dialog = page.getByTestId('goal-dialog')
  await expect(dialog.getByTestId('goal-mode-select')).toContainText('Propose fixes')
  await expect(dialog).toContainText('starts the fixes as proposals')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('agent suggestions in Settings › AI', async ({ page }) => {
  await page.goto(studio('/settings/ai'))
  const card = page.getByTestId('ai-suggestions')
  await expect(card).toBeVisible()
  const rule = card.getByTestId('ai-suggestion-rule')
  await expect(rule).toHaveCount(1)
  await expect(rule.getByTestId('ai-suggestion-field')).toHaveValue('slug')
  await expect(rule.getByTestId('ai-suggestion-mode')).toContainText('Hide')
})

test('a run with a replay, and the Replay dialog', async ({ page, api }) => {
  const runs = (await (await api.get(`/v1/projects/${PID}/ai/runs?agent=editor-in-chief`)).json()).runs as { id: string; parentRunId: string | null; replayOf: string | null }[]
  const original = runs.find((r) => !r.parentRunId && !r.replayOf)!
  const replay = runs.find((r) => r.replayOf === original.id)!
  expect(replay, 'the seeded replay').toBeTruthy()

  await page.goto(studio(`/settings/ai/calls/${original.id}`))
  const list = page.getByTestId('run-replays')
  await expect(list.getByTestId('run-replay-row')).toHaveCount(1)
  await expect(list.getByTestId('run-replay-row')).toHaveAttribute('data-id', replay.id)

  await page.getByTestId('run-replay').click()
  const dialog = page.getByTestId('replay-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('radio', { name: /Dry run/ })).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await list.getByTestId('run-replay-row').getByRole('link').click()
  await expect(page.getByTestId('run-replay-of')).toBeVisible()
})
