// TES-551 (M6): multi-agent work in the Studio, desktop and 375 px. Like ai-agents.spec.ts the spec starts its own
// throwaway server with the AI, agents and automations modules on and a tiny OpenAI-compatible mock model in the test
// process (no real provider).
// Flow: Settings › AI › Agents › From a recipe installs the Editor in chief recipe (four agents, off); with the editor in
// chief and the researcher on, a run of the editor in chief delegates to the researcher (the mock calls
// delegate_to_agent), and its run page lists the delegated run, which links back to the run that delegated. Organization
// settings › AI instructions › Agent templates creates a template with locked instructions; From a template copies it
// into the project, and the copy's page names the template, keeps its instructions read-only and offers Update, which
// lists what it takes from the changed template and keeps the project's own budget. TES-844: the same gallery adds a
// ready agent (link checker) after a dry run of it.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let PID = ''
let OID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }

/** The mock model: the editor in chief delegates to the researcher once, then reports; the researcher reports. */
function reply(body: any): { content: string; toolCalls?: { id: string; name: string; arguments: string }[] } {
  const messages = body.messages as { role: string; content: unknown }[]
  const tools = messages.filter((m) => m.role === 'tool').length
  const text = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
  if (/You run a small editorial team/.test(text)) {
    if (tools === 0) return { content: 'I hand the research to the researcher.', toolCalls: [{ id: 'call_delegate', name: 'delegate_to_agent', arguments: JSON.stringify({ agent: 'researcher', task: 'Find what the content says about reusable blocks.' }) }] }
    return { content: 'The researcher reported back: blocks are reused across pages.' }
  }
  return { content: 'Facts: blocks are reused across pages (no documents yet).' }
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
  const name = uid('multi-agent-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the multi-agent server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@multi.test', password: 'owner-password-1', projectName: 'Team' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiOf()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/modules', { data: { modules: { ai: true, agents: true, automations: true } } }))
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-agent-1' }], secrets: { main: { apiKey: 'sk-e2e-multi-0123456789' } } } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  OID = (await (await ok(api.get(`/v1/projects/${PID}`))).json()).project.organizationId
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
const studio = (path: string) => `/admin/p/${PID}/production${path}`

test('a recipe installs a team; the editor in chief delegates and its run page shows the delegated run', async ({ browser }, info) => {
  test.setTimeout(120_000)
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiOf()
  try {
    await page.goto(studio('/settings/ai/agents'))
    await page.getByTestId('agents-new-more').click() // TES-825: in New agent's menu
    await page.getByTestId('agents-from-recipe').click()
    const dialog = page.getByTestId('recipes-dialog')
    const recipe = dialog.locator('[data-testid="recipe"][data-recipe="editor-in-chief"]')
    await expect(recipe).toContainText('Editor in chief')
    const install = recipe.getByTestId('recipe-install')
    if (await install.isEnabled()) await install.click() // the other viewport may have installed it already
    await expect(install).toHaveText('Installed')
    await noOverflow(page)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-testid="custom-agent-card"][data-agent="editor-in-chief"]')).toHaveAttribute('data-enabled', 'false')

    for (const slug of ['editor-in-chief', 'researcher']) expect((await api.put(`/v1/projects/${PID}/ai/agents/${slug}`, { data: { enabled: true } })).ok()).toBe(true)
    const started = await api.post(`/v1/projects/${PID}/ai/runs`, { data: { agent: 'editor-in-chief', task: `Plan a post about reusable blocks ${uid()}` } })
    expect(started.status(), await started.text()).toBe(202)
    const runId = (await started.json()).run.id as string
    await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/ai/runs/${runId}`)).json()).run?.status, { timeout: 60_000 }).toBe('succeeded')

    await page.goto(studio(`/settings/ai/calls/${runId}`))
    const children = page.getByTestId('run-timeline') // TES-772: the delegated runs sit in the timeline, under the step that started each
    await expect(children.getByTestId('run-child')).toHaveCount(1)
    await expect(children.getByTestId('run-child')).toHaveAttribute('data-status', 'succeeded')
    await expect(children).toContainText('Researcher')
    await noOverflow(page)
    await children.getByTestId('run-child').getByRole('link').first().click()
    await expect(page.getByTestId('run-parent')).toBeVisible()
    await noOverflow(page)
    await page.getByTestId('run-parent').click()
    await page.getByTestId('run-tree-link').click()
    await expect(page).toHaveURL(new RegExp(`tree=${runId}`))
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('an organization template with locked instructions, copied into the project', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const slug = `brand-${mobile ? 'm' : 'd'}-${uid()}`.slice(0, 40)
  try {
    await page.goto(`/admin/organizations/${OID}/settings/ai/agents`) // TES-823: templates are on the organization's AI › Agents tab
    const card = page.locator('#org-agent-templates')
    await card.getByTestId('agent-template-new').click()
    const dialog = page.getByTestId('agent-template-dialog')
    await dialog.getByTestId('tpl-name').fill('Brand writer')
    await dialog.getByTestId('tpl-slug').fill(slug)
    await dialog.getByTestId('tpl-instructions').fill('Write in the house style: short sentences.')
    await dialog.getByTestId('tpl-locked').click()
    // TES-551: the dialog edits every field: the budget and the limits too.
    await dialog.getByTestId('tpl-budget').fill('3')
    await dialog.getByTestId('tpl-limits').getByRole('button').first().click()
    await dialog.getByTestId('tpl-limit-maxSteps').fill('7')
    await noOverflow(page)
    await dialog.getByTestId('tpl-save').click()
    await expect(dialog).toBeHidden()
    const row = card.locator(`[data-testid="agent-template"][data-slug="${slug}"]`)
    await expect(row).toContainText('Locked instructions')
    await noOverflow(page)

    await page.goto(studio('/settings/ai/agents'))
    await page.getByTestId('agents-new-more').click() // TES-825: in New agent's menu
    await page.getByTestId('agents-from-template').click()
    // TES-844: the gallery lists the organization's templates above the ready agents.
    const copy = page.getByTestId('agent-gallery')
    await expect(copy.getByTestId('agent-gallery-template').first()).toBeVisible()
    await noOverflow(page)
    await copy.locator(`[data-testid="agent-gallery-org"][data-template="${slug}"]`).getByTestId('template-use').click()
    await expect(copy.getByTestId('agent-gallery-slug')).toHaveValue(slug)
    await noOverflow(page)
    await copy.getByTestId('agent-gallery-create').click()
    const editor = page.getByTestId('agent-editor')
    await expect(editor).toHaveAttribute('data-agent', slug)
    await expect(editor.getByTestId('agent-template')).toHaveAttribute('data-locked', 'true')
    await expect(editor.getByTestId('agent-instructions')).toBeDisabled()
    await expect(editor.getByTestId('agent-update-from-template')).toBeVisible()
    await editor.getByTestId('agent-advanced-toggle').click()
    await expect(editor.getByTestId('agent-budget')).toHaveValue('3')
    await noOverflow(page)

    // TES-551: the organization changes the template; the project lowered the budget (its override, kept).
    await editor.getByTestId('agent-budget').fill('1')
    await editor.getByTestId('agent-save').click()
    await expect(editor.getByTestId('agent-savebar')).toBeHidden()
    const api = await apiOf()
    try {
      const up = await api.put(`/v1/organizations/${OID}/ai/agent-templates/${slug}`, { data: { budget: { limitUsd: 4, period: 'week' }, limits: { maxSteps: 9 }, instructions: 'Short sentences, version two.' } })
      expect(up.ok(), await up.text()).toBe(true)
    } finally { await api.dispose() }
    await page.reload()
    await editor.getByTestId('agent-update-from-template').click()
    const upd = page.getByTestId('template-update-dialog')
    await expect(upd.locator('[data-testid="template-update-change"][data-field="budget"]')).toHaveAttribute('data-action', 'keep')
    await expect(upd.locator('[data-testid="template-update-change"][data-field="limits"]')).toHaveAttribute('data-action', 'take')
    await expect(upd.locator('[data-testid="template-update-change"][data-field="instructions"]')).toHaveAttribute('data-action', 'take')
    await noOverflow(page)
    await upd.getByTestId('template-update-apply').click()
    await expect(upd).toBeHidden()
    await expect(editor.getByTestId('agent-instructions')).toHaveValue('Short sentences, version two.')
    if (!(await editor.getByTestId('agent-budget').isVisible())) await editor.getByTestId('agent-advanced-toggle').click()
    await expect(editor.getByTestId('agent-budget')).toHaveValue('1')
  } finally {
    await context.close()
  }
})

// TES-844: the ready agents of the gallery: cards to compare, a dry run of the agent with this project's defaults, and
// the agent added off. The project has no document types, so the templates that need one ask for it first.
test('a ready agent from the template gallery', async ({ browser }, info) => {
  const { context, page } = await signedIn(browser, info.project.name === 'mobile')
  try {
    await page.goto(studio('/settings/ai/agents'))
    await page.getByTestId('agents-new-more').click()
    await page.getByTestId('agents-from-template').click()
    const gallery = page.getByTestId('agent-gallery')
    const seo = gallery.locator('[data-testid="agent-gallery-template"][data-template="seo-reviewer"]')
    await expect(seo).toContainText('Pick its settings first')
    await expect(gallery.locator('[data-testid="agent-gallery-template"][data-template="link-checker"]')).toContainText('Only reads')
    await noOverflow(page)
    await gallery.locator('[data-testid="agent-gallery-template"][data-template="link-checker"]').getByTestId('template-use').click()
    await expect(gallery.getByTestId('agent-gallery-instructions')).toContainText('check_data_integrity')
    await gallery.getByTestId('agent-gallery-name').fill('Broken links')
    await noOverflow(page)
    await gallery.getByTestId('agent-gallery-create').click()
    const editor = page.getByTestId('agent-editor')
    await expect(editor).toHaveAttribute('data-agent', 'link-checker')
    await expect(editor.getByTestId('agent-name')).toHaveValue('Broken links')
  } finally {
    await context.close()
  }
})
