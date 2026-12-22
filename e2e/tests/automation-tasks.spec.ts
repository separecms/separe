// TES-281 (0.10, WS-T): approvals and alerts in the Studio, on desktop (canvas) and at 375 px (steps view, panels as
// sheets): build an approval flow in the builder, run it on a document, decide the task from Tasks and see the run
// continue; acknowledge a failure alert on the automations list. Each test skips while the server lacks the feature
// (the approval step type, the alerts API), so the spec can land before the engine workstreams.
import { test, expect, studio, uid, createDoc, PID } from '../support/fixtures.ts'
import type { APIRequestContext, Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

async function stepTypes(api: APIRequestContext): Promise<string[]> {
  const res = await api.get(`/v1/projects/${PID}/automations/step-types`)
  const body = await res.json()
  return ((Array.isArray(body) ? body : body.stepTypes) as { type: string }[]).map((t) => t.type)
}

/** Picks a step type in the palette (it opens from an "Add step" button). */
async function pick(page: Page, type: string) {
  const palette = page.getByRole('dialog', { name: 'Add a step' })
  await expect(palette).toBeVisible()
  await palette.locator(`[data-step-type="${type}"]`).click()
  await expect(palette).toHaveCount(0)
}

test('automations: build an approval flow, run it on a document, decide it from Tasks, the run continues', async ({ page, api }) => {
  test.setTimeout(120_000)
  test.skip(!(await stepTypes(api)).includes('approval'), 'The server has no approval step type yet (WS-F)')
  const id = uid('e2e-approve-')
  const taskTitle = uid('Approve author ')
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: {
    id, title: `Approval ${id}`, trigger: { type: 'manual', on: ['document'], types: ['author'] }, steps: [],
  } } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const doc = await createDoc(api, 'author', { name: uid('Approval target ') }, { publish: true })

  // Build: an Approval step, then a Stop step after it.
  await page.goto(studio(`/automations/${id}`))
  const builder = page.getByTestId('automation-builder')
  await expect(builder).toBeVisible()
  if (isPhone(page)) await page.getByTestId('steps-view').getByRole('button', { name: 'Add step' }).click()
  else await page.getByTestId('canvas-add-step').click()
  await pick(page, 'approval')
  // TES-857: a step opens in a dialog; the task title is text that can hold values.
  const panel = page.getByTestId('step-dialog')
  await expect(panel).toHaveAttribute('data-node', 'approval')
  await panel.locator('[data-field="with.title"]').locator('input, [data-value-text]').first().fill(taskTitle)
  await panel.locator('[data-field="with.assignees"] [data-role="editor"]').click()
  await expect(panel.locator('[data-field="with.assignees"] [data-role="editor"]')).toHaveAttribute('aria-pressed', 'true')
  // A question in the decision dialog (under More options).
  await panel.getByTestId('more-options').click()
  await panel.getByTestId('form-add-field').click()
  await panel.locator('[data-form-field="field1"]').getByLabel('Label').fill('Reason')
  await panel.getByTestId('step-done').click()
  if (isPhone(page)) await page.getByTestId('steps-view').getByRole('button', { name: 'Add step' }).click()
  else await page.getByTestId('canvas-add-step').click()
  await pick(page, 'stop')
  await expect(panel).toHaveAttribute('data-node', 'stop')
  await panel.getByTestId('step-done').click()
  await noOverflow(page)

  await expect(builder.getByTestId('validation-status')).not.toHaveAttribute('aria-label', /problems|Checking/, { timeout: 15_000 })
  await builder.getByTestId('save-draft').click()
  await expect(builder.getByTestId('unsaved')).toHaveCount(0)
  await builder.getByTestId('builder-enabled').click()
  await expect(builder.getByTestId('enabled-badge')).toHaveText('On', { timeout: 15_000 })
  const saved = await (await api.get(`/v1/projects/${PID}/automations/${id}`)).json()
  const steps = ((saved.automation ?? saved).draft.steps as { id: string; type: string }[]).map((s) => s.type)
  expect(steps).toEqual(['approval', 'stop'])

  // Run it on the document: the run waits for the approval.
  await page.goto(studio(`/content/author/${doc}`))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.getByRole('button', { name: 'Document actions and panels' }).click()
  await page.locator(`[role="menuitem"][data-automation="${id}"]`).click()
  const dialog = page.getByTestId('run-automation-dialog')
  await dialog.getByTestId('start-run').click()
  await expect(dialog.getByTestId('run-waiting')).toContainText(`Waiting for approval: ${taskTitle}`, { timeout: 20_000 })
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  // The editor shows a card for the open task.
  await expect(page.getByTestId('document-tasks').locator('[data-task]').filter({ hasText: taskTitle })).toBeVisible()

  // Decide it in the Inbox's All tasks (TES-879), in the Automations view.
  await page.goto(studio('/inbox?tab=tasks'))
  await expect(page.getByTestId('inbox-tab-tasks')).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('tasks-view').click()
  await page.getByRole('option', { name: /Automations/ }).click()
  await expect(page).toHaveURL(/view=automations/)
  const card = page.getByTestId('task-list').locator('[data-task]').filter({ hasText: taskTitle })
  await expect(card).toBeVisible()
  await expect(card.getByTestId('task-document')).toBeVisible()
  await noOverflow(page)
  await card.getByTestId('task-approve').click()
  const decide = page.getByTestId('decide-dialog')
  await expect(decide).toBeVisible()
  await decide.getByLabel('Reason').fill('Looks good')
  await decide.getByLabel(/Comment/).fill('Approved from e2e')
  await decide.getByTestId('decide-submit').click()
  await expect(decide).toHaveCount(0)
  await expect(card).toHaveCount(0)

  // The run continues and succeeds; the closed task records the decision.
  await expect(async () => {
    const r = await (await api.get(`/v1/projects/${PID}/automation-runs`, { params: { automationId: id, documentId: doc } })).json()
    expect(r.runs[0]?.status).toBe('succeeded')
  }).toPass({ timeout: 30_000 })
  await page.getByRole('radio', { name: 'Closed' }).click()
  const closed = page.locator('[data-task]').filter({ hasText: taskTitle })
  await expect(closed).toHaveAttribute('data-status', 'approved')
  await expect(closed).toContainText('Approved from e2e')

  // Run history shows the approval step's output.
  await page.goto(studio(`/automations/${id}/runs`))
  await page.getByTestId('run-list').locator('[data-run]').first().click()
  const run = page.getByTestId('run-page')
  await expect(run.locator('[data-step="approval"]')).toHaveAttribute('data-status', 'succeeded')
  await expect(run.locator('[data-step="stop"]')).toHaveAttribute('data-status', 'succeeded')
  await noOverflow(page)
  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})

