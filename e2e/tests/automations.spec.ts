// TES-281: automations in the Studio, on desktop (canvas) and at 375 px (steps view, panels as sheets): open an
// automation made from the skill's "Notify on publish" example, edit a step with an expression, validate, dry-run it on a real document, enable it, publish a document to
// trigger it and see the run.
import { test, expect, studio, uid, createDoc, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'
import { PREVIEW_ORIGIN } from '../support/preview-site.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

/** Selects a step: a canvas node on desktop, an outline row on phones (where the panel opens as a sheet). */
async function openStep(page: Page, id: string) {
  if (isPhone(page)) await page.locator(`[data-outline-row="${id}"]`).click()
  else await page.locator(`[data-canvas-node="${id}"]`).click()
  await expect(page.getByTestId('side-panel')).toHaveAttribute('data-node', id)
}

test('automations: skill example, expression, validate, dry run, enable, trigger by publishing, see the run', async ({ page, api }) => {
  test.setTimeout(120_000)
  const title = uid('E2E notify ')
  const name = uid('Automation author ')
  const docId = await createDoc(api, 'author', { name }, { publish: true })
  // The "Notify on publish" example of the separe-automations skill posts to SLACK_WEBHOOK_URL; point it at the local preview site (204 on /favicon.ico).
  const secret = await api.put(`/v1/projects/${PID}/automation-secrets/SLACK_WEBHOOK_URL`, { data: { value: `${PREVIEW_ORIGIN}/favicon.ico` } })
  expect(secret.ok(), await secret.text()).toBeTruthy()

  // TES-517 C6: no template gallery; an agent saves the skill's example (upsert_automation), here over the API.
  const exampleId = `e2e-notify-${Date.now().toString(36)}`
  const made = await api.put(`/v1/projects/${PID}/automations/${exampleId}`, { data: { definition: {
    id: exampleId, title, trigger: { type: 'content.changed', events: ['published'], types: ['post'] },
    steps: [{ id: 'slack', type: 'http.request', title: 'Post to Slack', retry: { attempts: 3, backoffSeconds: 30 },
      with: { method: 'POST', url: { secret: 'SLACK_WEBHOOK_URL' }, json: { expr: '{ "text": "Published: " + coalesce($trigger.document.title, $trigger.documentId) }' } } }],
  } } })
  expect(made.ok(), await made.text()).toBeTruthy()
  await page.goto(studio('/automations'))
  await expect(page.getByRole('heading', { name: 'Automations', exact: true })).toBeVisible()
  await noOverflow(page)
  await page.getByTestId('automation-list').getByText(title).click()
  await expect(page.getByTestId('automation-builder')).toBeVisible()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await noOverflow(page)
  const automationId = decodeURIComponent(new URL(page.url()).pathname.split('/automations/')[1].split('/')[0])

  // TES-350: the trigger node is as tall as a step (two lines; the summary does not wrap).
  if (!isPhone(page)) {
    // Measure with the web fonts in place: under a full e2e run the fallback font wrapped the summary differently.
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const h = async (sel: string) => (await page.locator(sel).first().boundingBox())!.height
    await expect.poll(async () => Math.abs(await h('[data-canvas-node="$trigger"]') - await h('[data-canvas-node]:not([data-canvas-node="$trigger"])'))).toBeLessThanOrEqual(1)
  }

  // The trigger listens to authors, so publishing one starts a run.
  if (isPhone(page)) await page.locator('[data-outline-row="$trigger"]').click()
  else await page.locator('[data-canvas-node="$trigger"]').click()
  const panel = page.getByTestId('side-panel')
  await expect(panel).toHaveAttribute('data-node', '$trigger')
  const types = panel.getByLabel('Types', { exact: true })
  for (let i = 0; i < 5 && (await panel.getByRole('button', { name: /^Remove / }).count()); i++) await panel.getByRole('button', { name: /^Remove / }).first().click()
  await types.fill('author')
  await types.press('Enter')
  if (isPhone(page)) await panel.getByRole('button', { name: 'Close panel' }).click()

  // Edit a step: its JSON body is an expression; complete $trigger from the trigger's scope.
  await openStep(page, 'slack')
  const body = panel.locator('[data-field="with.json"]')
  if (!(await body.getByText('Expression').count())) {
    await body.getByTestId('value-mode').click()
    await page.getByRole('menuitemradio', { name: 'Expression (GROQ)' }).click()
  }
  const editor = body.getByRole('combobox')
  await editor.fill('{ "text": "Published: " + $trigger.')
  await expect(page.getByTestId('expr-completions')).toBeVisible()
  await page.getByTestId('expr-completions').getByRole('option', { name: /^\$trigger\.documentId/ }).first().click()
  await expect(editor).toHaveValue(/\$trigger\.documentId$/)
  await expect(page.getByTestId('expr-completions')).toHaveCount(0)
  await editor.press('End')
  await editor.pressSequentially(' }', { delay: 30 })
  await expect(editor).toHaveValue(/^\{ "text": "Published: " \+ \$trigger\.documentId \}$/)
  if (isPhone(page)) await panel.getByRole('button', { name: 'Close panel' }).click()

  // Live validation: no errors.
  const builder = page.getByTestId('automation-builder')
  await expect(builder.getByTestId('validation-status')).not.toHaveAttribute('aria-label', /problems|Checking/, { timeout: 15_000 })

  // Save the draft.
  await builder.getByTestId('save-draft').click()
  await expect(builder.getByTestId('unsaved')).toHaveCount(0)

  // Dry run on a real document: every step reports, nothing is written or sent.
  await builder.getByTestId('open-test').click()
  const testPanel = page.getByTestId('test-panel')
  await testPanel.getByRole('radio', { name: 'Document' }).click()
  await testPanel.getByLabel('Document', { exact: true }).fill(name)
  await testPanel.locator(`[data-doc="${docId}"]`).click()
  await testPanel.getByTestId('run-test').click()
  await expect(testPanel.getByTestId('run-timeline')).toBeVisible({ timeout: 20_000 })
  await expect(testPanel.locator('[data-status="succeeded"], [data-status="skipped"]').first()).toBeVisible({ timeout: 20_000 })
  await testPanel.getByRole('button', { name: 'Close test panel' }).click()

  // Enable.
  await builder.getByTestId('builder-enabled').click()
  await expect(builder.getByTestId('enabled-badge')).toContainText('Enabled', { timeout: 15_000 })

  // Publish a document of the trigger's type, then see the run in the automation's history.
  const second = uid('Automation trigger ')
  const triggered = await createDoc(api, 'author', { name: second }, { publish: true })
  await builder.getByRole('tab', { name: 'Runs' }).click()
  // TES-820: the document filter is a document picker (a typed id is looked up as it is). The run exists first.
  await expect.poll(async () => ((await (await api.get(`/v1/projects/${PID}/automation-runs?automationId=${automationId}&documentId=${triggered}`)).json()).runs ?? []).length, { timeout: 30_000 }).toBeGreaterThan(0)
  await page.getByRole('combobox', { name: 'Filter by document' }).click()
  await page.getByPlaceholder('Search documents…').fill(triggered)
  await page.locator(`[data-testid="document-picker-option"][data-doc="${triggered}"]`).click()
  await expect(page.getByTestId('run-list').locator('[data-run]').first()).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('run-list').locator('[data-run]').first().click()
  const run = page.getByTestId('run-page')
  await expect(run.getByTestId('run-timeline')).toBeVisible()
  // The real run posts to the preview site and succeeds; the run page polls until it ends.
  await expect(run.locator('[data-step="slack"]')).toHaveAttribute('data-status', 'succeeded', { timeout: 30_000 })
  await noOverflow(page)

  // Clean up through the API.
  await api.delete(`/v1/projects/${PID}/automations/${automationId}`)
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
  await page.getByRole('button', { name: 'Document panels and actions' }).click() // TES-792: the document's actions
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

// TES-517 C6: New automation starts empty: a trigger, a title and an id (no template gallery).
test('automations: New automation starts from scratch with a trigger', async ({ page, api }) => {
  const title = uid('E2E scratch ')
  await page.goto(studio('/automations'))
  await page.getByTestId('new-automation-button').click()
  const dialog = page.getByTestId('new-automation')
  await expect(dialog.getByRole('heading', { name: 'New automation' })).toBeVisible()
  await expect(dialog.locator('[data-template]')).toHaveCount(0)
  await dialog.getByLabel('Trigger').click()
  await page.getByRole('option', { name: 'Schedule', exact: true }).click()
  await dialog.getByLabel('Title').fill(title)
  await noOverflow(page)
  await dialog.getByRole('button', { name: 'Create automation' }).click()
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

  if (isPhone(page)) await page.locator('[data-outline-row="$trigger"]').click()
  else await page.locator('[data-canvas-node="$trigger"]').click()
  const panel = page.getByTestId('side-panel')
  await expect(panel.getByTestId('incoming-url')).toContainText('/hooks/:key')
  await panel.getByTestId('rotate-hook-key').click()
  await page.getByRole('button', { name: 'Create new key' }).click()
  await expect(dialog).toBeVisible()
  const second = await hookUrl()
  expect(second).toMatch(/\/hooks\/[\w-]{20,}$/)
  expect(second).not.toBe(first)
  await dialog.getByRole('button', { name: 'I copied it' }).click()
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
  await step.getByTestId('retry-from-step').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Retry from here' }).click()
  await expect(page).not.toHaveURL(new RegExp(runId))
  await expect(page.locator('[data-step="boom"]')).toHaveAttribute('data-status', 'failed')
  await api.patch(`/v1/projects/${PID}/automations/${failing}`, { data: { enabled: false } })
})
