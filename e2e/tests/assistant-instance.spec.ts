// TES-781: one assistant everywhere. Outside projects (the project list, organization screens, Account, Server admin)
// the assistant works in the instance scope: on the server's model, with the tools of the person's role there. Before
// the server has a model, its admin sees the assistant with a way to set one up (Server admin › AI). With a model: on
// Server admin › Modules & plugins the panel says it is the server's assistant and where the person is; a change of a
// server setting (update_settings, scope instance) waits as a card, Run makes it once and the conversation goes on;
// the conversation is in the list. Inside a project the same button opens the project's assistant, and an instance
// admin is told to open the assistant in Server admin for server settings. Desktop and 375 px. The model is a tiny
// OpenAI-compatible streaming mock in the test process on a throwaway server (no real provider).
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid, ASSISTANT_OPEN } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let llm = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const requests: any[] = []

/** The mock model: "Turn discussions off" proposes update_settings on the server's modules; the rest is plain text. */
function mockReply(body: any): unknown[] {
  const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-chat-1', choices: [{ index: 0, delta, finish_reason: finish }] })
  const usage = { choices: [], usage: { prompt_tokens: 900, completion_tokens: 30, cost: 0.0003 } }
  const lastUser = body.messages.map((m: any) => m.role).lastIndexOf('user')
  const text = String(body.messages[lastUser]?.content ?? '')
  if (text.startsWith('[Separe] The person')) return [chunk({ content: 'Done: discussions are off on this server.' }, 'stop'), usage]
  if (/Turn discussions off/.test(text) && !body.messages.slice(lastUser).some((m: any) => m.role === 'tool')) {
    return [chunk({ tool_calls: [{ index: 0, id: 'call_modules', type: 'function', function: { name: 'update_settings', arguments: JSON.stringify({ scope: 'instance', section: 'modules', value: { 'workspace.discussions': false } }) } }] }, 'tool_calls'), usage]
  }
  if (/Turn discussions off/.test(text)) return [chunk({ content: 'Turning discussions off waits for your click on Run.' }, 'stop'), usage]
  return [chunk({ content: 'Happy to help with this server.' }, 'stop'), usage]
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      requests.push(body)
      res.setHeader('content-type', 'text/event-stream')
      res.end(mockReply(body).map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('assistant-instance-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the assistant server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@instance-assistant.test', password: 'owner-password-1', projectName: 'Instance assistant' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  await ctx.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  await new Promise<void>((r) => mock.close(() => r()))
})

async function signedIn(browser: Browser, viewport: { width: number; height: number }, isMobile: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport, isMobile, hasTouch: isMobile })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}
const adminApi = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const discussionsStored = async (api: APIRequestContext) => (await (await api.get('/v1/instance/modules')).json()).stored?.['workspace.discussions']

test.describe.configure({ mode: 'serial' })

test('instance assistant: set up from the panel, a server setting as a card, the project assistant points to Server admin', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  const api = await adminApi()
  try {
    // No model yet (a fresh throwaway server per browser project).
    await page.goto('/admin/projects')
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel.getByTestId('assistant-scope')).toHaveText('Server')
    const setupState = panel.getByTestId('assistant-setup')
    await expect(setupState).toBeVisible()
    await expect(setupState.getByRole('link', { name: 'Open Server admin › AI' })).toHaveAttribute('href', /\/instance\/ai\/providers$/)
    if (mobile) await noOverflow(page)
    await panel.getByTestId('assistant-close').click()

    // The server's model (the mock): the assistant is available everywhere outside projects.
    await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-chat-1' }], secrets: { main: { apiKey: 'sk-e2e-instance-0123456789' } } } }))
    await page.goto('/admin/instance/modules')
    await page.locator(ASSISTANT_OPEN).click()
    await expect(panel.getByTestId('assistant-scope')).toHaveText('Server')
    // TES-770: the suggestions follow the screen (Modules & plugins) for an instance admin.
    await expect(panel.getByTestId('assistant-empty')).toContainText('Which modules are on?')
    await expect(panel.getByTestId('assistant-context-chip')).toContainText('Server admin › Modules & plugins')
    if (mobile) await noOverflow(page)

    await panel.getByTestId('assistant-input').fill('Turn discussions off')
    await panel.getByTestId('assistant-input').press('Enter')
    const card = panel.getByTestId('assistant-call').first()
    await expect(card).toHaveAttribute('data-tool', 'update_settings')
    await expect(card).toHaveAttribute('data-status', 'pending')
    // The request: the instance assistant's prompt and tools, the location of Server admin, no project tools.
    const sent = requests.at(-1)
    const tools = (sent.tools ?? []).map((t: any) => t.function?.name)
    expect(tools).toContain('update_settings')
    expect(tools).not.toContain('get_documents')
    expect(sent.messages.filter((m: any) => m.role === 'user').map((m: any) => m.content).join('\n')).toContain('Server admin › Modules & plugins')
    expect(await discussionsStored(api)).not.toBe(false) // nothing ran yet
    await card.getByTestId('call-run').click()
    await expect(card).toHaveAttribute('data-status', 'ran')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Done: discussions are off on this server.')
    expect(await discussionsStored(api)).toBe(false)
    if (mobile) await noOverflow(page)

    // The conversation is in the list.
    await panel.getByTestId('assistant-history').click()
    await expect(panel.getByText('Turn discussions off').first()).toBeVisible()
    await panel.getByTestId('assistant-close').click()

    // Inside a project: the project's assistant, with the way to the server's.
    await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
    await page.goto(`/admin/p/${PID}/production/dashboard`)
    await page.locator(ASSISTANT_OPEN).click()
    await expect(panel.getByTestId('assistant-scope')).toHaveText('Project')
    await expect(panel.getByTestId('assistant-server-note')).toContainText('Server admin')
    if (mobile) await noOverflow(page)
  } finally {
    await api.patch('/v1/instance/modules', { data: { modules: { 'workspace.discussions': true } } })
    await api.dispose()
    await context.close()
  }
})
