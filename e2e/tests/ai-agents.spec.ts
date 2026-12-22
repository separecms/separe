// TES-551 (M2): custom AI agents and their background runs in the Studio, desktop and 375 px. The model is a tiny
// OpenAI-compatible mock in the test process (streaming or not), so the spec starts its own throwaway server with the
// AI, agents and automations modules on (the seeded server's Server admin › AI and modules stay untouched).
// Flow: Settings › AI › Agents shows the project's kill switch; New agent creates an editor agent (the dry run checks
// it before Create); an automation with a manual trigger and one ai.agent step runs it; the agent's publish call is
// held (publishing is on the agent's default "ask a person first" list) and waits in All tasks › AI proposals, where it is approved with
// a comment; the run goes on,
// publishes and answers; Settings › AI › Calls › Runs lists it, and its page shows the answer, the steps, the held call, the
// document it wrote, and the revert plan (a published document needs the confirm box).
// Screenshots go to $M2_SHOTS when it is set.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const SHOTS = process.env.M2_SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

/** The mock model: publish the document the task names, then report. */
function reply(body: any): { content: string; toolCalls?: { id: string; name: string; arguments: string }[] } {
  const messages = body.messages as { role: string; content: unknown }[]
  const tools = messages.filter((m) => m.role === 'tool').length
  const text = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
  const doc = /publish the draft ([a-z0-9-]+)/i.exec(text)?.[1] ?? 'missing'
  // TES-932: one round of tools is not enough to count; the continued run finishes.
  if (/count the posts/i.test(text)) {
    if (/was continued with a fresh allowance/.test(text)) return { content: 'Counted every post.' }
    if (tools === 0) return { content: '', toolCalls: [{ id: 'call_count', name: 'query_content', arguments: JSON.stringify({ query: 'count(*[_type == "post"])' }) }] }
    return { content: 'I counted one part.\n\nNot finished: the posts of the second half' }
  }
  if (tools === 0) return { content: 'I will publish the draft.', toolCalls: [{ id: 'call_publish', name: 'publish', arguments: JSON.stringify({ ids: [doc] }) }] }
  return { content: `Published **${doc}** after a person approved it.` }
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      const r = reply(body)
      const usage = { prompt_tokens: 900, completion_tokens: 30, cost: 0.0003 }
      const calls = r.toolCalls?.map((c, i) => ({ index: i, id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }))
      if (body.stream) {
        const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-agent-1', choices: [{ index: 0, delta, finish_reason: finish }] })
        const events = [chunk({ role: 'assistant', content: r.content }), ...(calls ? [chunk({ tool_calls: calls }, 'tool_calls')] : [chunk({}, 'stop')]), { choices: [], usage }]
        res.setHeader('content-type', 'text/event-stream')
        res.end(events.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ model: 'e2e-agent-1', choices: [{ index: 0, message: { role: 'assistant', content: r.content, ...(calls ? { tool_calls: calls } : {}) }, finish_reason: calls ? 'tool_calls' : 'stop' }], usage }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('agents-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the agents server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@agents.test', password: 'owner-password-1', projectName: 'Agents' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiOf()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/modules', { data: { modules: { ai: true, agents: true, automations: true } } }))
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-agent-1' }], secrets: { main: { apiKey: 'sk-e2e-agents-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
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
/** A screenshot of the whole screen: the Studio scrolls inside a pane, so the test's own viewport grows to its height for a moment. */
const shot = async (page: Page, name: string, mobile: boolean) => {
  if (!SHOTS) return
  const size = page.viewportSize()!
  const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY !== 'visible').map((e) => e.scrollHeight - e.clientHeight), 0))
  await page.setViewportSize({ width: size.width, height: Math.min(size.height + tall, 6000) })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(SHOTS, `${name}-${mobile ? '375' : 'desktop'}.png`) })
  await page.setViewportSize(size)
}
const studio = (path: string) => `/admin/p/${PID}/production${path}`

