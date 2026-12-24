// TES-281, rebuilt in TES-857: automations in the Studio on desktop. A trigger and a step open in a dialog; values go
// into text as chips (no expressions), conditions are rules; then validate, test on a real document, turn it on,
// publish a document to trigger it and see the run.
import { test, expect, studio, uid, createDoc, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

/** Opens a trigger or step: a canvas node on desktop, an outline row on phones; both open the dialog. */
async function openNode(page: Page, id: string) {
  if (isPhone(page)) await page.locator(`[data-outline-row="${id}"]`).click()
  else await page.locator(`[data-canvas-node="${id}"]`).click()
  const dialog = page.getByTestId('step-dialog')
  await expect(dialog).toHaveAttribute('data-node', id)
  return dialog
}

test('automations: values as chips, a rule, validate, test, turn on, trigger by publishing, see the run', async ({ page, api }) => {
  test.setTimeout(120_000)
  const title = uid('E2E notify ')
  const name = uid('Automation author ')
  const docId = await createDoc(api, 'author', { name }, { publish: true })
  // An agent's start (upsert_automation over the API): authors published, then a Studio notification to the owners.
  const id = `e2e-notify-${Date.now().toString(36)}`
  const made = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: {
    id, title, trigger: { type: 'content.changed', events: ['published'], types: ['author'] },
    steps: [{ id: 'tell', type: 'notify', title: 'Tell the owners', with: { to: { roles: ['owner', 'admin'] }, title: 'Published' } }],
  } } })
  expect(made.ok(), await made.text()).toBeTruthy()
  await page.goto(studio('/automations'))
  await expect(page.getByRole('heading', { name: 'Automations', exact: true })).toBeVisible()
  await page.getByTestId('automation-list').getByText(title).click()
  const builder = page.getByTestId('automation-builder')
  await expect(builder).toBeVisible()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  // The header says what starts it in words, and the nodes carry no ids or type names.
  await expect(builder.getByTestId('builder-summary')).toContainText('Author is published')
  await expect(page.locator('[data-canvas-node="tell"] [data-testid="node-words"]')).toHaveText('Notify owners and admins')
  await noOverflow(page)

  // TES-350: the trigger node is as tall as a step (two lines; the summary does not wrap).
  if (!isPhone(page)) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const h = async (sel: string) => (await page.locator(sel).first().boundingBox())!.height
    await expect.poll(async () => Math.abs(await h('[data-canvas-node="$trigger"]') - await h('[data-canvas-node]:not([data-canvas-node="$trigger"])'))).toBeLessThanOrEqual(1)
  }

  // The trigger: its type in words, and a rule picked from the document's fields.
  let dialog = await openNode(page, '$trigger')
  await expect(dialog.getByTestId('trigger-type')).toContainText('A document changes')
  // A new rule opens its value list by itself.
  await dialog.getByTestId('add-rule').click()
  await expect(page.getByTestId('value-picker')).toBeVisible()
  await page.locator('[data-testid="value-picker"] [data-value-expr="$trigger.document.name"]').click()
  await expect(dialog.getByTestId('rule-field')).toContainText('Name')
  // The parts of a rule are one row of equal height.
  const heights = await dialog.locator('[data-rule]').evaluate((row) => ['[data-testid="rule-field"]', '[data-testid="rule-op"]', '[data-rule-value] > *'].map((q) => row.querySelector(q)!.getBoundingClientRect().height))
  expect(new Set(heights).size, heights.join(', ')).toBe(1)
  await dialog.getByTestId('rule-op').click()
  await page.getByRole('option', { name: 'is not empty', exact: true }).click()
  await dialog.getByTestId('step-done').click()
  await expect(dialog).toBeHidden()

  // The step: the title is text with a value inserted as a chip.
  dialog = await openNode(page, 'tell')
  const field = dialog.locator('[data-field="with.title"]')
  const text = field.locator('[data-value-text]')
  await text.click()
  await page.keyboard.press('End')
  await page.keyboard.type(': ')
  await field.getByTestId('insert-value').click()
  await page.locator('[data-testid="value-picker"] [data-value-expr="$trigger.document.name"]').click()
  await expect(text.locator('[data-expr="$trigger.document.name"]')).toBeVisible()
  await dialog.getByTestId('step-done').click()

  // Live validation: no problems; save.
  await expect(builder.getByTestId('validation-status')).not.toHaveAttribute('aria-label', /problems|Checking/, { timeout: 15_000 })
  await builder.getByTestId('save-draft').click()
  await expect(builder.getByTestId('unsaved')).toHaveCount(0)
  const saved = await (await api.get(`/v1/projects/${PID}/automations/${id}`)).json()
  expect(saved.draft.steps[0].with.title).toBe('Published: {{ $trigger.document.name }}')
  expect(saved.draft.trigger.filter).toEqual({ all: [{ field: '$trigger.document.name', op: 'notEmpty' }] })

  // A test on a real document: every step reports, nothing is written or sent.
  await builder.getByTestId('open-test').click()
  const testPanel = page.getByTestId('test-panel')
  await testPanel.getByRole('radio', { name: 'Document' }).click()
  await testPanel.getByLabel('Document', { exact: true }).fill(name)
  await testPanel.locator(`[data-doc="${docId}"]`).click()
  await testPanel.getByTestId('run-test').click()
  await expect(testPanel.getByTestId('run-timeline')).toBeVisible({ timeout: 20_000 })
  await expect(testPanel.locator('[data-step="tell"]')).toHaveAttribute('data-status', /succeeded|skipped/, { timeout: 20_000 })
  await testPanel.getByRole('button', { name: 'Close test panel' }).click()

  // Turn it on.
  await builder.getByTestId('builder-enabled').click()
  await expect(builder.getByTestId('enabled-badge')).toHaveText('On', { timeout: 15_000 })

  // Publish a document of the trigger's type, then see the run in the automation's history.
  const second = uid('Automation trigger ')
  const triggered = await createDoc(api, 'author', { name: second }, { publish: true })
  await builder.getByRole('tab', { name: 'Runs' }).click()
  await expect.poll(async () => ((await (await api.get(`/v1/projects/${PID}/automation-runs?automationId=${id}&documentId=${triggered}`)).json()).runs ?? []).length, { timeout: 30_000 }).toBeGreaterThan(0)
  await page.getByRole('combobox', { name: 'Filter by document' }).click()
  await page.getByPlaceholder('Search documents…').fill(triggered)
  await page.locator(`[data-testid="document-picker-option"][data-doc="${triggered}"]`).click()
  await expect(page.getByTestId('run-list').locator('[data-run]').first()).toBeVisible({ timeout: 30_000 })
  // TES-857: the trigger column in words.
  await expect(page.getByTestId('run-list').locator('[data-run]').first()).toContainText('Author published')
  await page.getByTestId('run-list').locator('[data-run]').first().click()
  const run = page.getByTestId('run-page')
  await expect(run.getByTestId('run-timeline')).toBeVisible()
  await expect(run.locator('[data-step="tell"]')).toHaveAttribute('data-status', 'succeeded', { timeout: 30_000 })
  // TES-857: the run in one sentence, the steps as a timeline with a bar each, the document once beside them (not
  // again in the trigger's data, whose JSON still has everything).
  await expect(run.getByTestId('run-summary')).toContainText('Author published')
  await expect(run.getByTestId('run-summary')).toContainText('1 step')
  await expect(run.getByTestId('run-timeline')).toHaveAttribute('data-layout', 'rail')
  if (!isPhone(page)) await expect(run.locator('[data-step="tell"]').getByTestId('step-bar')).toBeVisible()
  await expect(run.getByTestId('run-document')).toContainText(second)
  await expect(run.getByTestId('run-changes')).toBeVisible()
  const data = run.getByTestId('run-trigger-data')
  await data.getByTestId('value-view-readable').click()
  await expect(data.locator('[data-key="document"]')).toHaveCount(0)
  await data.getByTestId('value-view-json').click()
  await expect(data).toContainText('"document": {')
  await data.getByTestId('value-view-readable').click()
  await noOverflow(page)

  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})

