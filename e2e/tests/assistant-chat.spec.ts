// TES-770: the assistant chat at 1280 px, on its own throwaway server with a scripted OpenAI-compatible mock (never a
// real model). One flow:
//  - a failed answer says what to do next (Send again), and Send again answers;
//  - Stop keeps what came so far, marked Stopped;
//  - a question answered from the Separe docs links its source, which opens in Help; a question no source answers says
//    so ("not found");
//  - context chips: removing the document chip sends the message without it;
//  - TES-934: one live line while it works; with the AI budget spent the chat stays to read, with who can change it;
//  - a proposal with two fields: the word diff in place, one field unticked, "Apply 1 of 2" writes only the other.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type APIRequestContext } from '@playwright/test'
import { test, expect, uid, ASSISTANT_OPEN } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const DOC = 'chat-post'
const requests: any[] = []
/** While true, the model answers HTTP 500 (the server may retry a call; the test turns it off before Send again). */
let failing = false

const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-chat-1', choices: [{ index: 0, delta, finish_reason: finish }] })
const usage = { choices: [], usage: { prompt_tokens: 900, completion_tokens: 30, cost: 0.0003 } }

/** The mock model, by the person's last message. Returns chunks, or a function that streams them itself. */
function mockReply(body: any, res: ServerResponse): unknown[] | null {
  const lastUser = body.messages.map((m: any) => m.role).lastIndexOf('user')
  const asked = String(body.messages[lastUser]?.content ?? '')
  const after = body.messages.slice(lastUser)
  const tools = after.filter((m: any) => m.role === 'tool')
  const call = (name: string, args: unknown, id: string) => [chunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls'), usage]
  if (asked.endsWith('Fail once')) {
    if (failing) { res.statusCode = 500; res.setHeader('content-type', 'application/json'); res.end('{"error":{"message":"upstream exploded"}}'); return null }
    return [chunk({ content: 'Second time lucky.' }, 'stop'), usage]
  }
  if (asked.endsWith('Talk slowly')) {
    res.setHeader('content-type', 'text/event-stream')
    let i = 0
    const timer = setInterval(() => {
      if (res.destroyed || i >= 40) { clearInterval(timer); if (!res.destroyed) res.end('data: [DONE]\n\n'); return }
      res.write(`data: ${JSON.stringify(chunk({ content: `word${i++} ` }))}\n\n`)
    }, 250)
    res.on('close', () => clearInterval(timer))
    return null
  }
  if (asked.endsWith('Think first')) {
    setTimeout(() => { if (!res.destroyed) { res.setHeader('content-type', 'text/event-stream'); res.end([chunk({ content: 'Thought about it.' }, 'stop'), { choices: [], usage: { ...usage.usage, cost: 0.02 } }].map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n') } }, 3000)
    return null
  }
  if (asked.endsWith('How do webhooks retry?')) {
    if (!tools.length) return call('search_knowledge', { q: 'webhooks retry' }, 'call_kb')
    const found = JSON.parse(tools[0].content.replace(/^[\s\S]*?(\{)/, '$1').replace(/\}[^}]*$/, '}'))
    const d = found.docs?.[0]
    return [chunk({ content: d ? `Failed deliveries are retried; see [${d.title}](docs:${d.path}).` : 'I did not find it.' }, 'stop'), usage]
  }
  if (asked.endsWith('What is our parking policy?')) {
    if (!tools.length) return call('search_knowledge', { q: 'zeppelinquark parking', docs: false }, 'call_none')
    return [chunk({ content: 'I did not find a parking policy in the knowledge base.' }, 'stop'), usage]
  }
  if (asked.endsWith('Improve the title and the excerpt')) {
    if (!tools.length) return call('propose_edit', { documentId: DOC, set: { title: 'Welcome to the chat', excerpt: 'A friendly hello' }, summary: 'Two clearer fields' }, 'call_edit')
    return [chunk({ content: 'I proposed two changes.' }, 'stop'), usage]
  }
  return [chunk({ content: 'Hello.' }, 'stop'), usage]
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      requests.push(body)
      const out = mockReply(body, res)
      if (!out) return
      res.setHeader('content-type', 'text/event-stream')
      res.end(out.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('assistant-chat-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the assistant server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@chat.test', password: 'owner-password-1', projectName: 'Chat' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-chat-1' }], secrets: { main: { apiKey: 'sk-e2e-chat-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' }] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true, roles: ['owner', 'admin', 'editor'] } }))
  await ok(api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: true, name: 'Ada' } }))
  await ok(api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: DOC, attributes: { _type: 'post', title: 'Welcome to the blog', excerpt: 'Hello there' } },
    { actionType: 'sanity.action.document.publish', publishedId: DOC },
  ] } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  await new Promise<void>((r) => mock.close(() => r()))
})

