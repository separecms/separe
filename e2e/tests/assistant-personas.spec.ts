// TES-777: personas of the assistant. A project admin creates one in Settings › AI › Personas (with its starters);
// TES-782: a persona's detail (a built-in's guidance; an own persona's instructions) and the editor dialog (the id from
// the name, a toolset, suggested questions, How it answers as an instruction limited to it, edit and delete);
// in the chat the picker reads "Answer as: Separe", the empty chat shows the picked persona's starters, the header
// names it, and the first message sends it. A switch in the same conversation applies from the next message and the
// transcript marks it; reopened, the conversation keeps its persona, and a new conversation starts with the person's
// last choice. Desktop and 375 px. The model is a tiny OpenAI-compatible streaming mock in the test process on a
// throwaway server (no real provider).
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid, ASSISTANT_OPEN } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let llm = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const requests: any[] = []

/** The system prompt of a mock request as one string. */
const systemOf = (body: any) => body.messages.filter((m: any) => m.role === 'system').map((m: any) => typeof m.content === 'string' ? m.content : m.content.map((p: any) => p.text).join('\n')).join('\n')

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      requests.push(body)
      const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-chat-1', choices: [{ index: 0, delta, finish_reason: finish }] })
      const persona = /Answer as "([^"]+)"/.exec(systemOf(body))?.[1] ?? 'Separe'
      res.setHeader('content-type', 'text/event-stream')
      res.end([chunk({ content: `Answered as ${persona}.` }, 'stop'), { choices: [], usage: { prompt_tokens: 500, completion_tokens: 10, cost: 0.0001 } }].map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('assistant-personas-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the personas server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@personas.test', password: 'owner-password-1', projectName: 'Personas' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  await ctx.dispose()
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true) }
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-chat-1' }], secrets: { main: { apiKey: 'sk-e2e-personas-0123456789' } } } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: true, name: 'Ada' } }))
  await api.dispose()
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
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

test.describe.configure({ mode: 'serial' })

test('personas: create one in Settings › AI › Personas, pick it in the chat, switch mid-conversation, the last choice is the default', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  const id = 'brief-writer'
  const persona = 'Brief writer'
  try {
    // Settings › AI › Personas: the built-ins, then a persona of the project.
    await page.goto(`/admin/p/${PID}/production/settings/ai/personas`)
    const list = page.getByTestId('personas')
    await expect(list.getByTestId('persona-row')).toHaveCount(4) // a fresh throwaway server per browser project
    await expect(list.locator('[data-persona="separe"]').getByTestId('persona-switch')).toBeDisabled()
    if (mobile) await noOverflow(page)
    await list.getByTestId('persona-new').click()
    const editor = page.getByTestId('persona-editor')
    await editor.getByTestId('persona-name').fill(persona)
    await expect(editor.getByTestId('persona-id')).toHaveText(id)
    await editor.getByTestId('persona-description').fill('Writes to a brief')
    await editor.getByTestId('persona-starter').first().fill('Write a launch post')
    await editor.getByTestId('persona-starter-add').click()
    await editor.getByTestId('persona-starter').nth(1).fill('Suggest three headlines')
    if (mobile) await noOverflow(page)
    await editor.getByTestId('persona-save').click()
    await expect(editor).toBeHidden()
    await page.getByTestId('persona-detail').getByRole('button', { name: 'Close' }).first().click()
    await expect(list.locator(`[data-persona="${id}"]`)).toContainText('Writes to a brief')

    // The chat: Separe by default; pick the new persona before the first message.
    await page.goto(`/admin/p/${PID}/production/dashboard`)
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    const picker = panel.getByTestId('assistant-persona-picker')
    await expect(picker).toContainText('Answer as: Separe')
    await picker.click()
    await page.locator(`[data-testid="assistant-persona-option"][data-persona="${id}"]`).click()
    await expect(picker).toContainText(`Answer as: ${persona}`)
    await expect(panel.getByTestId('assistant-persona')).toHaveText(persona)
    await expect(panel.getByTestId('assistant-empty')).toContainText('Suggest three headlines') // the persona's starters
    if (mobile) await noOverflow(page)
    await panel.getByTestId('assistant-input').fill('Hello')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText(`Answered as ${persona}.`)

    // A switch mid-conversation applies from the next message; the transcript marks it.
    await picker.click()
    await page.locator('[data-testid="assistant-persona-option"][data-persona="short"]').click()
    await panel.getByTestId('assistant-input').fill('And now?')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Answered as Short.')
    await expect(panel.getByTestId('assistant-persona-switch')).toHaveText('Now answering as Short')
    if (mobile) await noOverflow(page)

    // A new conversation starts with the last choice.
    await panel.getByTestId('assistant-new').click()
    await expect(picker).toContainText('Answer as: Short')
    // Reopened, the first conversation keeps its persona and the switch marker.
    await panel.getByTestId('assistant-history').click()
    await panel.getByText('Hello').first().click()
    await expect(panel.getByTestId('assistant-persona-switch')).toHaveText('Now answering as Short')
    await expect(picker).toContainText('Answer as: Short')
  } finally {
    await context.close()
  }
})

