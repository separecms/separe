// 0.21 (WS-W) / 0.22 (TES-336): Server admin › AI, the server's LLM.
//  1. The form (desktop and 375 px): start with a provider, switch its kind, check the key (the model list), pick a model,
//     add a custom provider with an extra header, add a fallback and reorder it, then Test connection. The model list
//     and the dry run are intercepted (page.route): the request bodies are checked and nothing reaches a provider.
//  2. Desktop: a real round trip against a tiny OpenAI-compatible mock in the test process: a wrong key fails, the
//     right one answers, save, in effect at once (SEO insights no longer asks for an LLM), turn off again (restored in a
//     finally block). When the server's environment sets an LLM, the page is locked and says so.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, withInstanceLlm } from '../support/fixtures.ts'

let mock: Server
let base = ''
test.beforeAll(async () => {
  mock = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.headers.authorization !== 'Bearer sk-e2e-llm-key-0123456789') { res.statusCode = 401; res.end('{"error":{"message":"Incorrect API key"}}'); return }
      res.end(JSON.stringify({ model: 'e2e-llm-1', choices: [{ message: { content: '{"answer":"Hello from e2e-llm-1"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 3 } }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
})
test.afterAll(() => new Promise<void>((r) => mock.close(() => r())))

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

test('Server admin › AI: provider switch, model list, custom headers, fallback list and test connection (intercepted)', async ({ page, api }) => { test.setTimeout(150_000); await withInstanceLlm(async () => { // 0.37: one Server admin › AI test at a time
  const view = await (await api.get('/v1/instance/ai')).json()
  await page.goto('/admin/instance/ai')
  await expect(page.getByRole('heading', { name: 'AI', exact: true, level: 1 })).toBeVisible()
  test.skip(view.source === 'stored', 'a saved setting (another run) is in place')

  const listBodies: any[] = []
  await page.route((u) => u.pathname === '/v1/instance/ai/models', async (route) => {
    const body = route.request().postDataJSON()
    listBodies.push(body)
    await route.fulfill({ json: { provider: body.provider.kind, providerId: body.provider.id, baseUrl: 'https://openrouter.ai/api/v1', keyChecked: true, ms: 42, count: 2, models: [
      { id: 'anthropic/claude-sonnet-5-5', name: 'Anthropic: Claude Sonnet 5.5', vision: true, priceInput: 3, priceOutput: 15, contextLength: 1000000, structuredOutputs: true },
      { id: 'meta-llama/llama-4-text', name: 'Meta: Llama 4', vision: false, priceInput: 0.2, priceOutput: 0.6, contextLength: 131072, structuredOutputs: true },
    ] } })
  })
  let putBody: any = null
  await page.route((u) => u.pathname === '/v1/instance/ai', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    putBody = route.request().postDataJSON()
    await route.fulfill({ json: { ...view, dryRun: true, verify: { ok: false, provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5', ms: 812, usage: { inputTokens: 30, outputTokens: 9, costUsd: 0.00042 }, summary: 'anthropic/claude-sonnet-5-5 answered in 812 ms. 0 of 1 fallback answered.', results: [
      { index: 0, role: 'main', providerId: 'openrouter', provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5', ok: true, ms: 812, answer: 'Hello, I am Claude Sonnet 5.5', usage: { inputTokens: 30, outputTokens: 9, costUsd: 0.00042 } },
      { index: 1, role: 'fallback', providerId: 'custom', provider: 'openai-compatible', model: 'llama3.3:70b', ok: false, ms: 15, error: { code: 'agent_provider_unreachable', message: 'The AI provider could not be reached', hint: 'Check the base URL and that this server can make outbound HTTPS requests', response: null } },
    ] } } })
  })

  // Start with Anthropic, then switch the provider kind to OpenRouter.
  await expect(page.getByTestId('instance-ai-empty')).toBeVisible()
  await page.getByTestId('instance-ai-start-anthropic').click()
  const card = page.getByTestId('instance-ai-provider-card').first()
  await expect(card).toHaveAttribute('data-kind', 'anthropic')
  await expect(card.getByTestId('instance-ai-effort')).toBeHidden() // TES-946: rare fields are under Advanced
  await card.getByTestId('instance-ai-connection-advanced-toggle').click()
  await expect(card.getByTestId('instance-ai-effort')).toBeVisible()
  await card.getByTestId('instance-ai-provider-kind').click()
  await page.getByRole('option', { name: 'OpenRouter' }).click()
  await expect(card).toHaveAttribute('data-kind', 'openrouter')
  await expect(card.getByTestId('instance-ai-effort')).toHaveCount(0)
  await expect(card).toHaveAttribute('data-id', 'openrouter')
  await card.locator('input[data-secret="openrouter.apiKey"]').fill('sk-or-e2e-0123456789')
  await card.getByTestId('instance-ai-referer').fill('https://www.example.com')
  await card.getByTestId('instance-ai-title').fill('Example CMS')

  // Check key: the model list; then pick the main model from it.
  await card.getByTestId('instance-ai-check-provider').click()
  await expect(card.getByTestId('instance-ai-check-result')).toContainText('Key accepted. 2 models available')
  expect(listBodies[0]).toMatchObject({ provider: { kind: 'openrouter', referer: 'https://www.example.com', title: 'Example CMS' }, secrets: { apiKey: 'sk-or-e2e-0123456789' } })
  const main = page.getByTestId('instance-ai-model-row').first()
  await main.getByTestId('instance-ai-model-pick').click()
  await page.getByTestId('instance-ai-model-option').filter({ hasText: 'anthropic/claude-sonnet-5-5' }).click()
  await expect(main.getByTestId('instance-ai-model')).toHaveValue('anthropic/claude-sonnet-5-5')
  await expect(main.getByTestId('instance-ai-model-vision')).toHaveText('Auto: yes')

  // A custom provider with an extra header (sealed like a key).
  await page.getByTestId('instance-ai-add-provider').click()
  await page.getByTestId('instance-ai-add-openai-compatible').click()
  const custom = page.getByTestId('instance-ai-provider-card').nth(1)
  await expect(custom).toHaveAttribute('data-kind', 'openai-compatible')
  await custom.getByRole('button', { name: 'LM Studio' }).click()
  await expect(custom.getByTestId('instance-ai-base-url')).toHaveValue('http://localhost:1234/v1')
  await custom.getByTestId('instance-ai-connection-advanced-toggle').click()
  await custom.getByTestId('instance-ai-add-header').click()
  await custom.getByTestId('instance-ai-header-name').fill('X-Gateway-Key')
  await custom.locator('input[data-secret="custom.header.X-Gateway-Key"]').fill('gw-e2e-secret')

  // A fallback on the custom provider, text only; move it up and back down.
  await page.getByTestId('instance-ai-add-fallback').click()
  const fb = page.getByTestId('instance-ai-model-row').nth(1)
  await expect(fb).toHaveAttribute('data-role', 'fallback')
  await fb.getByTestId('instance-ai-model-provider').click()
  await page.getByRole('option', { name: /^Custom/ }).click()
  await fb.getByTestId('instance-ai-model').fill('llama3.3:70b')
  await fb.getByTestId('instance-ai-model-advanced-toggle').click()
  await fb.getByTestId('instance-ai-model-vision').click()
  await page.getByRole('option', { name: 'No, text only' }).click()
  await fb.getByTestId('instance-ai-model-up').click()
  await expect(page.getByTestId('instance-ai-model-row').first().getByTestId('instance-ai-model')).toHaveValue('llama3.3:70b')
  await page.getByTestId('instance-ai-model-row').first().getByTestId('instance-ai-model-down').click()
  await expect(page.getByTestId('instance-ai-model-row').first().getByTestId('instance-ai-model')).toHaveValue('anthropic/claude-sonnet-5-5')

  // TES-520, Use for: the assistant gets a model of its own (the same rows as above); translation stays on the default.
  const assistant = page.getByTestId('instance-ai-purpose-assistant')
  await expect(assistant).toBeHidden()
  await page.getByTestId('instance-ai-use-for-toggle').click()
  await expect(assistant).toHaveAttribute('data-source', 'default')
  await expect(assistant).toContainText('Uses the main model')
  await assistant.getByTestId('instance-ai-purpose-select-assistant').click()
  await page.getByRole('option', { name: 'Its own models' }).click()
  await expect(assistant).toHaveAttribute('data-source', 'purpose')
  await assistant.getByTestId('instance-ai-model').fill('anthropic/claude-haiku-4-5')
  await expect(page.getByTestId('instance-ai-purpose-translation')).toHaveAttribute('data-source', 'default')
  await noOverflow(page)

  // Test connection: one call per model, shown with time and answer.
  await page.getByTestId('instance-ai-verify').click()
  const result = page.getByTestId('instance-ai-result')
  await expect(result).toHaveAttribute('data-result', 'partial')
  await expect(result.getByTestId('instance-ai-result-row')).toHaveCount(2)
  await expect(result.getByTestId('instance-ai-result-row').first()).toContainText('Hello, I am Claude Sonnet 5.5')
  await expect(result.getByTestId('instance-ai-result-row').first()).toContainText('812 ms')
  await expect(result.getByTestId('instance-ai-result-row').nth(1)).toHaveAttribute('data-ok', 'false')
  expect(putBody).toMatchObject({
    dryRun: true, verify: true,
    providers: [{ id: 'openrouter', kind: 'openrouter', referer: 'https://www.example.com', title: 'Example CMS' }, { id: 'custom', kind: 'openai-compatible', baseUrl: 'http://localhost:1234/v1', headers: ['X-Gateway-Key'] }],
    models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5', vision: null }, { provider: 'custom', model: 'llama3.3:70b', vision: false }],
    secrets: { openrouter: { apiKey: 'sk-or-e2e-0123456789' }, custom: { headers: { 'X-Gateway-Key': 'gw-e2e-secret' } } },
    purposes: { assistant: [{ provider: 'openrouter', model: 'anthropic/claude-haiku-4-5' }], translation: null },
  })
  await noOverflow(page)
  expect((await (await api.get('/v1/instance/ai')).json()).source, 'nothing was saved').toBe('default')
}) })

test('Server admin › AI: test against a mock, save, in effect at once, turn off', async ({ page, api }, info) => { test.setTimeout(150_000); await withInstanceLlm(async () => { // 0.37: one Server admin › AI test at a time
  test.skip(info.project.name !== 'desktop', 'saving changes the whole server: from one project only')
  const view = await (await api.get('/v1/instance/ai')).json()
  test.skip(view.source === 'stored', 'a saved setting decides')
  await page.goto('/admin/instance/ai')
  await page.getByTestId('instance-ai-start-openai-compatible').click()
  const card = page.getByTestId('instance-ai-provider-card').first()
  await card.getByTestId('instance-ai-base-url').fill(base)
  await page.getByTestId('instance-ai-model-row').first().getByTestId('instance-ai-model').fill('e2e-llm-1')
  await card.locator('input[data-secret="custom.apiKey"]').fill('sk-wrong-key-0123456789')
  await page.getByTestId('instance-ai-verify').click()
  await expect(page.getByTestId('instance-ai-result')).toHaveAttribute('data-result', 'error')
  await expect(page.getByTestId('instance-ai-result')).toContainText('API key')
  await card.locator('input[data-secret="custom.apiKey"]').fill('sk-e2e-llm-key-0123456789')
  await page.getByTestId('instance-ai-verify').click()
  await expect(page.getByTestId('instance-ai-result')).toHaveAttribute('data-result', 'ok')
  await expect(page.getByTestId('instance-ai-result')).toContainText('Hello from e2e-llm-1')
  expect((await (await api.get('/v1/instance/ai')).json()).source, 'a test saves nothing').toBe('default')
  // TES-520: translation gets its own model; it is saved, shown and tested with the default chain.
  const translation = page.getByTestId('instance-ai-purpose-translation')
  await page.getByTestId('instance-ai-use-for-toggle').click()
  await translation.getByTestId('instance-ai-purpose-select-translation').click()
  await page.getByRole('option', { name: 'Its own models' }).click()
  await translation.getByTestId('instance-ai-model').fill('e2e-translate-1')

  try {
    await page.getByTestId('instance-ai-save').click()
    await expect(page.getByText('AI settings saved')).toBeVisible()
    await expect(page.getByTestId('instance-ai-status')).toContainText('Ready')
    await expect(page.getByTestId('instance-ai-status')).toContainText('e2e-llm-1')
    await expect(page.getByTestId('instance-ai-status-translation')).toContainText('e2e-translate-1')
    const saved = await (await api.get('/v1/instance/ai')).text()
    expect(saved).not.toContain('sk-e2e-llm-key')
    expect(JSON.parse(saved).settings.purposes).toMatchObject({ translation: [{ provider: 'custom', model: 'e2e-translate-1' }] })
    expect(JSON.parse(saved).effective.purposes.assistant.source).toBe('default')
    // In effect without a restart: the plugin page of SEO insights no longer asks for an LLM.
    await page.goto('/admin/instance/plugins/seo-insights')
    await expect(page.getByTestId('plugin-details-page')).toBeVisible()
    await expect(page.getByTestId('plugin-llm-missing')).toHaveCount(0)
    await page.goto('/admin/instance/ai')
    await page.getByTestId('instance-ai-test-current').click()
    await expect(page.getByTestId('instance-ai-result')).toContainText('Hello from e2e-llm-1')
    await expect(page.getByTestId('instance-ai-result-purpose')).toHaveAttribute('data-purpose', 'translation')
    await expect(page.getByTestId('instance-ai-purpose-translation')).toHaveAttribute('data-source', 'purpose')
    await page.getByTestId('instance-ai-reset').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByTestId('instance-ai-source')).toHaveText('Not configured')
  } finally {
    if ((await (await api.get('/v1/instance/ai')).json()).source === 'stored') await api.delete('/v1/instance/ai')
  }
}) })

// TES-943: Ollama against a stand-in for its own API: the list loads by itself, the test names the setting to change; the
// cloud asks for a key only.
test('Server admin › AI: Ollama and Ollama Cloud', async ({ page, api }) => { test.setTimeout(120_000); await withInstanceLlm(async () => {
  test.skip((await (await api.get('/v1/instance/ai')).json()).source === 'stored', 'a saved setting is in place')
  const ollama = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      const send = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)) }
      if (req.url === '/api/tags') return send({ models: [{ model: 'qwen3:8b' }, { model: 'nomic-embed-text' }] })
      if (req.url === '/api/show') return send({ capabilities: body.model === 'qwen3:8b' ? ['completion', 'tools'] : ['embedding'], model_info: { 'qwen3.context_length': 262144 } })
      if (req.url === '/api/ps') return send({ models: [{ model: 'qwen3:8b', context_length: 4096 }] })
      if (!body.tools) return send({ model: body.model, choices: [{ message: { content: '{"answer":"Hello from qwen3"}' }, finish_reason: 'stop' }] })
      res.setHeader('content-type', 'text/event-stream')
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'report_ready', arguments: '{"ready":true}' } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`)
    })
  })
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()))
  try {
    await page.goto('/admin/instance/ai')
    await page.getByTestId('instance-ai-start-ollama').click()
    const card = page.getByTestId('instance-ai-provider-card').first()
    await expect(card.getByTestId('instance-ai-base-url')).toHaveAttribute('placeholder', 'http://localhost:11434/v1')
    await card.getByTestId('instance-ai-base-url').fill(`http://127.0.0.1:${(ollama.address() as AddressInfo).port}`)
    await card.getByTestId('instance-ai-check-provider').click()
    await expect(card.getByTestId('instance-ai-check-result')).toContainText('1 model available')
    await expect(card.getByTestId('instance-ai-check-result')).toContainText('cannot chat is left out')
    await page.getByTestId('instance-ai-model-pick').click()
    await page.getByTestId('instance-ai-model-option').filter({ hasText: 'qwen3:8b' }).click()
    await page.getByTestId('instance-ai-verify').click()
    const result = page.getByTestId('instance-ai-result')
    await expect(result).toHaveAttribute('data-result', 'limits')
    await expect(result.locator('[data-check="tools"]')).toHaveAttribute('data-status', 'ok')
    await expect(result.locator('[data-check="context"]')).toHaveAttribute('data-status', 'warn')
    await expect(result.locator('[data-check="context"]')).toContainText('OLLAMA_CONTEXT_LENGTH=64000 ollama serve')

    await page.getByTestId('instance-ai-add-provider').click()
    await page.getByTestId('instance-ai-add-ollama-cloud').click()
    const cloud = page.getByTestId('instance-ai-provider-card').nth(1)
    await expect(cloud.locator('input[data-secret="ollama-cloud.apiKey"]')).toBeVisible()
    await expect(cloud.getByTestId('instance-ai-base-url')).toHaveCount(0)
  } finally { await new Promise<void>((r) => ollama.close(() => r())) }
}) })

