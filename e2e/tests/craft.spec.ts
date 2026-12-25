// TES-1000: Craft at 1280 px, on its own throwaway server with a scripted OpenAI-compatible mock (never a real model):
//  - off: the address says so; on: a tool in the navigation, a greeting, four starters that only fill the message box;
//  - one request: the plan and the changes in the pane, Apply all in order, the answer goes on, a reload keeps it all;
//  - Esc stops an answer; leaving while it works asks first; the side panel is away; conversations rename and delete;
//  - voice: the words land at the caret and are not sent; a failed recording is sent again; Esc, a blocked microphone,
//    a recording without words, and the browser's own recognition after a notice;
//  - "Open in Craft" from the panel, and a project created outside projects goes on in Craft there.
// The microphone is Chromium's fake one. Desktop only.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type APIRequestContext, type Browser, type Page } from '@playwright/test'
import { test, expect, uid, ASSISTANT_OPEN } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } })

let mock: Server
let server: ChildProcess | null = null
let url = '', PID = '', EMPTY = '', llm = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const requests: any[] = []
/** What /audio/transcriptions answers: words, or an HTTP error. */
let speech: { text?: string; status?: number } = {}
let recordings = 0

const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-craft-1', choices: [{ index: 0, delta, finish_reason: finish }] })
const usage = { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 80, cost: 0.0006 } }
const say = (content: string) => [chunk({ content }, 'stop'), usage]
const calls = (list: [string, unknown][]) => [chunk({ tool_calls: list.map(([name, args], index) => ({ index, id: uid('call_'), type: 'function', function: { name, arguments: JSON.stringify(args) } })) }, 'tool_calls'), usage]
const plan = (...status: string[]) => ['set_craft_plan', { title: 'A travel magazine with authors', steps: [
  { id: 'model', title: 'Authors with a name and a short bio', status: status[0] },
  { id: 'content', title: 'Two first articles', status: status[1] },
  { id: 'check', title: 'Check that every article has an excerpt', status: status[2], ...(status[2] === 'todo' ? { note: 'After you apply the changes' } : {}) },
] }] as [string, unknown]

/** The mock model, by the person's last message. Returns chunks, or null when it answers by itself. */
function mockReply(body: any, res: ServerResponse): unknown[] | null {
  const at = body.messages.findLastIndex((m: any) => m.role === 'user')
  const asked = String(body.messages[at]?.content ?? ''), done = body.messages.slice(at).filter((m: any) => m.role === 'tool').length
  if (asked.startsWith('[Separe] The person')) return /travel magazine/.test(JSON.stringify(body.messages)) && !done ? calls([plan('done', 'done', 'done')]) : /for our recipes/.test(JSON.stringify(body.messages)) ? say('**Recipes** is there. Continue in it to add recipes, ingredients and first content.') : say('Everything is in place. The two articles are drafts, so nothing is public yet.')
  if (/Build a travel magazine/.test(asked)) {
    if (!done) return calls([plan('doing', 'todo', 'todo')])
    if (done === 1) return calls([
      ['propose_schema_change', { summary: 'Authors for the articles', changes: [{ op: 'add_type', type: 'author', title: 'Author', fields: [{ title: 'Name', name: 'name', kind: 'text', description: '', required: true, options: [], to: [] }, { title: 'Bio', name: 'bio', kind: 'longText', description: '', required: false, options: [], to: [] }] }] }],
      ['propose_create', { type: 'post', attributes: { title: 'Three days in Lisbon', excerpt: 'Trams, tiles and the best view at sunset.' }, summary: 'A first city guide' }],
      ['propose_create', { type: 'post', attributes: { title: 'A slow train through the Alps', excerpt: 'Why the longest way is the best one.' }, summary: 'A first travel story' }],
    ])
    return say('I set up **authors** and wrote two first articles:\n\n- *Three days in Lisbon*, a city guide\n- *A slow train through the Alps*, a travel story\n\nLook at the cards and apply them. After that I check that every article has an excerpt.')
  }
  if (/Talk slowly/.test(asked)) {
    res.setHeader('content-type', 'text/event-stream')
    let i = 0
    const timer = setInterval(() => {
      if (res.destroyed || i >= 60) { clearInterval(timer); if (!res.destroyed) res.end('data: [DONE]\n\n'); return }
      res.write(`data: ${JSON.stringify(chunk({ content: `word${i++} ` }))}\n\n`)
    }, 200)
    res.on('close', () => clearInterval(timer))
    return null
  }
  if (/project for our recipes/.test(asked)) return done === 0 ? calls([['load_tools', { names: ['create_project'] }]]) : done === 1 ? calls([['create_project', { name: 'Recipes' }]]) : say('The project waits for your click on Run.')
  if (/Good morning/.test(asked)) return [chunk({ content: 'Hello.' }, 'stop'), { ...usage, usage: { ...usage.usage, cost: 0.02 } }]
  return say('Hello.')
}