test('persona detail and editor: a built-in\'s guidance, a new persona with a tool, questions and its own text, edit and delete', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  try {
    await page.goto(`/admin/p/${PID}/production/settings/ai/personas`)
    const list = page.getByTestId('personas')

    // A built-in's detail: read-only, with its guidance and the tools it loads. The row's switch does not open it.
    const technical = list.locator('[data-persona="technical"]')
    await technical.getByTestId('persona-switch').click()
    await expect(page.getByTestId('persona-detail')).toHaveCount(0)
    await expect(technical).toHaveAttribute('data-enabled', 'false')
    await technical.getByTestId('persona-switch').click()
    await expect(technical).toHaveAttribute('data-enabled', 'true')
    await technical.getByTestId('persona-open').click()
    let detail = page.getByTestId('persona-detail')
    await expect(detail.getByTestId('persona-guidance')).toContainText('Answer for a developer')
    await expect(detail.getByTestId('persona-detail-toolsets')).toContainText('Schema and structure')
    await expect(detail.getByTestId('persona-detail-starters')).toContainText('Write a GROQ query')
    await expect(detail.getByTestId('persona-edit')).toHaveCount(0)
    if (mobile) await noOverflow(page)
    await page.keyboard.press('Escape')
    await expect(detail).toBeHidden()

    // A new persona: the id follows the name, a tool, two suggested questions, How it answers; the preview follows.
    await list.getByTestId('persona-new').click()
    const editor = page.getByTestId('persona-editor')
    await editor.getByTestId('persona-name').fill('Launch helper')
    await expect(editor.getByTestId('persona-id')).toHaveText('launch-helper')
    await editor.getByTestId('persona-description').fill('Plans launches step by step')
    await editor.locator('[data-testid="persona-toolset"][data-toolset="releases"]').click()
    await editor.getByTestId('persona-effort-high').click()
    await editor.getByTestId('persona-starter').first().fill('Plan the spring launch')
    await editor.getByTestId('persona-starter-add').click()
    await editor.getByTestId('persona-starter').nth(1).fill('Which posts are scheduled?')
    await editor.getByTestId('persona-how').fill('Answer with a numbered plan: what, who and when.')
    await expect(editor.getByTestId('persona-preview-picker')).toContainText('Answer as: Launch helper')
    await expect(editor.getByTestId('persona-preview-starters')).toContainText('Which posts are scheduled?')
    if (mobile) await noOverflow(page)
    await editor.getByTestId('persona-save').click()
    await expect(editor).toBeHidden()

    // Its detail opens, with its own text as an instruction limited to it.
    detail = page.getByTestId('persona-detail')
    await expect(detail).toHaveAttribute('data-persona', 'launch-helper')
    await expect(detail.getByTestId('persona-instructions')).toContainText('How Launch helper answers')
    await expect(detail.getByTestId('persona-instructions')).toContainText('numbered plan')
    await expect(detail.getByTestId('persona-detail-toolsets')).toContainText('Releases and schedules')
    await expect(detail.getByTestId('persona-detail-starters')).toContainText('Plan the spring launch')
    if (mobile) await noOverflow(page)

    // Edit: the saved text is there; a change makes a new version of the same instruction.
    await detail.getByTestId('persona-edit').click()
    await expect(editor.getByTestId('persona-how')).toHaveValue('Answer with a numbered plan: what, who and when.')
    await editor.getByTestId('persona-description').fill('Plans launches and releases')
    await editor.getByTestId('persona-how').fill('Answer with a numbered plan: what, who, when and the release.')
    await editor.getByTestId('persona-save').click()
    await expect(editor).toBeHidden()
    await expect(detail).toContainText('Plans launches and releases')
    await expect(detail.getByTestId('persona-instructions')).toContainText('and the release')
    await expect(detail.getByTestId('persona-instruction')).toHaveCount(1)

    // Delete: the persona and its own text go.
    await detail.getByTestId('persona-delete').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
    await expect(detail).toBeHidden()
    await expect(list.locator('[data-persona="launch-helper"]')).toHaveCount(0)
    const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie } })
    const ins = await (await api.get(`/v1/projects/${PID}/ai/instructions`)).json()
    expect(ins.instructions.some((i: any) => i.slug === 'persona-launch-helper')).toBe(false)
    await api.dispose()
  } finally {
    await context.close()
  }
})