const draft = async (api: APIRequestContext) => {
  const r = await api.get(`/p/${PID}/v1/data/doc/production/drafts.${DOC}`)
  return r.ok() ? ((await r.json()).documents?.[0] ?? null) : null
}
const shot = async (page: import('@playwright/test').Page, name: string) => { if (process.env.SEPARE_E2E_SHOTS) await page.screenshot({ path: join(process.env.SEPARE_E2E_SHOTS, `${name}.png`) }) }

test('assistant chat: a next step on errors, Stop, answers with sources or "not found", context chips, apply some fields', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'desktop first (TES-770)')
  const [cname, cvalue] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 860 } })
  await context.addCookies([{ name: cname, value: cvalue, url }])
  const page = await context.newPage()
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  try {
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel.getByTestId('assistant-empty')).toBeVisible()
    const input = panel.getByTestId('assistant-input')
    const send = async (text: string) => { await input.fill(text); await input.press('Enter') }

    // A failed answer: the reason, Send again; Send again answers.
    failing = true
    await send('Fail once')
    const error = panel.getByTestId('assistant-error')
    await expect(error).toBeVisible()
    await expect(error).toContainText('Try again in a few minutes')
    await expect(error).not.toContainText('exploded')
    await shot(page, 'chat-error-1280')
    failing = false
    await error.getByTestId('assistant-retry').click()
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Second time lucky.')

    // Stop: what came so far stays, marked Stopped, not as an error.
    await send('Talk slowly')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('word1')
    await panel.getByTestId('assistant-stop').click()
    await expect(panel.getByTestId('assistant-stopped')).toBeVisible()
    await expect(panel.getByTestId('assistant-error')).toHaveCount(1) // the earlier failed answer only
    await expect(panel.getByTestId('assistant-send')).toBeVisible()

    // Q&A: the Separe docs answer, with the page as a numbered source that opens in Help.
    await send('How do webhooks retry?')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('Failed deliveries are retried')
    const source = answer.locator('[data-testid="assistant-citation"][data-kind="docs"]')
    await expect(source).toHaveCount(1)
    await expect(source).toHaveAttribute('href', /\/admin\/help\//)
    await expect(answer.getByTestId('assistant-copy')).toBeVisible()
    await shot(page, 'chat-docs-source-1280')
    // No source says it: the answer says so, and the model read found: false.
    await send('What is our parking policy?')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('I did not find a parking policy')
    const read = requests.at(-1).messages.filter((m: any) => m.role === 'tool').at(-1).content as string
    expect(read).toMatch(/"found": false/)

    // Context chips: the document and the screen; the document removed goes nowhere.
    await expect(panel.locator('[data-testid="assistant-context-chip"][data-kind="document"]')).toContainText('Welcome to the blog')
    await panel.locator('[data-testid="assistant-context-chip"][data-kind="document"]').getByTestId('assistant-context-remove').click()
    await send('Hello without the post')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Hello.')
    const user = requests.at(-1).messages.filter((m: any) => m.role === 'user').at(-1).content as string
    expect(user).not.toContain(`document:${DOC}`)
    expect(user).toContain('No document is open.')

    // A proposal of two fields: words changed in place; untick one, "Apply 1 of 2" writes only the other.
    await page.reload()
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    if (!(await panel.isVisible())) await page.locator(ASSISTANT_OPEN).click()
    await send('Improve the title and the excerpt')
    const card = panel.getByTestId('assistant-proposal').last()
    await expect(card).toHaveAttribute('data-status', 'pending')
    await expect(card.getByTestId('proposal-change')).toHaveCount(2)
    const title = card.locator('[data-testid="proposal-change"][data-path="title"]')
    await expect(title.locator('ins')).toContainText('chat')
    await expect(title.locator('del')).toContainText('blog')
    await card.locator('[data-testid="proposal-change"][data-path="excerpt"]').getByTestId('proposal-keep').click()
    await expect(card.getByTestId('proposal-apply')).toHaveText(/Apply 1 of 2/)
    await shot(page, 'chat-proposal-1280')
    await card.getByTestId('proposal-apply').click()
    await expect(card).toHaveAttribute('data-status', 'applied')
    await expect(card).toContainText('1 of 2 fields')
    const d = await draft(api)
    expect(d?.title).toBe('Welcome to the chat')
    expect(d?.excerpt).toBe('Hello there')

    // Esc closes the chat.
    await input.focus()
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('assistant chat: a live line while it works; a spent budget leaves the conversations to read', async ({ browser }) => {
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const email = `${uid('reader-')}@chat.test`
  expect((await api.post('/v1/instance/users', { data: { email, name: 'Reader', password: 'reader-password-1' } })).ok()).toBe(true)
  expect((await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'editor' } })).ok()).toBe(true)
  const open = async (cookie: { name: string; value: string } | null) => {
    const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 860 } })
    if (cookie) await context.addCookies([{ ...cookie, url }])
    else expect((await context.request.post('/v1/auth/login', { data: { email, password: 'reader-password-1' } })).ok()).toBe(true)
    return { context, page: await context.newPage() }
  }
  const [name, value] = auth.cookie.split('=')
  const boss = await open({ name, value })
  const reader = await open(null)
  try {
    for (const { page } of [boss, reader]) {
      await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
      await expect(page.getByTestId('editor-footer')).toBeVisible()
      await page.locator(ASSISTANT_OPEN).click()
      const panel = page.getByTestId('assistant-panel')
      await panel.getByTestId('assistant-input').fill('Think first')
      await panel.getByTestId('assistant-input').press('Enter')
      await expect(panel.getByTestId('assistant-doing')).toHaveText('Thinking…')
      await expect(panel.getByTestId('assistant-live')).toHaveText('Thinking')
      await expect(panel.getByTestId('assistant-answer').last()).toContainText('Thought about it.')
      await expect(panel.getByTestId('assistant-doing')).toHaveCount(0)
    }

    const budget = async (limitUsd: number) => expect((await api.patch(`/v1/projects/${PID}/ai`, { data: { budget: { limitUsd, period: 'month' } } })).ok()).toBe(true)
    await budget(0.01)
    try {
      for (const { page } of [boss, reader]) {
        await page.reload()
        const panel = page.getByTestId('assistant-panel')
        if (!(await panel.isVisible())) await page.locator(ASSISTANT_OPEN).click()
        // The conversation is there to read; a note takes the composer's place.
        await expect(panel.getByTestId('assistant-answer').last()).toContainText('Thought about it.')
        const note = panel.getByTestId('assistant-paused')
        await expect(note).toContainText('Ada is paused until')
        await expect(note).toContainText('budget of this project for this month is spent')
        await expect(panel.getByTestId('assistant-input')).toHaveCount(0)
        await panel.getByTestId('assistant-history').click()
        await panel.getByTestId('assistant-conversations').getByRole('button', { name: /Think first/ }).first().click()
        await expect(panel.getByTestId('assistant-answer').last()).toContainText('Thought about it.')
      }
      await shot(reader.page, 'chat-paused-reader-1280')
      await shot(boss.page, 'chat-paused-admin-1280')
      // Only who may raise the budget gets the way there.
      await expect(reader.page.getByTestId('assistant-paused')).toContainText('An administrator of this server can raise it')
      await expect(reader.page.getByTestId('assistant-paused-link')).toHaveCount(0)
      await boss.page.getByTestId('assistant-paused-link').click()
      await expect(boss.page).toHaveURL(new RegExp(`/instance/ai/projects/${PID}$`))
    } finally { await budget(0) }
    await reader.page.reload()
    await expect(reader.page.getByTestId('assistant-input')).toBeVisible()
  } finally {
    await api.dispose()
    await boss.context.close()
    await reader.context.close()
  }
})