test('agents: create an agent, run it from an automation, approve its held call in All tasks, see the run', async ({ browser }, info) => {
  test.setTimeout(150_000)
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiOf()
  const agentName = `Publisher ${uid()}`
  const slug = agentName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const doc = uid('agent-post-')
  try {
    // Settings › AI › Agents: the kill switch and the empty list of custom agents.
    await page.goto(studio('/settings/ai/agents'))
    await expect(page.getByTestId('custom-agents')).toBeVisible()
    await expect(page.getByTestId('project-agents-pause')).toHaveAttribute('data-paused', 'false')
    await expect(page.getByTestId('project-agents-pause')).toContainText('The assistant, AI actions and saved actions are not affected')
    await page.getByTestId('agents-new').click()

    // The editor: name (the slug follows), the editor role, its instructions; auto is offered only to editors.
    const editor = page.getByTestId('agent-editor')
    await expect(editor).toHaveAttribute('data-agent', 'new')
    // TES-820: a fresh form is not wrong yet: no red error until the name was left or Create was tried, and the
    // rest (role, tools, limits per run) is under Advanced. TES-935: what it may do shows before it has a name.
    await expect(editor.getByTestId('agent-name-error')).toHaveCount(0)
    await expect(editor.getByTestId('agent-check')).toHaveAttribute('data-state', 'incomplete')
    await expect(editor.getByTestId('agent-abilities').locator('[data-id="content.write"]')).toHaveAttribute('data-outcome', 'can', { timeout: 15_000 })
    await expect(editor.getByTestId('agent-limits')).toHaveCount(0)
    await expect(editor.getByTestId('agent-limit-maxSteps')).toHaveCount(0)
    await editor.getByTestId('agent-save').click()
    await expect(editor.getByTestId('agent-name-error')).toHaveText('Give the agent a name.')
    await expect(editor.getByTestId('agent-name')).toBeFocused()
    await expect(editor.getByTestId('agent-check')).toHaveAttribute('data-state', 'invalid')
    await editor.getByTestId('agent-name').fill(agentName)
    await expect(editor.getByTestId('agent-name-error')).toHaveCount(0)
    // "Publish too" brings the role it needs, and leaving it puts the role back.
    await editor.locator('#agent-autonomy-auto').click()
    await expect(editor.getByTestId('agent-abilities').locator('[data-id="content.publish"]')).toHaveAttribute('data-outcome', 'can', { timeout: 15_000 })
    await editor.locator('#agent-autonomy-approve').click()
    await expect(editor.getByTestId('agent-abilities').locator('[data-id="content.publish"]')).toHaveAttribute('data-outcome', 'cannot', { timeout: 15_000 })
    await editor.getByTestId('agent-advanced-toggle').click()
    await expect(editor.getByTestId('agent-slug')).toHaveValue(slug)
    await expect(editor.getByTestId('agent-limits')).toContainText('40 model calls')
    await editor.getByTestId('agent-role-editor').click()
    await editor.getByTestId('agent-instructions').fill('You publish drafts that are ready. Report what you did in one sentence.')
    await expect(editor.getByTestId('agent-check')).toHaveAttribute('data-state', 'ok', { timeout: 15_000 })
    if (mobile) await noOverflow(page)
    await shot(page, 'agent-editor-new', mobile)
    await editor.getByTestId('agent-save').click()
    await expect(page).toHaveURL(new RegExp(`/settings/ai/agents/${slug}$`))
    await expect(page.getByTestId('agent-editor')).toHaveAttribute('data-agent', slug)
    // Run is in view, with the focus, right after Create.
    await expect(page.getByTestId('agent-run')).toBeInViewport()
    await expect(page.getByTestId('agent-run')).toBeFocused()
    await expect(page.getByTestId('agent-spend')).toContainText('$0')
    await expect(page.getByTestId('agent-facts')).toContainText('Agent: ' + agentName)
    // TES-772: what it may do in one line, and "What it did" (no run yet).
    await expect(page.getByTestId('agent-may-do')).toContainText('Editor role')
    await expect(page.getByTestId('agent-activity')).toHaveAttribute('data-runs', '0')
    if (mobile) await noOverflow(page)
    await shot(page, 'agent-editor', mobile)

    // The list shows it with its role and autonomy.
    await page.getByTestId('agent-editor-back').click()
    const card = page.locator(`[data-testid="custom-agent-card"][data-agent="${slug}"]`)
    await expect(card).toContainText('Editor')
    await expect(card).toContainText('Write drafts')
    if (mobile) await noOverflow(page)
    await shot(page, 'agents-list', mobile)

    // A draft for it to publish, and an automation with a manual trigger and one ai.agent step.
    const mut = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ createOrReplace: { _id: `drafts.${doc}`, _type: 'post', title: 'Ready to go' } }] } })
    expect(mut.ok(), await mut.text()).toBe(true)
    const auto = uid('agent-flow-')
    const saved = await api.put(`/v1/projects/${PID}/automations/${auto}`, { data: { definition: {
      id: auto, title: `Run ${agentName}`, trigger: { type: 'manual' }, steps: [{ id: 'publish', type: 'ai.agent', with: { agent: slug, task: `Publish the draft ${doc}` } }],
    } } })
    expect(saved.ok(), await saved.text()).toBe(true)
    const enabled = await api.patch(`/v1/projects/${PID}/automations/${auto}`, { data: { enabled: true } })
    expect(enabled.ok(), await enabled.text()).toBe(true)
    // The builder shows the step with its agent picker.
    await page.goto(studio(`/automations/${auto}`))
    await expect(page.getByTestId('automation-builder')).toBeVisible()
    await expect(page.getByTestId('automation-builder')).toContainText('Run an AI agent')
    const started = await api.post(`/v1/projects/${PID}/automations/${auto}/run`, { data: {} })
    expect(started.status(), await started.text()).toBe(202)

    // The run holds its publish call (content.publish is on the agent's default list of what waits for a person).
    await expect.poll(async () => ((await (await api.get(`/v1/projects/${PID}/ai/runs?agent=${slug}`)).json()).runs as { status: string }[])[0]?.status, { timeout: 30_000 }).toBe('waiting')

    // All tasks › AI proposals (TES-879: the Inbox's tasks tab): the held call, its reason and arguments; approve it with a comment.
    await page.goto(studio('/inbox?tab=tasks&view=review'))
    const task = page.locator('[data-testid="ai-call-task"][data-tool="publish"]').filter({ hasText: agentName })
    await expect(task).toBeVisible({ timeout: 15_000 })
    await expect(task.getByTestId('ai-call-reason')).toContainText('Ask a person first') // publish waits by the agent's default list (content.publish)
    // TES-933: what it would do, to which document (by its title), and the dry run Separe made; the raw call behind a toggle.
    await expect(task.getByTestId('approval-headline')).toHaveText(/^Publish 1 \S+ now$/)
    await expect(task.getByTestId('approval-documents')).toContainText('Ready to go')
    await expect(task.getByTestId('approval-check')).toHaveText('Checked: 1 document, no errors.')
    await task.getByTestId('ai-call-args-toggle').click()
    await expect(task.getByTestId('ai-call-args')).toContainText(doc)
    if (mobile) await noOverflow(page)
    await shot(page, 'tasks-held-call', mobile)
    await task.getByTestId('ai-call-approve').click()
    const dialog = page.getByTestId('ai-call-decide-dialog')
    await expect(dialog.getByRole('heading')).toHaveText(/^Approve: Publish 1 \S+ now\?$/)
    await dialog.getByTestId('ai-call-comment').fill('Looks good')
    await dialog.getByTestId('ai-call-decide-confirm').click()
    await expect(dialog).toBeHidden()
    await expect(task).toHaveCount(0)

    // The run goes on: it publishes and answers.
    await expect.poll(async () => ((await (await api.get(`/v1/projects/${PID}/ai/runs?agent=${slug}`)).json()).runs as { status: string }[])[0]?.status, { timeout: 30_000 }).toBe('succeeded')
    const published = await (await api.get(`/p/${PID}/v1/data/doc/production/${doc}`)).json()
    expect(published.documents?.[0]?.title).toBe('Ready to go')

    // Settings › AI › Calls › Runs: the run, then its page.
    await page.goto(studio('/settings/ai/calls?show=runs'))
    await expect(page.getByTestId('ai-calls')).toHaveAttribute('data-show', 'runs')
    const row = page.locator(`[data-testid="run-row"][data-agent="${slug}"]`)
    await expect(row).toHaveAttribute('data-status', 'succeeded')
    await expect(row).toContainText('Automation')
    if (mobile) await noOverflow(page)
    await shot(page, 'runs-list', mobile)
    await row.click()
    const run = page.getByTestId('run-page')
    await expect(run).toHaveAttribute('data-status', 'succeeded')
    await expect(run.getByTestId('run-task')).toHaveText(`Publish the draft ${doc}`)
    await expect(run.getByTestId('run-answer')).toContainText(`Published ${doc} after a person approved it.`)
    await expect(run.locator('[data-testid="run-step"][data-kind="tool"][data-name="publish"][data-status="held"]')).toHaveCount(1)
    await expect(run.locator('[data-testid="run-step"][data-kind="tool"][data-name="publish"][data-status="ok"]')).toHaveCount(1)
    await expect(run.locator('[data-testid="run-step"][data-kind="model"]')).toHaveCount(2)
    const approval = run.getByTestId('run-approval')
    await expect(approval).toHaveCount(1)
    await expect(approval).toContainText('Looks good')
    await expect(run.locator(`[data-testid="run-write"][data-doc="${doc}"]`)).toContainText('created') // publishing creates the published document and removes the draft
    await expect(run.getByTestId('run-facts')).toContainText('2 tool calls')
    // TES-772: the report on top (it changed the document; nothing waits), the timeline's total.
    await expect(run.getByTestId('run-report')).toHaveAttribute('data-outcome', 'done')
    await expect(run.getByTestId('run-report-changed-doc')).toHaveAttribute('title', doc) // by its title; the id in the tooltip
    await expect(run.getByTestId('run-timeline-total')).toContainText('2 model calls')
    if (mobile) await noOverflow(page)
    await shot(page, 'run-detail', mobile)

    // Revert: the plan first; the published document needs the confirm box. Nothing is reverted here.
    await run.getByTestId('run-revert').click()
    const revert = page.getByTestId('revert-dialog')
    await expect(revert.getByTestId('revert-plan')).toContainText(doc)
    await expect(revert.locator('[data-testid="revert-summary"] [data-action="needs_confirm"]')).toBeVisible()
    const before = await revert.getByTestId('revert-go').textContent()
    await revert.getByTestId('revert-confirm').click()
    await expect(revert.locator('[data-testid="revert-summary"] [data-action="needs_confirm"]')).toHaveCount(0)
    await expect(revert.getByTestId('revert-go')).not.toHaveText(before ?? '')
    await expect(revert.getByTestId('revert-go')).toBeEnabled()
    if (mobile) await noOverflow(page)
    await revert.getByRole('button', { name: 'Cancel' }).click()
    await expect(revert).toBeHidden()
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('agents: a run that stops at a limit says so, and Continue goes on with it (TES-932)', async ({ browser }, info) => {
  const { context, page } = await signedIn(browser, info.project.name === 'mobile')
  const api = await apiOf()
  const slug = uid('counter-').toLowerCase()
  try {
    const made = await api.post(`/v1/projects/${PID}/ai/agents`, { data: { name: slug, slug, role: 'viewer', instructions: 'Count things.', tools: { toolsets: ['core'] }, limits: { maxSteps: 1 }, enabled: true } })
    expect(made.status(), await made.text()).toBe(201)
    const started = await api.post(`/v1/projects/${PID}/ai/runs`, { data: { agent: slug, task: 'Count the posts', dataset: 'production' } })
    expect(started.status(), await started.text()).toBe(202)
    const id = (await started.json()).run.id as string

    // Its page names the limit and what is left; the limit opens on the agent's page with the field focused.
    await page.goto(studio(`/settings/ai/calls/${id}`))
    const run = page.getByTestId('run-page')
    await expect(run.getByTestId('run-report')).toHaveAttribute('data-outcome', 'stopped', { timeout: 30_000 })
    await expect(run.getByTestId('run-report')).toContainText('step limit')
    await expect(run.getByTestId('run-stopped-left')).toContainText('the posts of the second half')
    await run.getByTestId('run-stopped-setting').click()
    await expect(page.getByTestId('agent-limit-maxSteps')).toBeFocused()
    await page.goBack()

    // Continue opens the run that goes on; the stopped one links to it and does not offer Continue again.
    await run.getByTestId('run-continue').click()
    await expect(page).not.toHaveURL(new RegExp(id))
    await expect(run).toHaveAttribute('data-status', 'succeeded', { timeout: 30_000 })
    await expect(run.getByTestId('run-answer')).toContainText('Counted every post.')
    await page.goto(studio(`/settings/ai/calls/${id}`))
    await expect(run.getByTestId('run-continuation')).toBeVisible()
    await expect(run.getByTestId('run-continue')).toHaveCount(0)
  } finally {
    await api.dispose()
    await context.close()
  }
})