const adminApi = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
/** The server's models; `voice`: with one that turns speech into text. */
const models = (api: APIRequestContext, voice: boolean) => ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-craft-1' }], purposes: { transcription: voice ? [{ provider: 'main', model: 'whisper-1' }] : null }, secrets: { main: { apiKey: 'sk-e2e-craft-0123456789' } } } }))

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (c) => parts.push(c))
    req.on('end', () => {
      if (req.url?.endsWith('/audio/transcriptions')) {
        recordings++
        res.statusCode = speech.status ?? 200
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(speech.status ? { error: { message: 'upstream exploded' } } : { text: speech.text ?? '', language: 'english', duration: 1 }))
        return
      }
      const raw = Buffer.concat(parts).toString()
      const body = raw ? JSON.parse(raw) : {}
      requests.push(body)
      const out = mockReply(body, res)
      if (!out) return
      res.setHeader('content-type', 'text/event-stream')
      res.end(out.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('craft-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' } })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the Craft server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@craft.test', password: 'owner-password-1', projectName: 'Magazine' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  await ctx.dispose()
  const api = await adminApi()
  await models(api, true)
  EMPTY = (await (await ok(api.post('/v1/projects', { data: { name: 'Handbook' } }))).json()).project.id
  for (const id of [PID, EMPTY]) {
    await ok(api.put(`/v1/projects/${id}/schema/owner`, { data: { owner: 'live' } }))
    await ok(api.patch(`/v1/projects/${id}/ai`, { data: { enabled: true, roles: ['owner', 'admin', 'editor'] } }))
    await ok(api.put(`/v1/projects/${id}/ai/agents/assistant`, { data: { enabled: true } }))
  }
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Article', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' }] }] } }))
  await ok(api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'first', attributes: { _type: 'post', title: 'Welcome' } }] } }))
  await api.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  await new Promise<void>((r) => mock.close(() => r()))
})
test.describe.configure({ mode: 'serial' })

const SIZE = { width: Number(process.env.SEPARE_E2E_WIDTH) || 1280, height: Number(process.env.SEPARE_E2E_WIDTH) >= 1920 ? 1080 : 800 }
const open = async (browser: Browser) => {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: SIZE, permissions: ['microphone'] })
  await context.addCookies([{ name, value, url }])
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  return { context, page, errors }
}
/** Screenshots for the review, light and dark (SEPARE_E2E_SHOTS=<folder>). */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SEPARE_E2E_SHOTS
  if (!dir) return
  for (const mode of ['light', 'dark']) {
    await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), mode === 'dark')
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(dir, `${name}-${SIZE.width}-${mode}.png`) })
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'))
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const craftUrl = (pid: string) => new RegExp(`/p/${pid}/production/craft/[^/]+$`)

