// TES-551 (M5): evals, usage per agent and the trace export in the Studio, desktop and 375 px. Like ai-agents.spec.ts the
// spec starts its own throwaway server with the AI and agents modules on, and a tiny OpenAI-compatible mock model in
// the test process; the same mock answers as an OTLP/HTTP traces receiver (POST /v1/traces).
// Flow: the Evals of a custom agent's page (Settings › AI › Agents › <agent>, TES-626): a new case for it (the dry run refuses a bad regular expression and marks
// the check; it is removed), with three checks (changes nothing, the answer contains a text, an LLM judge rubric);
// edit it; Run evals shows the estimate, the judge switch re-estimates (one judge call), the run without the judge
// passes (the rubric is not judged) and opens from Recent eval runs. The assistant's evals (TES-769) run from the
// Agents tab and show the start of the answer. A run's "Turn into an eval case" link
// (?fromRun= on the agent's page) prefills the sheet. Settings › AI › Usage › By agent lists the agent. Server admin › AI › Trace export: turning it on
// without a URL is refused with the server's message, then a URL and a header are saved and a test span reaches the mock.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let mockUrl = ''
let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const AGENT = 'checker'
/** What the trace receiver got (the header of the test span). */
const traces: { apiKey: string | undefined }[] = []

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      if (req.url?.endsWith('/v1/traces')) {
        traces.push({ apiKey: req.headers['x-api-key'] as string | undefined })
        res.setHeader('content-type', 'application/json')
        res.end('{}')
        return
      }
      const body = raw ? JSON.parse(raw) : {}
      const content = 'All good: nothing to change.'
      const usage = { prompt_tokens: 800, completion_tokens: 20, cost: 0.0002 }
      if (body.stream) {
        const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-evals-1', choices: [{ index: 0, delta, finish_reason: finish }] })
        res.setHeader('content-type', 'text/event-stream')
        res.end([chunk({ role: 'assistant', content }), chunk({}, 'stop'), { choices: [], usage }].map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ model: 'e2e-evals-1', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  mockUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`
  const name = uid('evals-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the evals server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@evals.test', password: 'owner-password-1', projectName: 'Evals' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiOf()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/modules', { data: { modules: { ai: true, agents: true } } }))
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: `${mockUrl}/v1` }], models: [{ provider: 'main', model: 'e2e-evals-1' }], secrets: { main: { apiKey: 'sk-e2e-evals-0123456789' } } } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.post(`/v1/projects/${PID}/ai/agents`, { data: { name: 'Checker', slug: AGENT, role: 'contributor', enabled: true, instructions: 'Check posts and report.', tools: { toolsets: ['core'] } } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  await new Promise<void>((r) => mock.close(() => r()))
})

const apiOf = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser, mobile: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'horizontal overflow').toBeLessThanOrEqual(0)
/** Screenshots of the screens go to $EVALS_SHOTS when it is set. */
const SHOTS = process.env.EVALS_SHOTS
const shot = async (page: Page, name: string, mobile: boolean) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${mobile ? '375' : 'desktop'}.png`) }) }
const studio = (path: string) => `/admin/p/${PID}/production${path}`
/** Pick an option of a Radix select. */
const pick = async (page: Page, trigger: import('@playwright/test').Locator, option: string) => {
  await trigger.click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test('evals: a case with checks, edit it, the estimate and the judge switch, run it and read the results', async ({ browser }, info) => {
  test.setTimeout(120_000)
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const title = `Reports without changes ${uid()}`
  try {
    await page.goto(studio(`/settings/ai/agents/${AGENT}`))
    await expect(page.getByTestId('agent-evals').getByTestId('evals-view')).toBeVisible()
    await expect(page.getByTestId('evals-empty')).toBeVisible()
    await expect(page.getByTestId('eval-runs-empty')).toBeVisible()
    if (mobile) await noOverflow(page)

    // New case: the only custom agent is picked; a title, the task and checks.
    await page.getByTestId('eval-case-new').click()
    const sheet = page.getByTestId('eval-case-sheet')
    await expect(sheet).toHaveAttribute('data-case', 'new')
    await expect(sheet.getByTestId('eval-case-agent')).toContainText('Checker')
    await sheet.getByTestId('eval-case-title').fill(title)
    await sheet.getByTestId('eval-case-task').fill('Check the newest post and report what you would change.')
    // Add a check from the menu (opened again if a re-render of the sheet closed it right after the click).
    const addCheck = (kind: string) => expect(async () => {
      if (!(await page.getByTestId(`eval-check-add-${kind}`).isVisible())) await sheet.getByTestId('eval-check-add').click()
      await page.getByTestId(`eval-check-add-${kind}`).click({ timeout: 2_000 })
    }).toPass({ timeout: 15_000 })
    // The first check (Calls a tool) becomes "Changes nothing".
    await pick(page, sheet.getByTestId('eval-check-kind-select').first(), 'Changes nothing')
    await addCheck('contains')
    await sheet.locator('[data-testid="eval-check"][data-kind="contains"]').getByTestId('eval-check-text').fill('nothing to change')
    await addCheck('judge')
    await sheet.locator('[data-testid="eval-check"][data-kind="judge"]').getByTestId('eval-check-rubric').fill('The report says whether something needs a change.')
    // The server's dry run refuses a bad regular expression: its message and hint, and the check is marked.
    await addCheck('regex')
    const regex = sheet.locator('[data-testid="eval-check"][data-kind="regex"]')
    await regex.getByTestId('eval-check-pattern').fill('(unclosed')
    const effect = sheet.getByTestId('eval-case-check')
    await expect(effect).toHaveAttribute('data-state', 'refused', { timeout: 15_000 })
    await expect(effect).toHaveAttribute('data-code', 'invalid_ai_eval_case')
    await expect(effect).toContainText('checks[3].pattern')
    await expect(regex).toHaveAttribute('data-invalid', 'true')
    await expect(sheet.getByTestId('eval-case-save')).toBeDisabled()
    await regex.getByTestId('eval-check-remove').click()
    await expect(effect).toHaveAttribute('data-state', 'ok', { timeout: 15_000 })
    if (mobile) await noOverflow(page)
    await shot(page, 'eval-case-sheet', mobile)
    await sheet.getByTestId('eval-case-save').click()
    await expect(sheet).toBeHidden()

    // The list: the agent's cases, with the kinds of their checks.
    const group = page.locator(`[data-testid="eval-agent-group"][data-agent="${AGENT}"]`)
    const row = group.getByTestId('eval-case-row').filter({ hasText: title })
    await expect(row).toHaveAttribute('data-enabled', 'true')
    await expect(row.locator('[data-testid="eval-check-kind"]')).toHaveCount(3)
    await expect(row.locator('[data-testid="eval-check-kind"][data-kind="no_writes"]')).toHaveText('Changes nothing')
    if (mobile) await noOverflow(page)

    // Edit: a new title.
    await row.getByTestId('eval-case-open').click()
    await expect(sheet).not.toHaveAttribute('data-case', 'new')
    await expect(sheet.getByTestId('eval-check')).toHaveCount(3)
    await sheet.getByTestId('eval-case-title').fill(`${title} (edited)`)
    await expect(effect).toHaveAttribute('data-state', 'ok', { timeout: 15_000 })
    await sheet.getByTestId('eval-case-save').click()
    await expect(sheet).toBeHidden()
    await expect(group.getByTestId('eval-case-title-text').filter({ hasText: `${title} (edited)` })).toHaveCount(1)

    // Run evals: the estimate first; the judge switch re-estimates (one judge check, one variant).
    await page.getByTestId('evals-run-all').click()
    const dialog = page.getByTestId('run-evals-dialog')
    await expect(dialog).toHaveAttribute('data-stage', 'estimate')
    const est = dialog.getByTestId('run-evals-estimate')
    await expect(est).toHaveAttribute('data-state', 'ok')
    await expect(dialog.getByTestId('estimate-cases')).toHaveText('1')
    await expect(dialog.getByTestId('estimate-runs')).toHaveText('1')
    await expect(dialog.getByTestId('estimate-judge-calls')).toHaveText('0')
    await dialog.getByTestId('eval-judge').click()
    await expect(dialog.getByTestId('estimate-judge-calls')).toHaveText('1')
    await dialog.getByTestId('eval-judge').click()
    await expect(dialog.getByTestId('estimate-judge-calls')).toHaveText('0')
    await expect(est).toHaveAttribute('data-state', 'ok')
    if (mobile) await noOverflow(page)
    await shot(page, 'eval-estimate', mobile)
    await dialog.getByTestId('run-evals-go').click()

    // The run: it passes; the rubric is not judged (the judge was off).
    await expect(dialog).toHaveAttribute('data-stage', 'run')
    const run = dialog.getByTestId('eval-run')
    await expect(run).toHaveAttribute('data-status', 'succeeded', { timeout: 45_000 })
    await expect(run.getByTestId('eval-pass-rate')).toHaveText('100%')
    const result = run.getByTestId('eval-variant-result')
    await expect(result).toHaveAttribute('data-status', 'passed')
    await expect(result.locator('[data-testid="eval-check-result"][data-kind="contains"]')).toHaveAttribute('data-pass', 'true')
    await expect(result.locator('[data-testid="eval-check-result"][data-kind="no_writes"]')).toHaveAttribute('data-pass', 'true')
    await expect(result.locator('[data-testid="eval-check-result"][data-kind="judge"]')).toHaveAttribute('data-pass', 'null')
    await expect(result.getByTestId('eval-agent-run-link')).toHaveAttribute('href', /\/settings\/ai\/calls\/run_/)
    if (mobile) await noOverflow(page)
    await shot(page, 'eval-run', mobile)
    await dialog.getByTestId('run-evals-close').click()
    await expect(dialog).toBeHidden()

    // Recent eval runs: the run, which opens in a sheet.
    const runRow = page.getByTestId('eval-run-row').first()
    await expect(runRow).toHaveAttribute('data-status', 'succeeded')
    await expect(runRow.getByTestId('eval-run-row-summary')).toContainText('1 of 1 passed')
    // At 375 px the saved toast covers the list, and stays while the last tap is over it: move away, let it go.
    if (mobile) { await page.mouse.move(5, 5); await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 }) }
    await runRow.click()
    const runSheet = page.getByTestId('eval-run-sheet')
    await expect(runSheet.getByTestId('eval-run')).toHaveAttribute('data-status', 'succeeded')
    await expect(page).toHaveURL(/[?&]evalRun=/)
    if (mobile) await noOverflow(page)
    await runSheet.getByTestId('eval-run-sheet-close').click()
    await shot(page, 'evals-list', mobile)
    await runRow.click()
    await runSheet.getByTestId('eval-run-sheet-close').click()
    await expect(runSheet).toBeHidden()
    await expect(page).not.toHaveURL(/[?&]evalRun=/)
  } finally {
    await context.close()
  }
})