test('automations: the editor offers manual automations and the list shows state', async ({ page, api }) => {
  const id = uid('e2e-manual-')
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: {
    id, title: `Manual ${id}`, trigger: { type: 'manual', on: ['document'], types: ['author'], input: { type: 'object', properties: { note: { type: 'string', title: 'Note' } } } },
    steps: [{ id: 'remember', type: 'set', with: { note: { expr: '$trigger.input.note' } } }],
  } } })
  expect(res.ok(), await res.text()).toBeTruthy()
  expect((await api.patch(`/v1/projects/${PID}/automations/${id}`, { data: { enabled: true } })).ok()).toBeTruthy()
  const doc = await createDoc(api, 'author', { name: uid('Manual target ') }, { publish: true })

  await page.goto(studio('/automations'))
  const row = page.locator(`[data-automation="${id}"]`)
  await expect(row).toBeVisible()
  await expect(row.getByTestId('automation-enabled')).toBeChecked()
  await noOverflow(page)

  await page.goto(studio(`/content/author/${doc}`))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.getByRole('button', { name: 'Document actions and panels' }).click() // TES-792: the document's actions
  await page.locator(`[role="menuitem"][data-automation="${id}"]`).click()
  const dialog = page.getByTestId('run-automation-dialog')
  await dialog.getByLabel('Note').fill('from e2e')
  await dialog.getByTestId('start-run').click()
  await expect(dialog.locator('[data-status="succeeded"]').first()).toBeVisible({ timeout: 20_000 })
  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})

