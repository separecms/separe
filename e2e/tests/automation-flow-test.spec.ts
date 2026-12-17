// TES-774 / TES-825: testing and debugging a flow in the builder (desktop). One step editor (the canvas; JSON in a sheet
// from the ⋯ menu, where a pasted definition with a bad reference shows its problem in words on the node), no minimap
// for a small flow, a dry run whose if step says why it
// took its branch, a test run page with Test again (no Retry), and no run counts on an automation that never ran.
// The lines between steps: insert a step on a line (also inside a branch), and remove a line (by its button, and by
// keyboard: Tab to it, Enter selects it, Delete removes it), which ends the flow there and reports what can never run.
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

test('automations: insert a step on a line, remove a line, by mouse and by keyboard', async ({ page, api }) => {
  test.setTimeout(90_000)
  const id = uid('e2e-lines-')
  const definition = { id, title: `Lines ${id}`, trigger: { type: 'manual', on: ['automation'] }, steps: [
    { id: 'a', type: 'set', title: 'First', with: { n: 1 } },
    { id: 'check', type: 'if', title: 'Check', with: { condition: true }, then: ['t1', 't2'], else: [] },
    { id: 't1', type: 'set', title: 'Then one', with: { n: 2 } },
    { id: 't2', type: 'set', title: 'Then two', with: { n: 3 } },
    { id: 'z', type: 'set', title: 'Last', with: { n: 4 } },
  ] }
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition } })
  expect(res.ok(), await res.text()).toBeTruthy()
  await page.goto(studio(`/automations/${id}`))
  const builder = page.getByTestId('automation-builder')
  await expect(builder.getByTestId('canvas')).toBeVisible()
  const pick = async (type: string) => {
    const palette = page.getByRole('dialog', { name: 'Add a step' })
    await palette.locator(`[data-step-type="${type}"]`).click()
    await expect(palette).toHaveCount(0)
    // TES-857: the new step opens in its dialog; Done goes back to the canvas.
    await page.getByTestId('step-dialog').getByTestId('step-done').click()
    await expect(page.getByTestId('step-dialog')).toHaveCount(0)
  }
  // A straight line has an empty box, so Playwright calls it invisible: move the mouse to its middle instead, until its
  // actions show (the canvas may still be panning to a new step).
  const hoverLine = async (name: string, button: string) => {
    await expect(async () => {
      const box = (await page.getByRole('group', { name }).boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await expect(page.getByRole('button', { name: button })).toBeVisible({ timeout: 1_000 })
    }).toPass({ timeout: 15_000 })
  }
  const saved = async () => {
    await builder.getByTestId('save-draft').click()
    await expect(builder.getByTestId('unsaved')).toHaveCount(0)
    return (await (await api.get(`/v1/projects/${PID}/automations/${id}`)).json()).draft as { steps: { id: string; type: string; next?: string | null; then?: string[] }[] }
  }

  // Insert inside the then branch, between its two steps: hover the line, then its + button.
  await hoverLine('Connection from "Then one" to "Then two"', 'Insert a step between "Then one" and "Then two"')
  await page.getByRole('button', { name: 'Insert a step between "Then one" and "Then two"' }).click()
  await pick('set')
  let draft = await saved()
  const inserted = draft.steps.find((x) => !['a', 'check', 't1', 't2', 'z'].includes(x.id))!
  expect(draft.steps.find((x) => x.id === 'check')!.then).toEqual(['t1', inserted.id, 't2'])

  // A branch line has no remove button: a branch starts with its first step.
  await hoverLine('Connection from "Check" to "Then one"', 'Insert a step between "Check" and "Then one"')
  await expect(page.getByRole('button', { name: /^Remove the connection from "Check"/ })).toHaveCount(0)

  // Remove the line from First to Check with its button: the flow ends after First, and Check can never run.
  await hoverLine('Connection from "First" to "Check"', 'Remove the connection from "First" to "Check"')
  await page.getByRole('button', { name: 'Remove the connection from "First" to "Check"' }).click()
  await expect(page.locator('[data-canvas-node="check"]').getByTestId('node-issue')).toContainText('can never run', { timeout: 15_000 })
  await expect(page.getByRole('group', { name: 'Connection from "First" to "Check"' })).toHaveCount(0)
  draft = await saved()
  expect(draft.steps.find((x) => x.id === 'a')!.next).toBeNull()

  // By keyboard: focus the line from Check to Last (Tab reaches it), Enter selects it, Delete removes it.
  const lastLine = page.getByRole('group', { name: 'Connection from "Check" to "Last"' })
  await lastLine.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Remove the connection from "Check" to "Last"' })).toBeVisible()
  await page.keyboard.press('Delete')
  await expect(lastLine).toHaveCount(0)
  draft = await saved()
  expect(draft.steps.find((x) => x.id === 'check')!.next).toBeNull()

  // Enter twice on a line inserts a step there: on the trigger's line, at the start of the flow.
  const triggerLine = page.getByRole('group', { name: 'Connection from the trigger to "First"' })
  await triggerLine.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await pick('set')
  draft = await saved()
  expect(draft.steps[0].type).toBe('set')
  expect(['a', 'check', 't1', 't2', 'z', inserted.id]).not.toContain(draft.steps[0].id)

  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})