test('Craft: off, then a request with a plan, its changes applied in one click, and the conversation kept', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const api = await adminApi()
  try {
    // Off by default: the address says so, and nothing in the navigation.
    await page.goto(`/admin/p/${PID}/production/craft`)
    await expect(page.getByTestId('module-off')).toHaveAttribute('data-module', 'craft')
    await ok(api.patch('/v1/instance/modules', { data: { modules: { ai: true, craft: true } } }))

    // An empty project: a greeting, the message box with the keyboard in it, four starters that only fill it.
    await page.goto(`/admin/p/${EMPTY}/production/craft`)
    await expect(page.getByRole('heading', { name: 'What should we build in Handbook?' })).toBeVisible()
    const input = page.getByTestId('assistant-input')
    await expect(input).toBeFocused()
    await expect(page.getByTestId('craft-starter')).toHaveCount(4)
    for (const text of await page.getByTestId('craft-starter').allInnerTexts()) expect(text, 'a whole sentence on the card').toMatch(/\.$/)
    await noOverflow(page)
    await shot(page, 'craft-empty')
    const before = requests.length
    await page.getByRole('button', { name: /^Build a blog/ }).click()
    await expect(input).toHaveValue(/^Build a blog: posts with an author/)
    await expect(input).toBeFocused()
    expect(requests.length).toBe(before)

    // A project with content greets with its own starters. The side panel and its button are away.
    await page.goto(`/admin/p/${PID}/production/craft`)
    await expect(page.getByRole('heading', { name: 'What should we work on in Magazine?' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Extend the content model/ })).toBeVisible()
    await expect(page.locator(ASSISTANT_OPEN)).toHaveCount(0)
    await input.fill('Build a travel magazine')
    await input.press('Enter')
    await expect(page).toHaveURL(craftUrl(PID))
    const pane = page.getByTestId('craft-pane')
    await expect(pane.getByTestId('craft-plan-step')).toHaveCount(3)
    await expect(pane.locator('[data-testid="craft-plan-step"][data-status="doing"]')).toContainText('Authors with a name')
    await expect(page.getByTestId('craft-change')).toHaveCount(3)
    await expect(page.getByTestId('assistant-answer').last()).toContainText('I set up authors')
    await expect(page.getByTestId('craft-apply-all-bar')).toContainText('3 changes wait for you.')
    await noOverflow(page)
    await shot(page, 'craft-answer')

    // A change in the list goes to its card.
    await pane.getByRole('button', { name: /A slow train/ }).click()
    await expect(page.locator('[id^="change-"]:focus')).toContainText('A slow train through the Alps')

    // Apply all: the type first, then the drafts; the answer goes on by itself and closes the plan.
    await page.getByTestId('craft-apply-all').click()
    await expect(page.locator('[data-testid="craft-change"][data-state="applied"]')).toHaveCount(3)
    await expect(page.getByTestId('assistant-answer').last()).toContainText('Everything is in place.')
    await expect(pane.locator('[data-testid="craft-plan-step"][data-status="done"]')).toHaveCount(3)
    await expect(page.getByTestId('craft-apply-all-bar')).toHaveCount(0)
    const types = (await (await ok(api.get(`/v1/projects/${PID}/schema`))).json())
    expect(JSON.stringify(types)).toContain('"author"')
    const drafts = await (await ok(api.get(`/p/${PID}/v1/data/query/production?perspective=drafts&query=${encodeURIComponent('count(*[_type == "post"])')}`))).json()
    expect(drafts.result).toBe(3)
    expect(requests.filter((r) => String(r.messages.at(-1)?.content).startsWith('[Separe] The person')).length, 'one message after all of them').toBe(1)
    await shot(page, 'craft-done')

    // Everything is there after a reload; the pane closes and stays closed.
    await page.reload()
    await expect(pane.locator('[data-testid="craft-plan-step"][data-status="done"]')).toHaveCount(3)
    await expect(page.getByTestId('craft-change')).toHaveCount(3)
    await page.getByTestId('craft-pane-close').click()
    await expect(pane).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('craft-pane-open')).toContainText('Plan 3/3')
    await expect(pane).toHaveCount(0)
    await page.getByTestId('craft-pane-open').click()
    await expect(pane).toBeVisible()
    expect(errors).toEqual([])
  } finally { await api.dispose(); await context.close() }
})