// 0.37 (TES-374): Server admin › AI has sub-pages. Providers is the default (/instance/ai); an unknown one goes back to it;
// each is in ⌘K as Server admin › AI › <page>.
test('Server admin › AI sub-pages: the default page, an unknown sub-page, ⌘K entries', async ({ page }) => {
  await page.goto('/admin/instance/ai/providers')
  await expect(page.getByRole('heading', { name: 'AI', exact: true, level: 1 })).toBeVisible()
  await expect(page.getByTestId('instance-ai-status')).toBeVisible()
  await page.goto('/admin/instance/ai/nothing-here')
  await expect(page).toHaveURL(/\/admin\/instance\/ai$/)
  await expect(page.getByRole('heading', { name: 'AI', exact: true, level: 1 })).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) >= 1024) {
    await expect(page.getByTestId('admin-nav-ai-providers')).toHaveAttribute('aria-current', 'page')
    for (const s of ['projects', 'instructions', 'usage', 'calls']) await expect(page.getByTestId(`admin-nav-ai-${s}`)).toBeVisible()
  } else {
    await expect(page.getByTestId('ai-subnav-providers')).toHaveAttribute('aria-current', 'page')
  }
  await page.getByRole('button', { name: 'Search or jump to…' }).click()
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  // The log and the conversations are the Calls page; "ai log" finds it.
  await palette.getByRole('combobox').fill('ai log')
  await palette.getByRole('option', { name: /^Server admin › AI › Calls/ }).click()
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/calls$/)
  await expect(page.getByRole('heading', { name: 'AI calls', level: 1 })).toBeVisible()
  await noOverflow(page)
})