test('automations: the edge after an if/parallel step leaves from its bottom and goes around the branches', async ({ page, api }) => {
  test.skip(isPhone(page), 'The canvas is a desktop view; phones get the steps outline')
  const id = uid('e2e-after-')
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: {
    id, title: `After ${id}`, trigger: { type: 'manual', on: ['automation'] },
    steps: [
      { id: 'p', type: 'parallel', branches: [['x'], ['y']] },
      { id: 'x', type: 'set', with: { a: 1 } }, { id: 'y', type: 'set', with: { b: 2 } },
      { id: 'done', type: 'set', with: { c: 3 } },
    ],
  } } })
  expect(res.ok(), await res.text()).toBeTruthy()
  await page.goto(studio(`/automations/${id}`))
  const container = page.locator('[data-canvas-node="p"]')
  await expect(container).toBeVisible()
  const handle = container.locator('.react-flow__handle[data-handleid="next"]')
  await expect(handle).toHaveClass(/react-flow__handle-bottom/)
  const edge = page.locator('.react-flow__edge-after')
  await expect(edge).toHaveCount(1)
  // The path stays right of both branch steps until it turns into "done" from above.
  const box = async (sel: string) => (await page.locator(sel).boundingBox())!
  const [y, done, path] = [await box('[data-canvas-node="y"]'), await box('[data-canvas-node="done"]'), await edge.locator('path').first().boundingBox()]
  expect(path!.x + path!.width).toBeGreaterThan(y.x + y.width)
  expect(path!.y + path!.height).toBeLessThanOrEqual(done.y + 2)
  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})

// TES-517 C6, TES-857: New automation starts empty: a name and what starts it, picked from cards in words.
test('automations: New automation starts from scratch with a trigger', async ({ page, api }) => {
  const title = uid('E2E scratch ')
  await page.goto(studio('/automations'))
  await page.getByTestId('new-automation-button').click()
  const dialog = page.getByTestId('new-automation')
  await expect(dialog.getByRole('heading', { name: 'New automation' })).toBeVisible()
  await expect(dialog.locator('[data-template]')).toHaveCount(0)
  await dialog.locator('[data-trigger-type="schedule"]').click()
  await expect(dialog.locator('[data-trigger-type="schedule"]')).toHaveAttribute('aria-checked', 'true')
  await dialog.getByLabel('Name').fill(title)
  await noOverflow(page)
  await dialog.getByTestId('new-automation-create').click()
  await expect(page.getByTestId('automation-builder')).toBeVisible()
  const id = decodeURIComponent(new URL(page.url()).pathname.split('/automations/')[1].split('/')[0])
  const saved = await (await api.get(`/v1/projects/${PID}/automations/${id}`)).json()
  expect(saved.draft.trigger.type).toBe('schedule')
  expect(saved.draft.trigger.cron, 'a bare schedule is invalid, so it starts from the example').toBeTruthy()
  expect(saved.draft.steps).toEqual([])
  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})

test('automations: an incoming hook shows its key once and New key replaces it', async ({ page, api }) => {
  const id = `e2e-inbound-${Date.now().toString(36)}`
  const saved = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: { id, title: uid('E2E inbound '), trigger: { type: 'incoming' }, steps: [{ id: 's', type: 'set', with: { n: { expr: '$trigger.input.n' } } }] } } })
  expect(saved.ok(), await saved.text()).toBeTruthy()
  await page.goto(studio(`/automations/${id}`))
  const builder = page.getByTestId('automation-builder')
  await builder.getByTestId('builder-enabled').click()
  const dialog = page.getByTestId('hook-key-dialog')
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  const hookUrl = async () => (await dialog.innerText()).match(/https?:\/\/\S+\/hooks\/[\w-]+/)?.[0] ?? ''
  const first = await hookUrl()
  expect(first).toMatch(/\/hooks\/[\w-]{20,}$/)
  await dialog.getByRole('button', { name: 'I copied it' }).click()

  const panel = await openNode(page, '$trigger')
  await expect(panel.getByTestId('incoming-url')).toContainText('/hooks/:key')
  await panel.getByTestId('rotate-hook-key').click()
  await page.getByRole('button', { name: 'Create new key' }).click()
  await expect(dialog).toBeVisible()
  const second = await hookUrl()
  expect(second).toMatch(/\/hooks\/[\w-]{20,}$/)
  expect(second).not.toBe(first)
  await dialog.getByRole('button', { name: 'I copied it' }).click()
  await panel.getByTestId('step-done').click()
  // The old URL stops working; the new one starts a run.
  expect((await api.post(new URL(first).pathname, { data: { n: 1 } })).status()).toBe(404)
  expect((await api.post(new URL(second).pathname, { data: { n: 1 } })).status()).toBe(202)
  await noOverflow(page)
  await api.delete(`/v1/projects/${PID}/automations/${id}`)
})