test('Craft: stop with Esc, the question before leaving, shortcuts, and the list of conversations', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  try {
    await page.goto(`/admin/p/${PID}/production/craft`)
    const input = page.getByTestId('assistant-input')
    await input.fill('Talk slowly')
    await input.press('Enter')
    await expect(page.getByTestId('assistant-answer').last()).toContainText('word2')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('assistant-stopped')).toBeVisible()
    await expect(input).toBeVisible()

    // Leaving while it works asks first; staying keeps the answer going.
    await input.fill('Talk slowly again')
    await input.press('Enter')
    await expect(page.getByTestId('assistant-stop')).toBeVisible()
    await page.getByTestId('craft-new').click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toContainText('Leave while Craft is working?')
    await ask.getByRole('button').first().click()
    await expect(page.getByTestId('assistant-stop')).toBeVisible()
    await page.getByTestId('assistant-stop').click()
    await expect(page.getByTestId('assistant-stop')).toHaveCount(0)

    // The shortcut of the assistant goes to Craft's message box, never to the panel.
    await page.getByTestId('craft-title').click()
    await expect(input).not.toBeFocused()
    await page.keyboard.press('ControlOrMeta+j')
    await expect(input).toBeFocused()
    await expect(page.getByTestId('assistant-panel')).toHaveCount(0)

    // The list: rename, delete the open one, a new conversation, an address that is not there.
    if (!(await page.getByTestId('craft-list').isVisible())) await page.getByTestId('craft-list-toggle').click()
    const list = page.getByTestId('assistant-conversations')
    await expect(list.getByRole('heading', { name: 'Today' })).toBeVisible()
    const row = list.getByRole('listitem').filter({ hasText: 'Talk slowly' })
    await row.hover()
    await row.getByTestId('assistant-conversation-menu').click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    await list.getByLabel('Conversation title').fill('Slow talk')
    await page.keyboard.press('Enter')
    const renamed = list.getByRole('listitem').filter({ hasText: 'Slow talk' })
    await expect(renamed).toBeVisible()
    await expect(page.getByTestId('craft-title')).toHaveText('Slow talk')
    const gone = page.url()
    await renamed.hover()
    await renamed.getByTestId('assistant-conversation-menu').click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
    await expect(renamed).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/p/${PID}/production/craft$`))
    await page.goto(gone)
    await expect(page.getByTestId('craft-missing')).toBeVisible()
    await page.getByTestId('craft-missing').getByRole('button', { name: 'New conversation' }).click()
    await expect(page.getByTestId('craft-start')).toBeVisible()
    expect(errors).toEqual([])
  } finally { await context.close() }
})

test('voice: the words land at the caret, nothing is sent; every failure says what to do', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const api = await adminApi()
  try {
    await page.goto(`/admin/p/${PID}/production/craft`)
    const input = page.getByTestId('assistant-input'), mic = page.getByTestId('voice-button'), bar = page.getByTestId('voice-bar')
    await expect(mic).toHaveAttribute('data-way', 'server')
    await input.fill('Write about in spring')
    await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(12, 12))
    const before = requests.length
    speech = { text: 'the lakes' }
    await mic.click()
    await expect(bar).toHaveAttribute('data-phase', 'recording')
    await expect(page.getByTestId('voice-time')).toHaveText('0:01')
    await expect(page.getByTestId('voice-level')).toBeVisible()
    await expect(page.getByTestId('voice-done')).toBeFocused()
    await shot(page, 'craft-recording')
    await page.getByTestId('voice-done').click()
    await expect(input).toHaveValue('Write about the lakes in spring')
    await expect(input).toBeFocused()
    expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe('Write about the lakes'.length)
    expect(requests.length).toBe(before)

    // A failed request keeps the recording: it is sent again without speaking again.
    speech = { status: 400 }
    await mic.click()
    await expect(page.getByTestId('voice-time')).toHaveText('0:01')
    await page.getByTestId('voice-done').click()
    const problem = page.getByTestId('voice-problem')
    await expect(problem).toBeVisible()
    await expect(problem).not.toContainText('exploded')
    await shot(page, 'craft-voice-failed')
    const sent = recordings
    speech = { text: 'and the hills' }
    await problem.getByRole('button', { name: 'Send it again' }).click()
    await expect(input).toHaveValue('Write about the lakes and the hills in spring')
    expect(recordings).toBe(sent + 1)

    // No words; Esc cancels without a request and leaves the message alone.
    speech = { text: ' ' }
    await mic.click()
    await expect(page.getByTestId('voice-time')).toHaveText('0:01')
    await page.getByTestId('voice-done').click()
    await expect(problem).toContainText('No words in the recording')
    await page.getByTestId('voice-dismiss').click()
    const heard = recordings
    await mic.click()
    await expect(bar).toHaveAttribute('data-phase', 'recording')
    await page.keyboard.press('Escape')
    await expect(bar).toHaveCount(0)
    await expect(input).toHaveValue('Write about the lakes and the hills in spring')
    expect(recordings).toBe(heard)

    // The microphone is let go: every track the page opened has ended. Then a blocked one.
    await page.evaluate(() => {
      const w = window as any, real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      w.tracks = []
      navigator.mediaDevices.getUserMedia = async (c) => { if (w.blocked) throw new DOMException('no', w.blocked); const s = await real(c); w.tracks.push(...s.getTracks()); return s }
    })
    await mic.click()
    await expect(bar).toHaveAttribute('data-phase', 'recording')
    await page.getByTestId('craft-new').click() // the same address: goes on
    await page.getByRole('link', { name: 'Media', exact: true }).first().click()
    await expect(page).toHaveURL(/\/media/)
    await expect.poll(() => page.evaluate(() => (window as any).tracks.map((t: MediaStreamTrack) => t.readyState)), { timeout: 3_000 }).toEqual(['ended'])
    await page.goBack()
    for (const [name, text] of [['NotAllowedError', 'The microphone is blocked'], ['NotFoundError', 'No microphone found']]) {
      await page.evaluate((n) => { (window as any).blocked = n }, name)
      await mic.click()
      await expect(problem).toContainText(text)
      await page.getByTestId('voice-dismiss').click()
    }

    // The panel has the same microphone; Esc there cancels the recording and leaves the panel open.
    await page.goto(`/admin/p/${PID}/production/media`)
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    speech = { text: 'Which images have no description?' }
    await panel.getByTestId('voice-button').click()
    await expect(panel.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'recording')
    await page.keyboard.press('Escape')
    await expect(panel.getByTestId('voice-bar')).toHaveCount(0)
    await expect(panel).toBeVisible()
    await panel.getByTestId('voice-button').click()
    await expect(panel.getByTestId('voice-time')).toHaveText('0:01')
    await shot(page, 'panel-recording')
    await panel.getByTestId('voice-done').click()
    await expect(panel.getByTestId('assistant-input')).toHaveValue('Which images have no description?')

    // Without a transcription model: the browser's own recognition, after a notice that is shown once.
    await models(api, false)
    await page.addInitScript(() => {
      class Fake { onresult: any; onend: any; start() { setTimeout(() => this.onresult?.({ results: [Object.assign([{ transcript: 'from the browser' }], { isFinal: true })] }), 100) } stop() { this.onend?.() } abort() {} }
      Object.assign(window, { webkitSpeechRecognition: Fake, SpeechRecognition: Fake })
    })
    await page.goto(`/admin/p/${PID}/production/craft`)
    await expect(mic).toHaveAttribute('data-way', 'browser')
    await mic.click()
    await expect(page.getByTestId('voice-notice')).toContainText('may process what you say')
    await shot(page, 'craft-voice-notice')
    await page.getByTestId('voice-notice-accept').click()
    await expect(bar).toContainText('from the browser')
    await page.getByTestId('voice-done').click()
    await expect(input).toHaveValue('from the browser')
    await mic.click()
    await expect(bar).toContainText('from the browser')
    await page.keyboard.press('Escape')

    // Neither: the button says why, with the way to set it up for who can.
    await page.addInitScript(() => { Object.assign(window, { webkitSpeechRecognition: undefined, SpeechRecognition: undefined }) })
    await page.reload()
    await expect(mic).toHaveAttribute('data-way', 'none')
    await mic.click()
    await expect(page.getByTestId('voice-why')).toContainText('no model that turns speech into text')
    await expect(page.getByTestId('voice-why').getByRole('link')).toHaveAttribute('href', /\/instance\/ai$/)
    expect(errors).toEqual([])
  } finally { await models(api, true); await api.dispose(); await context.close() }
})

test('Craft: a conversation moves in from the panel, a spent budget leaves it to read, and a new project goes on in Craft', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const api = await adminApi()
  try {
    await page.goto(`/admin/p/${PID}/production/media`)
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await panel.getByTestId('assistant-input').fill('Good morning')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Hello.')
    await panel.getByTestId('assistant-input').fill('and one more thing')
    await panel.getByRole('button', { name: 'More' }).click()
    await page.getByTestId('assistant-open-in-craft').click()
    await expect(page).toHaveURL(craftUrl(PID))
    await expect(panel).toHaveCount(0)
    await expect(page.getByTestId('assistant-answer').last()).toContainText('Hello.')
    await expect(page.getByTestId('assistant-input')).toHaveValue('and one more thing')

    // The budget is spent: a note in the message box's place, the conversation stays.
    const budget = (limitUsd: number) => ok(api.patch(`/v1/projects/${PID}/ai`, { data: { budget: { limitUsd, period: 'month' } } }))
    await budget(0.01)
    try {
      await page.goto(`/admin/p/${PID}/production/craft`)
      await expect(page.getByTestId('assistant-paused')).toBeVisible()
      await expect(page.getByTestId('assistant-input')).toHaveCount(0)
      if (!(await page.getByTestId('craft-list').isVisible())) await page.getByTestId('craft-list-toggle').click()
      await page.getByTestId('assistant-conversations').getByRole('button', { name: 'Build a travel magazine', exact: true }).click()
      await expect(page.getByTestId('craft-plan-step')).toHaveCount(3)
      await expect(page.getByTestId('assistant-paused')).toContainText('Craft is paused')
      await shot(page, 'craft-paused')
    } finally { await budget(0) }

    // Outside projects: a project is created with one click, and the request goes on in it as a draft.
    await page.goto('/admin/projects')
    await page.getByTestId('craft-open-topbar').click()
    await expect(page).toHaveURL(/\/admin\/craft$/)
    await expect(page.getByRole('heading', { name: 'What do you want to set up?' })).toBeVisible()
    await noOverflow(page)
    await shot(page, 'craft-outside')
    await page.getByTestId('assistant-input').fill('Make a project for our recipes')
    await page.getByTestId('assistant-input').press('Enter')
    await page.getByTestId('assistant-call').getByRole('button', { name: 'Run' }).click()
    const go = page.getByTestId('craft-continue')
    await expect(go).toHaveText('Continue in Recipes')
    await shot(page, 'craft-continue')
    const before = requests.length
    await go.click()
    await expect(page).toHaveURL(/\/p\/[^/]+\/production\/craft$/)
    await expect(page).not.toHaveURL(new RegExp(PID))
    expect(requests.length).toBe(before)
    expect(errors).toEqual([])
  } finally { await api.dispose(); await context.close() }
})

test('Craft: loading, a server error, the keyboard, a long title, reduced motion, and a conversation of someone else', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const api = await adminApi()
  const email = `${uid('writer-')}@craft.test`
  await ok(api.post('/v1/instance/users', { data: { email, name: 'Writer', password: 'writer-password-1' } }))
  await ok(api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'editor' } }))
  const writer = await request.newContext({ baseURL: url })
  try {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // Loading, then a failed status with a way to try again.
    const status = '**/ai/assistant/status?*surface=craft*'
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    await page.route(status, async (route) => { await held; await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"internal","message":"Something broke"}}' }) })
    await page.goto(`/admin/p/${PID}/production/craft`)
    await expect(page.getByLabel('Loading Craft')).toBeVisible()
    await shot(page, 'craft-loading')
    release()
    await expect(page.getByText('Craft could not be loaded')).toBeVisible()
    await shot(page, 'craft-error')
    await page.unroute(status)
    await page.getByRole('button', { name: /Try again|Retry/ }).click()
    const input = page.getByTestId('assistant-input')
    await expect(input).toBeFocused()
    await noOverflow(page)

    // Everything in the message box is reached with Tab, then the starters.
    const reached: string[] = []
    for (let i = 0; i < 8; i++) { await page.keyboard.press('Tab'); reached.push(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? '')) }
    expect(reached).toContain('voice-button')
    expect(reached.indexOf('craft-starter')).toBeGreaterThan(reached.indexOf('voice-button'))

    // One calm level with reduced motion.
    await page.getByTestId('voice-button').click()
    await expect(page.getByTestId('voice-time')).toHaveText('0:01')
    await expect(page.getByTestId('voice-level')).not.toHaveAttribute('data-level')
    await page.getByTestId('voice-cancel').click()
    await expect(input).toBeFocused()

    // A long title is cut in the list and in the header; a search without a match says so.
    const long = 'Hello, we need a complete overview of every landing page of the spring campaign with its owner'
    await input.fill(long)
    await input.press('Enter')
    await expect(page.getByTestId('assistant-answer').last()).toContainText('Hello.')
    await expect(page.getByTestId('craft-title')).toContainText('Hello, we need')
    await noOverflow(page)
    await page.getByLabel('Search your conversations').fill('zeppelinquark')
    await expect(page.getByTestId('assistant-conversations')).toHaveCount(0)
    await shot(page, 'craft-no-match')

    // Someone else's conversation: an admin who may read it cannot write in it.
    const login = await ok(writer.post('/v1/auth/login', { data: { email, password: 'writer-password-1' } }))
    const r = await writer.post(`/p/${PID}/v1/ai/assistant/production`, { data: { message: 'Hello from the writer', surface: 'craft' }, headers: { 'x-csrf-token': (await login.json()).csrfToken } })
    const id = /"id":"([^"]+)"/.exec((await r.text()).split('event: conversation')[1])![1]
    await page.goto(`/admin/p/${PID}/production/craft/${id}`)
    await expect(page.getByTestId('craft-read-only')).toBeVisible()
    await expect(input).toHaveCount(0)
    await expect(page.getByTestId('assistant-answer').last()).toContainText('Hello.')
    await expect(page.getByTestId('assistant-remember-start')).toHaveCount(0)
    await shot(page, 'craft-read-only')
    expect(errors).toEqual([])
  } finally { await writer.dispose(); await api.dispose(); await context.close() }
})