test('automations: a failing automation raises an alert on the list, acknowledged there', async ({ page, api }) => {
  test.setTimeout(90_000)
  const probe = await api.get(`/v1/projects/${PID}/automation-alerts`)
  test.skip(probe.status() === 404, 'The server has no automation alerts yet (WS-K)')
  const id = uid('e2e-alert-')
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: {
    id, title: `Alert ${id}`, trigger: { type: 'manual', on: ['automation'] },
    steps: [{ id: 'boom', type: 'fail', with: { message: 'Planned failure from e2e', code: 'e2e_failure' } }],
    settings: { alerts: { afterFailures: 1, notify: { roles: ['admin'], email: false } } },
  } } })
  expect(res.ok(), await res.text()).toBeTruthy()
  expect((await api.patch(`/v1/projects/${PID}/automations/${id}`, { data: { enabled: true } })).ok()).toBeTruthy()
  expect((await api.post(`/v1/projects/${PID}/automations/${id}/run`, { data: {} })).ok()).toBeTruthy()
  await expect(async () => {
    const a = await (await api.get(`/v1/projects/${PID}/automations/${id}`)).json()
    expect((a.automation ?? a).alert?.state).toBe('open')
  }).toPass({ timeout: 30_000 })

  await page.goto(studio('/automations'))
  const banner = page.getByTestId('alerts-banner')
  const row = banner.locator(`[data-alert="${id}"]`)
  await expect(row).toBeVisible()
  // TES-301: the banner shows what failed and links to the failing run.
  await expect(row).toContainText('Planned failure from e2e')
  const lastRun = row.getByRole('link', { name: 'Last run' })
  await expect(lastRun).toHaveAttribute('href', new RegExp(`/automations/${id}/runs/[^/?]+$`)) // the run's own page
  await expect(page.locator(`[data-automation="${id}"]`).getByTestId('alert-badge')).toBeVisible()
  await noOverflow(page)
  await row.getByTestId('acknowledge-alert').click()
  await expect(row).toHaveCount(0)
  await expect(page.locator(`[data-automation="${id}"]`)).toContainText('Acknowledged')
  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})