// TES-774: a template from New automation, the readable diff and a rollback in Versions, and Retry from here on a run.
test('automations: from a template, what changed and restore, retry from a step', async ({ page, api }) => {
  test.skip(isPhone(page), 'desktop')
  test.setTimeout(120_000)
  const title = uid('E2E expire ')
  await page.goto(studio('/automations'))
  await page.getByRole('button', { name: 'New automation' }).click()
  await page.getByTestId('new-automation-templates').click()
  await page.locator('[data-template="unpublish-after-date"]').getByTestId('template-use').click()
  const preview = page.getByTestId('template-preview')
  await expect(preview.getByTestId('run-timeline')).toBeVisible()
  await expect(preview).toContainText('nothing was saved or sent')
  // A bad offset is named next to its field, and nothing can be created.
  const offset = page.getByLabel('After the date')
  await offset.fill('tomorrow')
  await expect(page.locator('[data-param="offset"]')).toContainText('ISO 8601 duration')
  await expect(page.getByTestId('template-create')).toBeDisabled()
  await offset.fill('P2D')
  await page.getByTestId('template-title').fill(title)
  await expect(page.getByTestId('template-create')).toBeEnabled()
  await page.getByTestId('template-create').click()
  await expect(page.getByTestId('automation-builder')).toBeVisible()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  const id = decodeURIComponent(new URL(page.url()).pathname.split('/automations/')[1].split('/')[0])

  // v2 over the API (an agent's edit), then Versions: v1's note, the change in words, and a rollback to a new version.
  const a = await (await api.get(`/v1/projects/${PID}/automations/${id}`)).json()
  const draft = a.automation?.draft ?? a.draft
  const saved = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: { ...draft, trigger: { ...draft.trigger, offset: 'P9D' } }, ifVersion: 1 } })
  expect(saved.ok(), await saved.text()).toBeTruthy()
  await page.goto(studio(`/automations/${id}/versions?version=1`))
  await expect(page.locator('[data-testid="version-row"][data-version="1"]')).toContainText('From the template')
  const summary = page.getByTestId('version-summary')
  await expect(summary).toContainText('The trigger changed')
  await expect(summary).toContainText('P2D')
  await expect(summary).toContainText('P9D')
  await page.getByTestId('restore-version').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-testid="version-row"][data-version="3"]')).toContainText('Restored from version 1')

  // A manual automation whose second step fails for real (a document that is not there): Retry from here starts a new run
  // at that step. A Fail step, which ends a run on purpose, has no Retry from here.
  const failing = `e2e-fail-${Date.now().toString(36)}`
  const put = await api.put(`/v1/projects/${PID}/automations/${failing}`, { data: { definition: { id: failing, title: uid('E2E fail '), trigger: { type: 'manual' }, steps: [
    { id: 'first', type: 'set', title: 'Remember', with: { values: { n: 1 } } },
    { id: 'boom', type: 'content.patch', title: 'Patch a missing page', with: { id: `e2e-missing-${Date.now().toString(36)}`, set: { title: 'x' } } },
  ] } } })
  expect(put.ok(), await put.text()).toBeTruthy()
  expect((await api.patch(`/v1/projects/${PID}/automations/${failing}`, { data: { enabled: true } })).ok()).toBeTruthy()
  const run = await (await api.post(`/v1/projects/${PID}/automations/${failing}/run`, { data: {} })).json()
  const runId = (run.run ?? run).id as string
  await page.goto(studio(`/automations/${failing}/runs/${runId}`))
  const step = page.locator('[data-step="boom"]')
  await expect(step).toHaveAttribute('data-status', 'failed')
  // TES-857: a failed run says so at the top, names the step (a link that takes the focus to it), and the failed step
  // is open with its error in its row.
  await expect(page.getByTestId('run-page')).toHaveAttribute('data-status', 'failed')
  await expect(page.getByTestId('run-error')).toBeVisible()
  await expect(step.getByTestId('step-error-line')).toBeVisible()
  await page.getByTestId('run-error-step').click()
  await expect(step.getByRole('button').first()).toBeFocused()
  await expect(step.getByRole('button').first()).toHaveAttribute('aria-expanded', 'true')
  await step.getByTestId('retry-from-step').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Retry from here' }).click()
  await expect(page).not.toHaveURL(new RegExp(runId))
  await expect(page.locator('[data-step="boom"]')).toHaveAttribute('data-status', 'failed')
  await api.patch(`/v1/projects/${PID}/automations/${failing}`, { data: { enabled: false } })
})

