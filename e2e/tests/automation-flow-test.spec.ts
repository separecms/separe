// TES-774 / TES-825: testing and debugging a flow in the builder (desktop). One step editor (the canvas; JSON in a sheet
// from the ⋯ menu, where a pasted definition with a bad reference shows its problem in words on the node), no minimap
// for a small flow, a dry run whose if step says why it
// took its branch, a test run page with Test again (no Retry), and no run counts on an automation that never ran.
import { test, expect, studio, uid, PID } from '../support/fixtures.ts'

test('automations: one step editor, inline problems, a test that explains its condition, Test again', async ({ page, api }) => {
  test.setTimeout(90_000)
  const id = uid('e2e-why-')
  const title = `Why ${id}`
  const definition = { id, title, trigger: { type: 'manual', on: ['automation'] }, steps: [
    { id: 'big', type: 'if', title: 'Big budget?', with: { condition: { expr: '$trigger.input.budget >= 10000' } }, then: ['vip'], else: ['small'] },
    { id: 'vip', type: 'set', with: { tier: 'vip' } },
    { id: 'small', type: 'set', with: { tier: 'small' } },
  ] }
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition } })
  expect(res.ok(), await res.text()).toBeTruthy()

  // The list: an automation that never ran shows no run counts.
  await page.goto(studio('/automations'))
  const row = page.locator(`[data-automation="${id}"]`)
  await expect(row).toContainText('Never ran')
  await expect(row.getByTestId('run-stats')).toHaveCount(0)

  // One step editor: Steps (the canvas), Settings, Runs, Versions; no JSON tab, no minimap for three steps.
  await page.goto(studio(`/automations/${id}/json`))
  const builder = page.getByTestId('automation-builder')
  await expect(builder.getByTestId('canvas')).toBeVisible()
  await expect(builder.getByRole('tab')).toHaveText(['Steps', 'Settings', 'Runs', 'Versions'])
  await expect(page.getByRole('img', { name: 'Mini map' })).toHaveCount(0)
  await expect(page.locator('.react-flow__minimap')).toHaveCount(0)

  // Edit as JSON: an advanced view in a sheet; a broken expression shows its problem on the node.
  await builder.getByRole('button', { name: 'More actions' }).click()
  await page.getByTestId('edit-json').click()
  const sheet = page.getByTestId('json-sheet')
  const json = sheet.getByLabel('Automation definition (JSON)')
  const broken = { ...definition, steps: definition.steps.map((x) => (x.id === 'vip' ? { ...x, with: { tier: { expr: '$steps.nope.tier' } } } : x)) }
  await json.fill(JSON.stringify(broken, null, 2))
  await expect(page.locator('[data-canvas-node="vip"]').getByTestId('node-issue')).toContainText(/nope/, { timeout: 15_000 })
  await json.fill(JSON.stringify(definition, null, 2))
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(page.locator('[data-canvas-node="vip"]').getByTestId('node-issue')).toHaveCount(0, { timeout: 15_000 })

  // Test with a sample: the if step took else, and says why (the budget it read).
  await builder.getByTestId('open-test').click()
  const panel = page.getByTestId('test-panel')
  await panel.getByRole('radio', { name: 'Sample' }).click()
  const sample = panel.getByLabel('Sample trigger payload')
  await sample.fill('{ "input": { "budget": 2500 } }')
  await panel.getByTestId('run-test').click()
  const timeline = panel.getByTestId('run-timeline')
  await expect(timeline.locator('[data-step="big"]')).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 })
  await expect(timeline.locator('[data-step="small"]')).toBeVisible()
  await timeline.locator('[data-step="big"]').getByRole('button').first().click()
  const why = timeline.getByTestId('condition-why')
  await expect(why).toHaveAttribute('data-result', 'false')
  await expect(why).toContainText('$trigger.input.budget >= 10000')
  await expect(why).toContainText('$trigger.input.budget')
  await expect(why).toContainText('= 2500')

  // The test run's page: Test again, no Retry.
  const runs = await (await api.get(`/v1/projects/${PID}/automation-runs`, { params: { automationId: id } })).json()
  const dry = runs.runs.find((r: { dryRun: boolean }) => r.dryRun)
  await page.goto(studio(`/automations/${id}/runs/${dry.id}`))
  const runPage = page.getByTestId('run-page')
  await expect(runPage).toHaveAttribute('data-state', 'ready')
  await expect(runPage.getByTestId('retry-run')).toHaveCount(0)
  await runPage.getByTestId('test-again').click()
  await expect(page).not.toHaveURL(new RegExp(dry.id), { timeout: 20_000 })
  await expect(page.getByTestId('run-page')).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 })

  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})
