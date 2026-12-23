// 0.37 (TES-374): AI governance in the Studio.
//  1. Desktop and 375 px, nothing saved: the AI sub-pages (Projects, Usage, Calls) open from the sub-page links; Usage
//     has its tiles; Calls shows the calls or the conversations; the calls list and the call page render
//     a call (the list and the call are intercepted): request (system prompt, messages), response (JSON, stop reason),
//     the truncated marker, copy buttons; no horizontal scroll.
//  2. 0.38 (TES-383), desktop and 375 px, nothing saved: Server admin › AI › Projects › a project: every card with its owner
//     label, a custom model set from a catalog and a typed id, reordering (buttons and the keyboard), a test (intercepted).
//  3. Desktop, a real round trip against a tiny OpenAI-compatible mock in the test process: Server admin › AI › Projects turns AI
//     on with the quick switch and opens the project's AI page, which saves a custom set (a model of the mock's catalog
//     that is not one of the instance's models, reordered and tested) and a weekly budget; project Settings › AI ticks a role and writes the
//     assistant's persona (TES-551: the assistant agent and its persona instruction); an editor (role not allowed) gets no ✨ while the admin does; an AI action lands in the log and
//     its page shows the prompt and the mock's answer. Everything is restored in a finally block.
//  4. 2026-11-16, desktop and 375 px: a call and a conversation (/instance/ai/calls/<id>)
//     open on pages of their own instead of sheets (intercepted): reload, the back link keeps the filters, not found.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, seeded, studio, uid, PID, createDoc, withInstanceLlm, allFields } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

const CALL = {
  id: 'aic_e2e_call_1', ts: new Date().toISOString(), projectId: PID, organizationId: null, dataset: 'production',
  principal: { kind: 'user', id: 'usr_e2e', label: 'Demo Admin', userId: 'usr_e2e' }, feature: 'action', plugin: null, conversationId: null, messageId: null, automationRunId: null,
  provider: 'openrouter', connectionId: 'openrouter', modelRequested: 'anthropic/claude-sonnet-5-5', modelAnswered: 'openai/gpt-4o-mini', fallback: true,
  tokens: { input: 1834, output: 212, cached: 512 }, costUsd: 0.00191, latencyMs: 1420, status: 'ok', errorCode: null, errorMessage: null, requestId: 'req_e2e',
  details: { action: 'summarize' }, hasBody: true,
}
const BODY = {
  call: CALL,
  body: { bytes: 262000, truncated: true, body: {
    request: { system: 'You are the writing assistant of the e2e project.', messages: [{ role: 'user', content: 'Summarize this post…[truncated 1200 characters]' }], tools: [], responseFormat: { type: 'json_schema' }, maxTokens: null },
    response: { output: { summary: 'A short summary from e2e' }, toolCalls: [], stopReason: 'end', usage: { inputTokens: 1834, outputTokens: 212 } },
  } },
}