// TES-934: the Input of the AI steps is a text field with the value picker; a stored value it cannot show stays as it is.
test('automations: the input of an AI step is text with values; expressions and data an agent wrote open as they are', async ({ page, api }) => {
  const id = uid('e2e-ai-input-')
  const data = { note: '{{ $trigger.document.name }}', tags: ['a'] }
  const made = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: {
    id, title: `AI input ${id}`, trigger: { type: 'content.changed', events: ['published'], types: ['author'] },
    steps: [
      { id: 'sort', type: 'ai.classify', with: { input: 'About ', labels: ['staff', 'guest'] } },
      { id: 'expr', type: 'ai.classify', with: { input: { expr: 'upper($trigger.document.name)' }, labels: ['staff', 'guest'] } },
      { id: 'data', type: 'ai.classify', with: { input: data, labels: ['staff', 'guest'] } },
    ],
  } } })
  expect(made.ok(), await made.text()).toBeTruthy()
  await page.goto(studio(`/automations/${id}`))
  const builder = page.getByTestId('automation-builder')
  await expect(builder).toBeVisible()

  let dialog = await openNode(page, 'sort')
  let field = dialog.locator('[data-field="with.input"]')
  await expect(field).toContainText('Text to sort')
  await field.locator('[data-value-text]').click()
  await page.keyboard.press('End')
  await field.getByTestId('insert-value').click()
  await page.locator('[data-testid="value-picker"] [data-value-expr="$trigger.document.name"]').click()
  await expect(field.locator('[data-value-text] [data-expr="$trigger.document.name"]')).toBeVisible()
  await dialog.getByTestId('step-done').click()

  dialog = await openNode(page, 'expr')
  await expect(dialog.locator('[data-field="with.input"]')).toContainText('upper($trigger.document.name)')
  await dialog.getByTestId('step-done').click()
  dialog = await openNode(page, 'data')
  field = dialog.locator('[data-field="with.input"]')
  await expect(field.getByTestId('value-not-text')).toContainText('"tags"')
  await expect(field.locator('[data-value-text]')).toHaveCount(0)
  await dialog.getByTestId('step-done').click()

  await builder.getByTestId('save-draft').click()
  await expect(builder.getByTestId('unsaved')).toHaveCount(0)
  const steps = (await (await api.get(`/v1/projects/${PID}/automations/${id}`)).json()).draft.steps
  expect(steps[0].with.input).toBe('About {{ $trigger.document.name }}')
  expect(steps[1].with.input).toEqual({ expr: 'upper($trigger.document.name)' })
  expect(steps[2].with.input).toEqual(data)
})

test('automations: known choices in a rule, what happens next, and a value put in from the list', async ({ page }) => {
  await page.goto(studio('/automations/review-before-publishing'))
  // An approval's answers are choices; both ways the run can go are under the rules.
  let dialog = await openNode(page, 'approved')
  await expect(dialog.getByTestId('rule-field')).toContainText('Decision')
  await expect(dialog.getByTestId('rule-choice')).toHaveText('Approved')
  await dialog.getByTestId('rule-choice').click()
  await expect(page.getByRole('option', { name: 'Rejected' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog.locator('[data-next="then"]')).toContainText('Publish the post')
  await expect(dialog.locator('[data-next="else"]')).toContainText('the run goes on')
  await dialog.getByTestId('step-done').click()
  // The list next to the form writes to the field a person was in last. Nothing is saved.
  dialog = await openNode(page, 'review')
  const details = dialog.locator('[data-field="with.description"] [data-value-text]')
  await details.click()
  await page.keyboard.type('Slug: ')
  const values = dialog.getByTestId('values-panel')
  await expect(values).toContainText('put it in Details')
  await values.locator('[data-panel-value="$trigger.document.slug"]').click()
  await expect(details.locator('[data-expr="$trigger.document.slug"]')).toBeVisible()
  await expect(details).toContainText('Slug: ')
})