// TES-769: the assistant's evals on the Agents tab. A case is a message to the assistant; it runs as a turn of the
// person who starts the run, and the result shows the start of the answer.
test('evals of the assistant: a case, run it from the Agents tab, read the answer', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiOf()
  try {
    const title = uid('Assistant case ')
    const made = await api.post(`/v1/projects/${PID}/ai/evals/cases`, { data: { agent: 'assistant', title, input: { task: 'Is there anything to change in the newest post?' },
      checks: [{ kind: 'contains', text: 'nothing to change' }, { kind: 'no_writes' }] } })
    expect(made.status(), await made.text()).toBe(201)
    await page.goto(studio('/settings/ai/agents'))
    const section = page.getByTestId('assistant-evals')
    await expect(section).toBeVisible()
    await expect(section.getByTestId('eval-case-title-text').filter({ hasText: title })).toHaveCount(1)
    await section.getByTestId('evals-run-all').click()
    const dialog = page.getByTestId('run-evals-dialog')
    await expect(dialog.getByTestId('run-evals-estimate')).toHaveAttribute('data-state', 'ok')
    if (mobile) await noOverflow(page)
    await dialog.getByTestId('run-evals-go').click()
    const run = dialog.getByTestId('eval-run')
    await expect(run).toHaveAttribute('data-status', 'succeeded', { timeout: 45_000 })
    const result = run.getByTestId('eval-case-result').filter({ hasText: title }).getByTestId('eval-variant-result')
    await expect(result).toHaveAttribute('data-status', 'passed')
    await expect(result.getByTestId('eval-result-answer')).toContainText('nothing to change')
    if (mobile) await noOverflow(page)
    await shot(page, 'assistant-eval-run', mobile)
    await dialog.getByTestId('run-evals-close').click()
    await expect(dialog).toBeHidden()
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('evals from a run, and Activity › By agent', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiOf()
  try {
    // A background run of the agent (the mock answers at once).
    const started = await api.post(`/v1/projects/${PID}/ai/runs`, { data: { agent: AGENT, task: 'Check the post called Hello' } })
    expect(started.status(), await started.text()).toBe(202)
    const runId = (await started.json()).run.id as string
    await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/ai/runs/${runId}`)).json()).run?.status, { timeout: 30_000 }).toBe('succeeded')

    // "Turn into an eval case" links to ?fromRun=: the sheet opens prefilled (nothing saved yet).
    await page.goto(studio(`/settings/ai/agents/${AGENT}?fromRun=${runId}`))
    const sheet = page.getByTestId('eval-case-sheet')
    await expect(sheet).toHaveAttribute('data-case', 'new')
    await expect(sheet.getByTestId('eval-case-task')).toHaveValue('Check the post called Hello')
    await expect(sheet.getByTestId('eval-case-title')).toHaveValue('Check the post called Hello')
    await expect(sheet.locator('[data-testid="eval-check"][data-kind="tool_not_called"]').getByTestId('eval-check-tool')).toHaveValue('publish')
    await expect(page).not.toHaveURL(/fromRun=/)
    await expect(sheet.getByTestId('eval-case-check')).toHaveAttribute('data-state', 'ok', { timeout: 15_000 })
    if (mobile) await noOverflow(page)
    // Nothing typed yet: it closes without asking (nothing was saved).
    await sheet.getByTestId('eval-case-close').click()
    await expect(sheet).toBeHidden()

    // Usage › By agent: the agent's calls and runs; the mock reports no prompt cache.
    await page.goto(studio('/settings/ai/usage'))
    const usage = page.getByTestId('agent-usage')
    await expect(usage).toHaveAttribute('data-state', 'ok', { timeout: 15_000 })
    await expect(usage.getByTestId('agent-usage-no-cache')).toBeVisible()
    const row = usage.locator(`[data-testid="${mobile ? 'agent-usage-card' : 'agent-usage-row'}"]`).filter({ hasText: 'Checker' })
    await expect(row).toBeVisible()
    await expect(row).toContainText('Custom agent')
    // By agent follows the report's period (the filter bar on top).
    await page.getByTestId('period-picker').click()
    await page.getByRole('option', { name: 'Last 7 days' }).click()
    await expect(usage).toHaveAttribute('data-state', 'ok')
    await expect(row).toBeVisible()
    if (mobile) await noOverflow(page)
    await usage.scrollIntoViewIfNeeded()
    await shot(page, 'agent-usage', mobile)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('Server admin › AI › Trace export: a refusal, then a URL and a header, and a test span', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  try {
    await page.goto('/admin/instance/ai')
    // TES-825: a summary on the page; the form opens in a sheet (the page keeps one Save, for the models).
    await expect(page.locator('#ai-trace-export')).toContainText('No prompts or answers are sent')
    await expect(page.getByTestId('trace-export-summary')).toContainText('Off')
    await page.getByTestId('trace-export-open').click()
    const card = page.getByTestId('trace-export')
    await expect(card).toBeVisible()
    await expect(card.getByTestId('otel-test')).toBeDisabled()
    // On without a URL: the server refuses (the dry run), with its hint.
    await card.getByTestId('otel-enabled').click()
    await card.getByTestId('otel-save').click()
    const error = card.getByTestId('otel-error')
    await expect(error).toHaveAttribute('data-code', 'invalid_telemetry_settings')
    await expect(error).toContainText('endpoint')
    // A URL (the local mock: a localhost server may reach private addresses) and a header.
    await card.getByTestId('otel-endpoint').fill(`${mockUrl}/v1/traces`)
    await card.getByTestId('otel-header-add').click()
    await card.getByTestId('otel-header-name').fill('x-api-key')
    await card.getByTestId('otel-header-value').fill('secret-e2e')
    if (mobile) await noOverflow(page)
    await card.getByTestId('otel-save').click()
    await expect(card.locator('[data-testid="otel-header"][data-name="x-api-key"]')).toContainText('Set')
    await expect(card.getByTestId('otel-enabled')).toHaveAttribute('data-state', 'checked')
    await expect(card.getByTestId('otel-error')).toHaveCount(0)
    // A test span reaches the receiver with the header.
    const before = traces.length
    await card.getByTestId('otel-test').click()
    await expect(card.getByTestId('otel-test-result')).toHaveAttribute('data-ok', 'true')
    expect(traces.length).toBeGreaterThan(before)
    expect(traces.at(-1)?.apiKey).toBe('secret-e2e')
    if (mobile) await noOverflow(page)
    await card.scrollIntoViewIfNeeded()
    await shot(page, 'trace-export', mobile)
    // Off again (the export would otherwise keep sending to the mock).
    await card.getByTestId('otel-enabled').click()
    await card.getByTestId('otel-save').click()
    await expect(card.getByTestId('otel-enabled')).toHaveAttribute('data-state', 'unchecked')
    await expect(card.getByTestId('otel-save')).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('trace-export-summary')).toContainText(`${mockUrl}/v1/traces`)
  } finally {
    await context.close()
  }
})