test('AI sub-pages, the Log list and the call page (intercepted), without horizontal scroll', async ({ page }) => {
  await page.route((u) => u.pathname === '/v1/instance/ai/calls', (r) => r.fulfill({ json: { calls: [CALL], total: 1, page: 1, pageSize: 50, pages: 1 } }))
  await page.route((u) => u.pathname === `/v1/instance/ai/calls/${CALL.id}`, (r) => r.fulfill({ json: BODY }))
  await page.goto('/admin/instance/ai/projects')
  await expect(page.getByRole('heading', { name: 'AI projects', level: 1 })).toBeVisible()
  await expect(page.getByTestId('ai-projects').locator(`[data-testid="ai-project-row"][data-id="${PID}"]`)).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // The sub-pages: the sidebar from 1024 px, the strip of links below.
  const link = async (sub: string) => {
    const side = page.getByTestId(`admin-nav-ai-${sub}`)
    await (await side.isVisible() ? side : page.getByTestId(`ai-subnav-${sub}`)).click()
    await expect(page).toHaveURL(new RegExp(`/admin/instance/ai/${sub}`))
  }
  // TES-823: Pause all agents has its own page, not Providers.
  await link('agents')
  await expect(page.getByRole('heading', { name: 'AI agents', level: 1 })).toBeVisible()
  await expect(page.getByTestId('instance-agents-pause')).toBeVisible()
  await link('usage')
  await expect(page.getByRole('heading', { name: 'AI usage', level: 1 })).toBeVisible()
  await expect(page.getByTestId('ai-usage-tiles')).toBeVisible()
  await expect(page.getByTestId('ai-filters').getByTestId('period-picker')).toBeVisible()
  await link('calls')
  await expect(page.getByRole('heading', { name: 'AI calls', level: 1 })).toBeVisible()
  await expect(page.getByTestId('ai-calls')).toHaveAttribute('data-show', 'calls')
  // The list shows the conversations, then the calls again.
  await page.getByTestId('ai-calls-show-conversations').click()
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/calls\?show=conversations$/)
  await expect(page.getByTestId('ai-conversations').or(page.getByText('No assistant on this server yet'))).toBeVisible()
  await page.getByTestId('ai-calls-show-calls').click()
  await expect(page.getByTestId('ai-calls')).toHaveAttribute('data-show', 'calls')

  // The list: who, what, the model requested → answered (a fallback), cost and status.
  const row = page.getByTestId('ai-call-row')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Demo Admin')
  await expect(row).toContainText('AI action')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // The call's page: facts, request, response, truncation; its own address.
  await row.click()
  await expect(page).toHaveURL(/\/instance\/ai\/calls\/aic_e2e_call_1\?show=calls$/)
  const sheet = page.getByTestId('ai-call-page')
  await expect(sheet).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(sheet).toContainText('Fallback answered')
  await expect(sheet).toContainText('openai/gpt-4o-mini')
  await expect(sheet).toContainText('512 cached')
  await expect(sheet.getByTestId('ai-call-truncated')).toBeVisible()
  await expect(sheet.getByTestId('ai-call-system')).toContainText('writing assistant of the e2e project')
  await expect(sheet.getByTestId('ai-call-message')).toContainText('Summarize this post')
  await expect(sheet.getByTestId('ai-call-response')).toContainText('A short summary from e2e')
  await expect(sheet.getByTestId('ai-call-stop')).toHaveText('stop: end')
  await expect(sheet.getByTestId('ai-call-system').getByRole('button', { name: 'Copy' })).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await sheet.getByTestId('ai-call-back').click()
  await expect(page).toHaveURL(/\/instance\/ai\/calls\?show=calls$/)
  await expect(row).toHaveCount(1)

  // Project Settings › AI: state, roles and knowledge (TES-946: the agents, the usage and the calls are the tabs next door), no horizontal scroll.
  await page.goto(studio('/settings/ai'))
  await expect(page.getByTestId('ai-roles').getByTestId('ai-role')).not.toHaveCount(0)
  await expect(page.getByTestId('ai-agents-summary')).toHaveCount(0)
  await expect(page.getByTestId('ai-knowledge-dataset').first()).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

// 0.38 (TES-383): the project's AI page in Server admin › AI › Projects at desktop and 375 px, nothing saved: every card, the
// owner labels, a custom set from a catalog (the connection, the catalog and the test are intercepted), reordering by
// keyboard and the up/down buttons, the test result; no horizontal scroll.
test('Server admin › AI › Projects › a project: every card, a custom set from the catalog, test (intercepted), no horizontal scroll', async ({ page }) => {
  await page.route((u) => u.pathname === `/v1/projects/${PID}/ai`, async (r) => {
    if (r.request().method() !== 'GET') return r.continue()
    const res = await r.fetch()
    const json = await res.json()
    // Start from the instance default whatever the round-trip test (another worker) saved meanwhile.
    if (json.settings) json.settings.models = null
    json.effective.connections = [{ id: 'or', kind: 'openrouter', label: 'OpenRouter', reportsCost: true, vision: 'listed' }]
    json.effective.instanceModels = [{ key: 'or/anthropic/claude-sonnet-5-5', providerId: 'or', provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5', vision: true, role: 'main' }]
    await r.fulfill({ response: res, json })
  })
  await page.route((u) => u.pathname === '/v1/instance/ai/models', (r) => r.fulfill({ json: { provider: 'openrouter', providerId: 'or', baseUrl: 'https://openrouter.ai/api/v1', keyChecked: true, ms: 12, count: 3, models: [
    { id: 'anthropic/claude-sonnet-5-5', name: 'Anthropic: Claude Sonnet 5.5', vision: true, priceInput: 3, priceOutput: 15, contextLength: 1000000, structuredOutputs: true },
    { id: 'google/gemini-3-flash', name: 'Google: Gemini 3 Flash', vision: true, priceInput: 0.3, priceOutput: 2.5, contextLength: 1000000, structuredOutputs: true },
    { id: 'meta-llama/llama-4-text', name: 'Meta: Llama 4 (text)', vision: false, priceInput: 0.2, priceOutput: 0.6, contextLength: 131072, structuredOutputs: true },
  ] } }))
  await page.route((u) => u.pathname === `/v1/projects/${PID}/ai/test`, (r) => {
    const models = (r.request().postDataJSON()?.models ?? []) as { provider: string; model: string }[]
    r.fulfill({ json: { ok: true, provider: 'openrouter', model: models[0]?.model, ms: 300, usage: null, summary: `${models[0]?.model} answered in 300 ms.`, source: 'project',
      results: models.map((m, i) => ({ index: i, role: i ? 'fallback' : 'main', providerId: m.provider, provider: 'openrouter', model: m.model, ok: true, ms: 300 + i, answer: `Hello from ${m.model}`, usage: null })) } })
  })
  await page.goto(`/admin/instance/ai/projects/${PID}`)
  const detail = page.getByTestId('ai-project-detail')
  await expect(detail).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  for (const id of ['ai-access', 'ai-roles', 'ai-models-editor', 'ai-budget', 'ai-agents-summary', 'ai-knowledge', 'ai-log-card']) await expect(detail.getByTestId(id)).toBeVisible()
  await expect(detail.locator('[data-testid="ai-owner"][data-owner="instance"]').first()).toHaveText('Set by instance admins')
  await expect(detail.locator('[data-testid="ai-owner"][data-owner="project"]').first()).toHaveText('Set by project admins')
  await expect(detail.getByTestId('ai-project-open-settings')).toHaveAttribute('href', new RegExp(`/p/${PID}/[^/]+/settings/ai$`))
  await expect(detail.getByTestId('ai-models-instance')).toContainText('anthropic/claude-sonnet-5-5')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // A custom set from the catalog: name, context, image input and prices; a typed id.
  await detail.getByTestId('ai-models-custom').click()
  await expect(detail.getByTestId('ai-models-empty')).toBeVisible()
  await detail.getByTestId('ai-models-add').click()
  const catalog = page.getByTestId('ai-catalog-dialog')
  await expect(catalog.getByTestId('ai-catalog-option')).toHaveCount(3)
  await catalog.getByTestId('ai-catalog-search').fill('gemini')
  await expect(catalog.getByTestId('ai-catalog-option')).toHaveCount(1)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await catalog.locator('[data-testid="ai-catalog-option"][data-id="google/gemini-3-flash"]').click()
  await detail.getByTestId('ai-models-add').click()
  await catalog.getByTestId('ai-catalog-search').fill('mistral/mistral-large-2511')
  await catalog.getByTestId('ai-catalog-typed').click()
  await expect(detail.getByTestId('ai-model-id')).toHaveText(['google/gemini-3-flash', 'mistral/mistral-large-2511'])
  // Reorder: the up button, then the drag handle by keyboard (space, arrow, space).
  await detail.getByRole('button', { name: 'Move mistral/mistral-large-2511 up' }).click()
  await expect(detail.getByTestId('ai-model-id')).toHaveText(['mistral/mistral-large-2511', 'google/gemini-3-flash'])
  // Wait for the drag to start (dnd-kit marks the handle aria-pressed) instead of a fixed delay: under a full e2e run
  // the arrow key arrived before the keyboard drag began.
  // Phones have no keyboard drag (the up/down buttons above cover them); desktop checks the keyboard path.
  if (test.info().project.name !== 'mobile') {
    const handle = detail.getByRole('button', { name: 'Reorder google/gemini-3-flash' })
    await handle.focus()
    await page.keyboard.press('Space')
    await expect(handle).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('ArrowUp')
    // Drop only once dnd-kit has moved the item: it announces the move in its live region (a fixed delay raced under load).
    await expect(page.locator('[id^="DndLiveRegion"]')).toContainText('was moved over')
    await page.waitForTimeout(300) // the keyboard move animates; a drop key during it is ignored
    await page.keyboard.press('Space')
    await expect(handle).not.toHaveAttribute('aria-pressed', 'true')
    await expect(detail.getByTestId('ai-model-id')).toHaveText(['google/gemini-3-flash', 'mistral/mistral-large-2511'])
  } else {
    await detail.getByRole('button', { name: 'Move google/gemini-3-flash up' }).click()
    await expect(detail.getByTestId('ai-model-id')).toHaveText(['google/gemini-3-flash', 'mistral/mistral-large-2511'])
  }
  // Options: images and price per model.
  await detail.locator('[data-testid="ai-model-row"][data-model="mistral/mistral-large-2511"]').getByTestId('ai-model-options').click()
  await expect(detail.getByTestId('ai-model-vision')).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  // Test the draft: one row per model.
  await detail.getByTestId('ai-models-test').click()
  const result = detail.getByTestId('ai-models-test-result')
  await expect(result).toHaveAttribute('data-result', 'ok')
  await expect(result.getByTestId('ai-models-test-result-row')).toHaveCount(2)
  await expect(result).toContainText('Hello from mistral/mistral-large-2511')
  // The save bar names the change; undo restores the instance default (nothing is saved here).
  await expect(page.getByTestId('ai-save-bar')).toContainText('models')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await page.getByTestId('ai-save-bar').getByRole('button', { name: 'Undo' }).click()
  await expect(detail.getByTestId('ai-models-editor')).toHaveAttribute('data-mode', 'default')
})

let mock: Server
let base = ''
test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      // 0.38: the connection's catalog, with a model that is not one of the instance's models.
      if (req.method === 'GET' && req.url?.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'e2e-gov-main' }, { id: 'e2e-gov-small' }, { id: 'e2e-catalog-extra' }] }))
      let model = 'e2e-gov-main'
      try { model = JSON.parse(body).model ?? model } catch { /* the model list */ }
      res.end(JSON.stringify({ model, choices: [{ message: { content: JSON.stringify({ summary: `Summary from ${model}`, excerpt: `Summary from ${model}`, answer: `Hello from ${model}` }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 420, completion_tokens: 42 } }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
})
test.afterAll(() => new Promise<void>((r) => mock.close(() => r())))

test('knowledge sources: the types in force are said; the list opens on Choose (TES-967; nothing is saved)', async ({ page }) => {
  await page.goto(studio('/settings/ai'))
  const row = page.getByTestId('ai-knowledge-dataset').first()
  const types = row.getByTestId('ai-knowledge-types')
  await expect(row).toBeVisible()
  if (await types.count()) await row.getByRole('checkbox').first().click()
  await row.getByRole('checkbox').first().click() // a source without limits
  await expect(types).toContainText('Every type')
  await expect(row.getByRole('group')).toHaveCount(0)
  await row.getByTestId('ai-knowledge-choose').focus()
  await page.keyboard.press('Enter')
  await expect(row.getByTestId('ai-knowledge-choose')).toHaveAttribute('aria-expanded', 'true')
  await row.getByRole('group').getByRole('checkbox').first().click()
  await expect(types).toContainText(/^Only /)
  await row.getByTestId('ai-knowledge-choose').click()
  await expect(row.getByRole('group')).toHaveCount(0)
  await expect(types).toContainText(/^Only .*Change$/)
})

test('round trip: Server admin › AI › Projects, Settings › AI, an editor without AI, the log of a real call', async ({ page, api, browser }, info) => { test.setTimeout(150_000); await withInstanceLlm(async () => { // 0.37: one Server admin › AI test at a time
  test.skip(info.project.name !== 'desktop', 'changes the whole server: from one project only')
  const llm = await (await api.get('/v1/instance/ai')).json()
  test.skip(llm.source === 'stored', 'a saved setting decides')
  const before = (await (await api.get(`/v1/projects/${PID}/ai`)).json()).settings
  // TES-551: the assistant agent is put back afterwards.
  const helperAtStart = (await (await api.get(`/v1/projects/${PID}/ai/agents/assistant`)).json()).agent
  const restoreHelper = async () => {
    await api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: helperAtStart.enabled, name: helperAtStart.name } })
  }
  const email = `${uid('ai-editor-')}@example.com`
  let editorId: string | null = null
  try {
    const put = await api.patch('/v1/instance/ai', { data: {
      providers: [{ id: 'mock', kind: 'openai-compatible', label: 'E2E mock', baseUrl: base, effort: null, headers: [] }],
      models: [{ provider: 'mock', model: 'e2e-gov-main', vision: false, priceInput: 3, priceOutput: 15 }, { provider: 'mock', model: 'e2e-gov-small', vision: false, priceInput: 0.2, priceOutput: 0.6 }],
      secrets: { mock: { apiKey: 'sk-e2e-gov-0123456789' } },
    } })
    expect(put.ok(), await put.text()).toBe(true)
    // Start from AI off and the default roles.
    expect((await api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: false, models: null, budget: null, roles: ['owner', 'admin'] } })).ok()).toBe(true)
    expect((await api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: false, name: 'Assistant' } })).ok()).toBe(true)

    // Server admin › AI › Projects: the quick switch turns AI on; the row opens the project's AI page.
    await page.goto('/admin/instance/ai/projects')
    await page.getByTestId('ai-projects-search').fill(PID)
    const row = page.locator(`[data-testid="ai-project-row"][data-id="${PID}"]`)
    await row.getByTestId('ai-project-enabled').click()
    await expect(page.getByText(/may use the server's models/)).toBeVisible() // TES-823
    await expect(row.getByTestId('ai-project-models')).toHaveText('The server’s models')
    await row.getByTestId('ai-project-open').click()
    await expect(page).toHaveURL(new RegExp(`/admin/instance/ai/projects/${PID}$`))
    const detail = page.getByTestId('ai-project-detail')
    await expect(detail.getByTestId('ai-project-state')).toHaveText('Allowed')
    await expect(detail.getByTestId('ai-models-instance')).toContainText('e2e-gov-main')

    // A custom set: e2e-catalog-extra (in the connection's catalog, not one of the instance's models), then e2e-gov-small
    // as a fallback; move the fallback up; test the draft; a 25 USD weekly budget; save.
    await detail.getByTestId('ai-models-custom').click()
    await detail.getByTestId('ai-models-add').click()
    const catalog = page.getByTestId('ai-catalog-dialog')
    await catalog.getByTestId('ai-catalog-search').fill('extra')
    await catalog.locator('[data-testid="ai-catalog-option"][data-id="e2e-catalog-extra"]').click()
    await detail.getByTestId('ai-models-add').click()
    await catalog.getByTestId('ai-catalog-search').fill('e2e-gov-small')
    await catalog.locator('[data-testid="ai-catalog-option"][data-id="e2e-gov-small"]').click()
    await expect(detail.getByTestId('ai-model-id')).toHaveText(['e2e-catalog-extra', 'e2e-gov-small'])
    await detail.getByRole('button', { name: 'Move e2e-gov-small up' }).click()
    await expect(detail.getByTestId('ai-model-id')).toHaveText(['e2e-gov-small', 'e2e-catalog-extra'])
    await detail.getByTestId('ai-models-test').click()
    const result = detail.getByTestId('ai-models-test-result')
    await expect(result).toHaveAttribute('data-result', 'ok')
    await expect(result.getByTestId('ai-models-test-result-row')).toHaveCount(2)
    await expect(result).toContainText('Hello from e2e-catalog-extra')
    await expect(detail.getByTestId('ai-budget-help')).toContainText('0 = unlimited')
    await detail.getByTestId('ai-budget-input').fill('25')
    await detail.getByTestId('ai-budget-period').click()
    await page.getByRole('option', { name: 'Week' }).click()
    await expect(detail.getByTestId('ai-budget-help')).toContainText('Monday at 00:00 UTC')
    await page.getByTestId('ai-save').click()
    await expect(page.getByText('AI settings saved')).toBeVisible()
    const s1 = (await (await api.get(`/v1/projects/${PID}/ai`)).json()).settings
    expect(s1).toMatchObject({ enabled: true, models: [{ provider: 'mock', model: 'e2e-gov-small' }, { provider: 'mock', model: 'e2e-catalog-extra' }], budget: { limitUsd: 25, period: 'week' } })
    await expect(detail.getByTestId('ai-budget-reset')).toContainText(/Resets in/)

    // Settings › AI: the state, a role; TES-551 (W-G2): the assistant agent (name and switch) on Settings › AI › Agents.
    await page.goto(studio('/settings/ai'))
    await expect(page.getByTestId('ai-roles')).toBeVisible()
    await expect(page.getByTestId('ai-state')).toHaveCount(0) // TES-825: on and usable, no callout repeats the switch
    await expect(page.getByTestId('ai-models-editor')).toBeVisible() // an instance admin edits the models here too
    await page.locator('[data-testid="ai-role"][data-role="contributor"]').getByRole('checkbox').click()
    await page.getByTestId('ai-save').click()
    await expect(page.getByText('AI settings saved')).toBeVisible()
    const s2 = (await (await api.get(`/v1/projects/${PID}/ai`)).json()).settings
    expect(s2.roles).toEqual(['owner', 'admin', 'contributor'])
    await page.getByRole('tab', { name: 'Agents' }).click()
    const helper = page.locator('[data-testid="agent-card"][data-agent="assistant"]')
    if ((await helper.getAttribute('data-enabled')) !== 'true') await helper.getByTestId('agent-enabled').click()
    await expect(helper).toHaveAttribute('data-enabled', 'true')
    await helper.getByTestId('agent-name').fill('E2E helper')
    await helper.getByTestId('agent-save').click()
    await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/ai/agents/assistant`)).json()).agent).toMatchObject({ enabled: true, name: 'E2E helper' })
    // TES-626: the effective prompt opens from Instructions.
    await page.getByRole('tab', { name: 'Instructions' }).click()
    await page.getByTestId('instructions-preview').click()
    await expect(page).toHaveURL(/\/settings\/ai\/instructions\/prompt/)
    await expect(page.getByTestId('prompt-preview')).toContainText('System prompt')
    await page.getByTestId('prompt-back').click()
    await expect(page).toHaveURL(/\/settings\/ai\/instructions$/)

    // The roles matrix shows Use AI from Settings › AI.
    await page.goto(studio('/settings/members/roles'))
    await expect(page.getByTestId('roles-ai-note')).toBeVisible()

    // An AI action as the admin (instance admin): logged with its prompt and the mock's answer.
    const id = await createDoc(api, 'post', { title: `AI governance ${uid()}`, slug: { _type: 'slug', current: uid('ai-gov-') } })
    const act = await api.post(`/p/${PID}/v1/agent/action/production`, { data: { action: 'summarize', documentId: id, dryRun: true } })
    expect(act.ok(), await act.text()).toBe(true)

    // The admin sees ✨ in the editor; an editor (role not allowed) does not.
    await page.goto(studio(`/content/post/${id}`))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await allFields(page) // ✨ shows on fields with an action to run (the title); the writing canvas has none
    await expect(page.getByTestId('field-ai-assist').first()).toBeAttached()
    await page.getByTestId('editor-ai-menu').click()
    await expect(page.getByRole('menuitem', { name: 'Fill empty fields' })).toBeVisible()
    await page.keyboard.press('Escape')
    const created = await api.post('/v1/instance/users', { data: { email, name: 'AI Editor', password: 'e2e-ai-editor-pass-1' } })
    expect(created.status(), await created.text()).toBe(201)
    editorId = (await created.json()).user.id
    expect((await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'editor' } })).ok()).toBe(true)
    const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
    try {
      expect((await ctx.request.post('/v1/auth/login', { data: { email, password: 'e2e-ai-editor-pass-1' } })).ok()).toBe(true)
      const status = await (await ctx.request.get(`/p/${PID}/v1/agent/status`)).json()
      expect(status).toMatchObject({ enabled: false, available: true, reason: 'ai_forbidden' })
      const ed = await ctx.newPage()
      await ed.goto(studio(`/content/post/${id}`))
      await expect(ed.getByTestId('editor-footer')).toBeVisible()
      await expect(ed.getByLabel('Title', { exact: true })).toBeVisible()
      // No ✨ on fields; the header's AI menu (when plugins add AI panels, such as AI readiness) has no AI actions,
      // only a quiet note where they would have been.
      await expect(ed.getByTestId('field-ai-assist')).toHaveCount(0)
      if (await ed.getByTestId('editor-ai-menu').count()) {
        await ed.getByTestId('editor-ai-menu').click()
        await expect(ed.getByTestId('editor-ai-off')).toHaveText('Your role cannot use AI assist in this project.')
        await expect(ed.getByRole('menuitem', { name: 'Fill empty fields' })).toHaveCount(0)
        await ed.keyboard.press('Escape')
      }
    } finally { await ctx.close() }

    // The project's AI calls (Settings › AI › Calls) and the call's page with the real body.
    await page.goto(studio('/settings/ai/calls?show=calls'))
    const call = page.getByTestId('ai-call-row').first()
    await expect(call).toContainText('AI action')
    await expect(call).toContainText('e2e-gov-small')
    await call.click()
    await expect(page).toHaveURL(/\/settings\/ai\/calls\/aic_[^/?]+\?show=calls$/)
    const sheet = page.getByTestId('ai-call-page')
    await expect(sheet.getByTestId('ai-call-system')).toBeVisible()
    await expect(sheet.getByTestId('ai-call-response')).toContainText('Summary from e2e-gov-small')
    await expect(sheet).toContainText('420 in')
    await sheet.getByTestId('ai-call-back').click()
    await expect(page).toHaveURL(/\/settings\/ai\/calls\?show=calls$/)
    // Opening it was recorded.
    await expect.poll(async () => JSON.stringify((await (await api.get(`/v1/projects/${PID}/activity?range=24h&pageSize=50`)).json()).events ?? []), { timeout: 10_000 }).toContain('ai.log_viewed')
  } finally {
    await api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: before.enabled, models: before.models?.map(({ visionDetected: _v, ...m }: Record<string, unknown>) => m) ?? null, budget: before.budget, roles: before.roles, knowledge: before.knowledge, logRetentionDays: before.logRetentionDays } })
    await restoreHelper()
    if (editorId) { await api.delete(`/v1/projects/${PID}/members/${editorId}`); await api.delete(`/v1/instance/users/${editorId}?force=true`) }
    if ((await (await api.get('/v1/instance/ai')).json()).source === 'stored') await api.delete('/v1/instance/ai')
  }
}) })

// 2026-11-16: a call and a conversation on pages of their own (intercepted): from the list, reload, back keeps the
// filters, not found; desktop and 375 px.
const CONV = {
  id: 'conv_e2e_page_1', projectId: PID, projectName: 'Demo', dataset: 'production', title: 'Improve the e2e title', documentId: null, messageCount: 2,
  model: 'e2e/model-a', inputTokens: 900, outputTokens: 120, cachedTokens: 0, costUsd: 0.0042, createdAt: new Date(Date.now() - 600e3).toISOString(), updatedAt: new Date(Date.now() - 500e3).toISOString(),
  user: { id: 'usr_e2e', email: 'demo@example.com', name: 'Demo Admin' },
}
const CONV_MSG = (o: Record<string, unknown>) => ({ conversationId: CONV.id, steps: [], proposals: [], citations: [], inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0, callIds: [], model: null, error: null, ...o })
const CONV_DETAIL = { conversation: CONV, readOnly: true, messages: [
  CONV_MSG({ id: 'm1', seq: 1, role: 'user', content: 'Make the e2e title clearer', createdAt: CONV.createdAt }),
  CONV_MSG({ id: 'm2', seq: 2, role: 'assistant', content: 'Proposed a clearer e2e title.', createdAt: CONV.updatedAt, model: 'e2e/model-a', inputTokens: 900, outputTokens: 120, costUsd: 0.0042,
    steps: [{ id: 's1', tool: 'read_documents', args: '{}', status: 'ok' }, { id: 's2', tool: 'propose_edit', args: '{}', status: 'error' }],
    proposals: [{ id: 'p1', documentId: 'd1', dataset: 'production', type: 'post', typeTitle: 'Post', title: 'E2E', created: false, changes: [{ path: 'title', label: 'Title', before: 'Old e2e title', after: 'New e2e title' }], summary: '', valid: true, errors: 0, status: 'applied' }] }),
] }

test('a call and a conversation open on pages of their own: reload, back keeps the filters, not found (intercepted)', async ({ page }) => {
  await page.route((u) => u.pathname === '/v1/instance/ai/calls', (r) => r.fulfill({ json: { calls: [CALL], total: 1, page: 1, pageSize: 50, pages: 1 } }))
  await page.route((u) => u.pathname === `/v1/instance/ai/calls/${CALL.id}`, (r) => r.fulfill({ json: BODY }))
  await page.route((u) => u.pathname === '/v1/instance/ai/conversations', (r) => r.fulfill({ json: { conversations: [CONV], total: 1 } }))
  await page.route((u) => u.pathname === `/v1/instance/ai/conversations/${CONV.id}`, (r) => r.fulfill({ json: CONV_DETAIL }))

  // The AI calls, filtered: the row is a link to the call's address, with the filters.
  await page.goto('/admin/instance/ai/calls?feature=action')
  const row = page.getByTestId('ai-call-row')
  await expect(row.getByRole('link')).toHaveAttribute('href', `/admin/instance/ai/calls/${CALL.id}?feature=action`)
  await row.click()
  const call = page.getByTestId('ai-call-page')
  await expect(call).toHaveAttribute('data-state', 'ready')
  await expect(call.getByRole('heading', { level: 1 })).toContainText('AI action')
  await expect(call.getByTestId('ai-call-usage')).toContainText('1,834 in')
  await expect(call.getByTestId('ai-call-usage')).toContainText(/1\.42? s/)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await page.reload()
  await expect(call.getByTestId('ai-call-system')).toContainText('writing assistant of the e2e project')
  await call.getByTestId('ai-call-back').click()
  await expect(page).toHaveURL(/\/instance\/ai\/calls\?feature=action&show=calls$/)
  await expect(page.getByTestId('filter-chip-feature')).toContainText('AI action')
  await page.goto('/admin/instance/ai/calls/aic_no_such_call')
  await expect(page.getByTestId('ai-call-page')).toHaveAttribute('data-state', 'not-found')
  await page.getByRole('link', { name: 'Back to the AI calls' }).click()
  await expect(page).toHaveURL(/\/instance\/ai\/calls\?show=calls$/)

  // The conversations, filtered by a search: the transcript with its steps and proposals, who, model, tokens and cost.
  await page.goto('/admin/instance/ai/calls?show=conversations&q=e2e')
  await page.getByTestId('ai-conversation-row').click()
  await expect(page).toHaveURL(new RegExp(`/instance/ai/calls/${CONV.id}\\?show=conversations&q=e2e$`))
  const conv = page.getByTestId('ai-conversation-page')
  await expect(conv).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(conv.getByRole('heading', { level: 1 })).toHaveText('Improve the e2e title')
  await expect(conv.getByTestId('ai-transcript-message')).toHaveCount(2)
  await expect(conv.getByTestId('ai-transcript-step')).toHaveCount(2)
  await expect(conv.getByTestId('ai-transcript-proposal')).toHaveAttribute('data-status', 'applied')
  await expect(conv.getByTestId('ai-conversation-facts')).toContainText('Demo Admin')
  await expect(conv.getByTestId('ai-conversation-facts')).toContainText('e2e/model-a')
  await expect(conv.getByTestId('ai-conversation-cost')).toHaveText('$0.0042')
  await expect(conv.getByTestId('ai-conversation-proposals')).toContainText('1 applied to the draft')
  await expect(conv.getByTestId('ai-conversation-calls')).toHaveAttribute('href', /\/instance\/ai\/calls\?show=calls&conversation=conv_e2e_page_1/)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await page.reload()
  await expect(conv.getByTestId('ai-transcript-message')).toHaveCount(2)
  await conv.getByTestId('ai-conversation-back').click()
  await expect(page).toHaveURL(/\/instance\/ai\/calls\?show=conversations&q=e2e$/)
  await expect(page.getByRole('textbox', { name: 'Search conversations' })).toHaveValue('e2e')
  await page.unroute((u) => u.pathname === `/v1/instance/ai/conversations/${CONV.id}`)
  await page.goto('/admin/instance/ai/calls/conv_no_such')
  await expect(page.getByTestId('ai-conversation-page')).toHaveAttribute('data-state', /not-found|error/)
})
