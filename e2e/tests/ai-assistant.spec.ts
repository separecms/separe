// 0.37 (A1, TES-373): the AI assistant side panel, desktop and 375 px. The LLM is the server's environment model,
// pointed at a tiny OpenAI-compatible streaming mock in the test process, so this spec starts its own throwaway server
// (the seeded server's Server admin › AI must stay untouched for instance-ai.spec.ts). Flow: open a document, open the panel
// from the editor header, ask; the mock reads the document (a tool step), proposes a new title (a proposal card with a
// diff), answers with a citation; Apply to draft updates the open form; the conversation list shows it with its totals,
// and the admin audit screens (Server admin › AI › Calls, Settings › AI › Calls: conversations) show its transcript.
// TES-551 (W-G2): the steps (collapsed) open on the run's durable steps (GET …/ai/runs/:id: three model calls and two
// tool calls); the proposal is applied in "another tab" (the API) first, so Apply in the panel gets 409 proposal_decided
// and shows the stored outcome instead of an error.
// 2026-11-24 (assistant tools): a change other than a document edit (here create_release) waits as a card; Run makes it
// once with the person's access, Cancel never; the card shows the outcome (desktop and 375 px, keyboard for Cancel).
// TES-776: every message carries where the person is: asked on Trash, the request to the model has the Trash location and
// "No document is open"; asked in the editor, it has the editor's location and the document; the transcript keeps both.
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
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const DOC = 'welcome-post'
const ORDER_DOC = 'order-post'
const requests: any[] = []
const SLOW = /\bslowly\b/

/** The mock model: read the open document, propose a title, then answer with a citation. "Create a release called X": a
 *  create_release call (held for the person's click), then an answer. */
function mockReply(body: any): unknown[] {
  const tools = body.messages.filter((m: any) => m.role === 'tool').length
  const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-chat-1', choices: [{ index: 0, delta, finish_reason: finish }] })
  const usage = { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 40, cost: 0.0004 } }
  const lastUser = body.messages.map((m: any) => m.role).lastIndexOf('user')
  // After Run or Cancel the Studio continues the conversation with a message from Separe: answer with the outcome.
  if (SLOW.test(String(body.messages[lastUser]?.content ?? ''))) return [chunk({ content: 'Here is my slow answer.' }, 'stop'), usage]
  if (String(body.messages[lastUser]?.content ?? '').startsWith('[Separe] The person')) return [chunk({ content: 'All set: I went on after your click.' }, 'stop'), usage]
  // TES-776: "What is on this screen?" is answered from the location in the context block.
  if (String(body.messages[lastUser]?.content ?? '').endsWith('What is on this screen?')) return [chunk({ content: 'You are on that screen.' }, 'stop'), usage]
  const release = /Create a release called (\w[\w ]*)/.exec(String(body.messages[lastUser]?.content ?? ''))
  if (release) {
    if (!body.messages.slice(lastUser).some((m: any) => m.role === 'tool')) {
      return [chunk({ tool_calls: [{ index: 0, id: `call_release_${release[1].length}`, type: 'function', function: { name: 'create_release', arguments: JSON.stringify({ title: release[1] }) } }] }, 'tool_calls'), usage]
    }
    return [chunk({ content: `The release ${release[1]} waits for your click on Run.` }, 'stop'), usage]
  }
  // TES-931: "Retitle and publish as X": a proposed edit, then the publish of the same document (held for the click).
  const retitle = /Retitle and publish as (\w[\w ]*)/.exec(String(body.messages[lastUser]?.content ?? ''))
  if (retitle) {
    const step = body.messages.slice(lastUser).filter((m: any) => m.role === 'tool').length
    const tool = (name: string, args: unknown) => [chunk({ tool_calls: [{ index: 0, id: `call_${name}_${requests.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls'), usage]
    if (step === 0) return tool('propose_edit', { documentId: ORDER_DOC, set: { title: retitle[1] }, summary: 'The new title' })
    if (step === 1) return tool('publish', { ids: [ORDER_DOC] })
    return [chunk({ content: `The title ${retitle[1]} and its publishing wait on the cards.` }, 'stop'), usage]
  }
  if (tools === 0) return [chunk({ role: 'assistant', content: 'Let me read the document. ' }), chunk({ tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: { name: 'get_documents', arguments: `{"ids":["${DOC}"]}` } }] }, 'tool_calls'), usage]
  if (tools === 1) return [chunk({ tool_calls: [{ index: 0, id: 'call_propose', type: 'function', function: { name: 'propose_edit', arguments: JSON.stringify({ documentId: DOC, set: { title: 'Welcome to the assistant era' }, summary: 'A clearer, more specific title' }) } }] }, 'tool_calls'), usage]
  return [chunk({ content: 'I proposed a clearer title for ' }), chunk({ content: `[Welcome](doc:production/${DOC}). Apply it to the draft when you like it.` }, 'stop'), usage]
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      requests.push(body)
      res.setHeader('content-type', 'text/event-stream')
      // "… slowly": the answer comes after a while, so the test can minimize the chat while it runs.
      const last = String(body.messages?.filter((m: any) => m.role === 'user').at(-1)?.content ?? '')
      setTimeout(() => res.end(mockReply(body).map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n'), SLOW.test(last) ? 2500 : 0)
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('assistant-')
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
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@assistant.test', password: 'owner-password-1', projectName: 'Assistant' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  // TES-517: the LLM is a setting of Server admin › AI (no environment variables): the mock, as a custom endpoint.
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-chat-1' }], secrets: { main: { apiKey: 'sk-e2e-assistant-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' }] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  // TES-551: the assistant is an agent; TES-966: a project instruction for the assistant only.
  await ok(api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: true, name: 'Ada' } }))
  await ok(api.post(`/v1/projects/${PID}/ai/instructions`, { data: { slug: 'assistant-voice', title: 'Voice', body: 'You are Ada, a precise editor.', appliesTo: { surfaces: ['assistant'] } } }))
  await ok(api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: DOC, attributes: { _type: 'post', title: 'Welcome', excerpt: 'Hello' } },
    { actionType: 'sanity.action.document.publish', publishedId: DOC },
    { actionType: 'sanity.action.document.create', publishedId: ORDER_DOC, attributes: { _type: 'post', title: 'The old title', excerpt: 'Written by a person' } },
  ] } }))
  await api.dispose()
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
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const draftTitle = async (api: APIRequestContext) => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${DOC}`)).json()).documents?.[0]?.title

/** The messages are scrolled to the end: the latest message is in view when the chat is shown again. */
const scrolledToEnd = (page: Page) => page.getByTestId('assistant-messages').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2)

test('assistant: ask, see the tool step and the proposal, apply it to the draft; conversations with totals', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  try {
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    // Open from the editor header.
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('heading', { name: 'Ada' })).toBeVisible()
    await expect(panel.getByTestId('assistant-empty')).toBeVisible()
    await expect(panel.locator('[data-testid="assistant-context-chip"][data-kind="document"]')).toContainText('Welcome')
    if (mobile) await noOverflow(page)

    await panel.getByTestId('assistant-input').fill('Can you improve the title?')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-user-message')).toHaveText('Can you improve the title?')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('I proposed a clearer title for')
    // The citation is a link to the document; the tool steps are collapsible.
    await expect(answer.getByTestId('assistant-citation')).toContainText('Welcome') // TES-770: with its number
    // TES-825: the run's numbers are behind Details (they come with the done event), with the steps loaded on opening.
    await expect(answer.getByTestId('assistant-steps')).toHaveText('Details')
    await expect(answer.getByTestId('assistant-run')).toHaveCount(0)
    await answer.getByTestId('assistant-steps').click()
    await expect(answer.getByTestId('assistant-run-summary')).toContainText('3 model calls · 2 tools')
    const run = answer.getByTestId('assistant-run')
    await expect(run).toHaveAttribute('data-status', 'succeeded')
    await expect(run.locator('[data-testid="assistant-step"][data-kind="tool"]')).toHaveCount(2)
    await expect(run.locator('[data-testid="assistant-step"][data-kind="tool"]').first()).toContainText('Read documents')
    await expect(run.locator('[data-testid="assistant-step"][data-kind="model"]')).toHaveCount(3)
    await expect(answer.getByTestId('assistant-run-summary')).toContainText('3 model calls · 2 tools')
    // The proposal: a diff, nothing written yet.
    const card = answer.getByTestId('assistant-proposal')
    await expect(card).toContainText('Welcome to the assistant era')
    await expect(card).toHaveAttribute('data-status', 'pending')
    const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
    expect(await draftTitle(api)).toBeUndefined()
    // The request carried the open document as context, wrapped as data: in the person's message, not the system
    // prompt (TES-551: another open document does not change the cached prefix).
    const sent = requests.at(-1).messages as { role: string; content: string }[]
    expect(sent.filter((m) => m.role === 'user').map((m) => m.content).join('\n')).toContain(`<separe_data source="document:${DOC}">`)
    expect(sent[0].content).not.toContain(`<separe_data source="document:${DOC}">`)
    await expect(panel.getByTestId('assistant-totals')).toContainText('tokens')
    if (mobile) await noOverflow(page)

    // Applied elsewhere first (another tab): Apply here answers 409 and the card shows the stored outcome.
    const conv = (await (await api.get(`/p/${PID}/v1/ai/assistant/conversations`)).json()).conversations[0]
    const msgs = (await (await api.get(`/p/${PID}/v1/ai/assistant/conversations/${conv.id}`)).json()).messages as { proposals: { id: string; status: string }[] }[]
    const pending = msgs.flatMap((m) => m.proposals).find((x) => x.status === 'pending')!
    expect((await api.post(`/p/${PID}/v1/ai/assistant/production/proposals/${pending.id}/apply`, { data: { conversationId: conv.id } })).ok()).toBe(true)
    await card.getByTestId('proposal-apply').click()
    await expect(card).toHaveAttribute('data-status', 'applied')
    await expect(page.getByText('Already applied to the draft')).toBeVisible()
    await expect(card.getByText('Applied to the draft')).toBeVisible()
    expect(await draftTitle(api)).toBe('Welcome to the assistant era')
    await api.dispose()

    // Conversations: listed with their totals; Esc minimizes the panel to a floating button and the open form shows the new title.
    await panel.getByTestId('assistant-history').click()
    await expect(panel.getByTestId('assistant-conversations')).toContainText('Can you improve the title?')
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    const pill = page.getByTestId('assistant-minimized')
    await expect(pill).toBeVisible()
    await expect(page.locator('[data-editor-form] input').first()).toHaveValue('Welcome to the assistant era')
    if (mobile) await noOverflow(page)

    // 2026-11-24: a persistent chat. The floating button brings the same conversation back; the panel can be made wider;
    // a reload keeps it open with that conversation; Close hides the floating button too.
    await pill.getByRole('button', { name: /^Open / }).click()
    await expect(panel).toBeVisible()
    await panel.getByTestId('assistant-history').click() // back to the chat view
    await expect(panel.getByTestId('assistant-user-message').first()).toContainText('Can you improve the title?')
    if (!mobile) {
      await panel.getByTestId('assistant-more').click() // TES-825: in the header's ⋯
      await page.getByTestId('assistant-maximize').click()
      await expect(panel).toHaveAttribute('data-maximized', 'true')
    }
    await expect.poll(() => scrolledToEnd(page), { message: 'reopened on the latest message' }).toBe(true)
    await page.reload()
    await expect(page.getByTestId('assistant-panel')).toBeVisible()
    await expect(page.getByTestId('assistant-user-message').first()).toContainText('Can you improve the title?')
    await expect.poll(() => scrolledToEnd(page), { message: 'a reload opens on the latest message' }).toBe(true)
    if (!mobile) await expect(page.getByTestId('assistant-panel')).toHaveAttribute('data-maximized', 'true')
    await page.getByTestId('assistant-close').click()
    await expect(page.getByTestId('assistant-panel')).toBeHidden()
    await expect(pill).toHaveCount(0)

    // The audit screens (S1) list the conversation: Server admin › AI › Calls (every project) and the project's
    // Settings › AI › Calls, showing conversations; the transcript shows the applied proposal.
    for (const path of ['/admin/instance/ai/calls?show=conversations', `/admin/p/${PID}/production/settings/ai/calls?show=conversations`]) {
      await page.goto(path)
      const row = page.getByTestId('ai-conversation-row').filter({ hasText: 'Can you improve the title?' })
      await expect(row).toBeVisible()
      await row.click()
      // 2026-11-16: the conversation opens on its own page (…/ai/calls/<id>), not a sheet.
      await expect(page).toHaveURL(/\/ai\/calls\/conv_[^/?]+\?show=conversations$/)
      const sheet = page.getByTestId('ai-conversation-page')
      await expect(sheet.getByTestId('ai-transcript-proposal')).toHaveAttribute('data-status', 'applied')
      await expect(sheet.getByTestId('ai-transcript-step')).toHaveCount(2)
      await expect(sheet.getByTestId('ai-conversation-facts')).toContainText('Tokens')
      if (mobile) await noOverflow(page)
    }
  } finally {
    await context.close()
  }
})

test('assistant: a change waits as a card; Run makes it once, Cancel never', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const titles = async () => ((await (await api.get(`/p/${PID}/v1/releases/production`)).json()).releases as { title: string }[]).map((r) => r.title)
  const name = mobile ? 'Mobile launch' : 'Desktop launch'
  try {
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    await panel.getByTestId('assistant-input').fill(`Create a release called ${name}`)
    await panel.getByTestId('assistant-input').press('Enter')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('waits for your click on Run')
    const card = panel.getByTestId('assistant-call').first() // not inside answer.last(): the continuation adds an answer
    await expect(card).toHaveAttribute('data-status', 'pending')
    await expect(card).toContainText('Create release')
    // TES-933: the values read as words; the whole call is behind a toggle that works with the keyboard.
    await expect(card.getByTestId('approval-facts')).toContainText(name)
    await expect(card.getByTestId('call-args')).toHaveCount(0)
    await card.getByTestId('call-args-toggle').focus()
    await page.keyboard.press('Enter')
    await expect(card.getByTestId('call-args')).toContainText(name)
    await expect(card.getByTestId('call-expires')).toContainText('Run by')
    expect(await titles()).not.toContain(name)
    if (mobile) await noOverflow(page)

    await card.getByTestId('call-run').click()
    await expect(card).toHaveAttribute('data-status', 'ran')
    await expect(card.getByTestId('call-outcome')).toContainText('Ran')
    await expect(card.getByTestId('call-run')).toHaveCount(0)
    expect((await titles()).filter((t) => t === name)).toHaveLength(1)
    // The assistant goes on by itself with the outcome; no message of the person is added.
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('All set: I went on after your click.')
    await expect(panel.getByTestId('assistant-user-message')).toHaveCount(1)

    // Cancel, with the keyboard: the card closes and nothing is created.
    await panel.getByTestId('assistant-input').fill(`Create a release called ${name} two`)
    await panel.getByTestId('assistant-input').press('Enter')
    const second = panel.getByTestId('assistant-call').nth(1)
    await expect(second).toHaveAttribute('data-status', 'pending')
    await second.getByTestId('call-cancel').focus()
    await page.keyboard.press('Enter')
    await expect(second).toHaveAttribute('data-status', 'cancelled')
    await expect(second.getByTestId('call-outcome')).toContainText('Cancelled: it did not run')
    await expect(panel.getByTestId('assistant-answer')).toHaveCount(3) // no continuation after Cancel
    await expect(panel.getByTestId('assistant-user-message')).toHaveCount(2)
    expect(await titles()).not.toContain(`${name} two`)
    if (mobile) await noOverflow(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('assistant: a publish applies the proposed change first; a newer proposal replaces the older card (TES-931)', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  const { context, page } = await signedIn(browser, { width: 1280, height: 900 }, false)
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const published = async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/${ORDER_DOC}`)).json()).documents?.[0]?.title
  try {
    await page.goto(`/admin/p/${PID}/production/inbox`)
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    const ask = async (text: string) => { await panel.getByTestId('assistant-input').fill(text); await panel.getByTestId('assistant-input').press('Enter') }
    await ask('Retitle and publish as First title')
    const [change, change2] = [panel.getByTestId('assistant-proposal').nth(0), panel.getByTestId('assistant-proposal').nth(1)]
    const [publish, publish2] = [panel.getByTestId('assistant-call').nth(0), panel.getByTestId('assistant-call').nth(1)]
    await expect(change).toHaveAttribute('data-status', 'pending')
    await expect(publish.getByTestId('call-run')).toHaveText('Apply and publish')
    await expect(publish.getByTestId('call-applies-first')).toContainText('The old title')

    // Asked again: the newer proposal closes the older card, and the publish follows the newer one.
    await ask('Retitle and publish as Second title')
    await expect(change2).toHaveAttribute('data-status', 'pending')
    await expect(change).toHaveAttribute('data-status', 'discarded')
    await expect(change).toContainText('Replaced by a newer proposal')
    await expect(change.getByTestId('proposal-apply')).toHaveCount(0)
    await expect(publish2.getByTestId('call-run')).toHaveText('Apply and publish')
    expect(await published()).toBeUndefined()

    await publish2.getByTestId('call-run').focus()
    await page.keyboard.press('Enter')
    await expect(publish2).toHaveAttribute('data-status', 'ran')
    await expect(change2).toHaveAttribute('data-status', 'applied')
    expect(await published()).toBe('Second title')
    await expect(publish.getByTestId('call-run')).toHaveText('Run') // nothing waits for the document now
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('assistant: each message carries where the person is, the screen or the open document (TES-776)', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  // The newest turn's request: the retitle call after the third turn (TES-815) has a system prompt of its own and no tools.
  const newest = () => { const m = (requests.filter((r) => r.tools?.length).at(-1).messages as { role: string; content: string }[]); return { user: m.filter((x) => x.role === 'user').at(-1)!.content, system: m[0].role === 'system' ? m[0].content : '' } }
  const ask = async (panel: import('@playwright/test').Locator) => {
    const before = requests.length
    await panel.getByTestId('assistant-input').fill('What is on this screen?')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('You are on that screen.')
    expect(requests.length).toBeGreaterThan(before)
  }
  try {
    // Trash: the chip names the screen and the dataset; the request has the Trash location and no document.
    await page.goto(`/admin/p/${PID}/production/trash`)
    await expect(page.getByTestId('trash-page')).toBeVisible()
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    await panel.getByTestId('assistant-new').click()
    // TES-770: one chip per part of the context (here the screen alone); each is removable.
    const chips = panel.getByTestId('assistant-context-chip')
    const chip = (kind: string) => panel.locator(`[data-testid="assistant-context-chip"][data-kind="${kind}"]`)
    await expect(chips).toHaveCount(1)
    await expect(chip('screen')).toHaveAttribute('data-screen', 'trash')
    await expect(chip('screen')).toContainText('Trash · production')
    if (mobile) await noOverflow(page)
    await ask(panel)
    let sent = newest()
    expect(sent.user).toContain('<separe_data source="location">')
    expect(sent.user).toContain('Screen: Trash (trash)')
    expect(sent.user).toMatch(/Path: \/p\/[^/]+\/production\/trash/)
    expect(sent.user).toContain('dataset=production')
    expect(sent.user).toContain('No document is open.')
    expect(sent.user).not.toContain('<separe_data source="document:')
    expect(sent.system).not.toContain('<separe_data source="location">')

    // The editor (the same conversation): a document chip and a screen chip; the request has the editor's location and the document.
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await expect(panel).toBeVisible()
    await expect(chips).toHaveCount(2)
    await expect(chip('document')).toContainText('Welcome')
    await expect(chip('screen')).toHaveAttribute('data-screen', 'editor')
    await ask(panel)
    sent = newest()
    expect(sent.user).toContain('Screen: Post editor (editor)')
    expect(sent.user).toContain(`<separe_data source="document:${DOC}">`)
    expect(sent.user).not.toContain('No document is open.')
    expect(sent.user.split('<separe_data source="location">')).toHaveLength(2) // the newest location only
    if (mobile) await noOverflow(page)

    // The document removed: the screen still goes, the document nowhere (not even in the path); focus returns to the box.
    await chip('document').getByTestId('assistant-context-remove').click()
    await expect(chip('document')).toHaveCount(0)
    await expect(panel.getByTestId('assistant-input')).toBeFocused()
    await ask(panel)
    sent = newest()
    expect(sent.user).toContain('Screen: Post editor (editor)')
    expect(sent.user).not.toContain(`<separe_data source="document:${DOC}">`)
    expect(sent.user).not.toContain(DOC)
    expect(sent.user).toContain('No document is open.')

    // The screen removed too: the next message goes without either.
    await chip('screen').getByTestId('assistant-context-remove').click()
    await expect(chips).toHaveCount(0)
    await ask(panel)
    sent = newest()
    expect(sent.user).not.toContain('<separe_data source="location">')
    expect(sent.user).not.toContain(`<separe_data source="document:${DOC}">`)

    // Stored with each question: the API and the transcript (Settings › AI › Calls) show where it was asked.
    const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
    const conv = (await (await api.get(`/p/${PID}/v1/ai/assistant/conversations`)).json()).conversations[0]
    const msgs = (await (await api.get(`/p/${PID}/v1/ai/assistant/conversations/${conv.id}`)).json()).messages as { role: string; location: { screen?: { id: string }; documentId?: string } | null }[]
    expect(msgs.filter((m) => m.role === 'user').map((m) => m.location?.screen?.id ?? null)).toEqual(['trash', 'editor', 'editor', null])
    expect(msgs.filter((m) => m.role === 'user')[1].location?.documentId).toBe(DOC)
    await api.dispose()
    await page.goto(`/admin/p/${PID}/production/settings/ai/calls/${conv.id}?show=conversations`)
    const where = page.getByTestId('ai-transcript-location')
    await expect(where).toHaveCount(3)
    await expect(where.first()).toContainText('Asked on Trash · production')
    await expect(where.nth(1)).toContainText(`${DOC} open`)
    if (mobile) await noOverflow(page)
  } finally {
    await context.close()
  }
})

// 2026-12-10: the minimized assistant. The pill moves by drag and by keyboard, keeps its place over a reload, never
// covers the editor's bottom bar (default place, a drag onto it, a smaller window); it docks next to Publish, or on the
// top bar's Ask button where there is no editor; a reply that ends while the chat is not in view is an unread badge,
// which opening the chat clears.
test('assistant: the minimized pill moves, never covers Publish, docks, and counts unread replies', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const size = mobile ? { width: 375, height: 812 } : { width: 1280, height: 800 }
  const { context, page } = await signedIn(browser, size, mobile)
  type Box = { x: number; y: number; width: number; height: number }
  const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
  const box = async (l: import('@playwright/test').Locator) => (await l.boundingBox())!
  const pill = page.getByTestId('assistant-minimized')
  const footer = page.getByTestId('editor-footer')
  const clear = async () => {
    // The bar first: the pill moves off it as soon as it is on screen.
    const [f, pub] = [await box(footer), await box(page.getByTestId('publish-button'))]
    await expect.poll(async () => overlaps(await box(pill), f), 'the pill covers the bottom bar').toBe(false)
    const p = await box(pill)
    expect(overlaps(p, pub), 'the pill covers Publish').toBe(false)
    expect(overlaps(p, f), 'the pill covers the bottom bar').toBe(false)
    const view = page.viewportSize()!
    expect(p.x >= 0 && p.y >= 0 && p.x + p.width <= view.width && p.y + p.height <= view.height, 'the pill is inside the window').toBe(true)
  }
  const ask = page.locator(ASSISTANT_OPEN)
  const panel = page.getByTestId('assistant-panel')
  const askSlowly = async (text: string) => {
    await panel.getByTestId('assistant-input').fill(`${text} slowly`)
    await panel.getByTestId('assistant-input').press('Enter')
    await panel.getByTestId('assistant-more').click() // TES-825: in the header's ⋯
    await page.getByTestId('assistant-minimize').click()
    await expect(pill.getByRole('button', { name: /answering/ })).toBeVisible() // the spinner while it runs
  }
  try {
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(footer).toBeVisible()
    await ask.click()
    await expect(panel).toBeVisible()
    await panel.getByTestId('assistant-new').click()
    await panel.getByTestId('assistant-more').click() // TES-825: in the header's ⋯
    await page.getByTestId('assistant-minimize').click()
    await expect(pill).toBeVisible()
    await expect(pill).not.toHaveAttribute('data-moved')
    // The default place: above the bottom bar, measured.
    await clear()
    if (mobile) await noOverflow(page)

    // Drag from the grip: it moves, a reload keeps the place.
    const before = await box(pill)
    const grip = await box(pill.getByTestId('assistant-grip'))
    const [dx, dy] = mobile ? [-120, -240] : [-400, -300]
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + dx / 2, grip.y + grip.height / 2 + dy / 2, { steps: 4 })
    await page.mouse.move(grip.x + grip.width / 2 + dx, grip.y + grip.height / 2 + dy, { steps: 4 })
    await page.mouse.up()
    const moved = await box(pill)
    expect(Math.abs(moved.x - (before.x + dx))).toBeLessThanOrEqual(2)
    expect(Math.abs(moved.y - (before.y + dy))).toBeLessThanOrEqual(2)
    await expect(pill).toHaveAttribute('data-moved', 'true')
    await expect(panel).toBeHidden() // a drag is not a click on the pill
    await page.reload()
    await expect(footer).toBeVisible()
    await expect(pill).toBeVisible()
    const reloaded = await box(pill)
    expect(Math.abs(reloaded.x - moved.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(reloaded.y - moved.y)).toBeLessThanOrEqual(2)

    // Keyboard: arrows move it (Shift: larger steps), each move is announced; Home puts it back.
    const open = pill.getByRole('button', { name: /^Open / })
    await open.focus()
    await page.keyboard.press('ArrowLeft')
    expect(Math.round((await box(pill)).x)).toBe(Math.round(reloaded.x) - 16)
    await page.keyboard.press('Shift+ArrowUp')
    expect(Math.round((await box(pill)).y)).toBe(Math.round(reloaded.y) - 64)
    await expect(pill.locator('[aria-live="polite"]')).toContainText('moved')
    await expect(panel).toBeHidden()
    await page.keyboard.press('Home')
    await expect(pill).not.toHaveAttribute('data-moved')
    await expect(pill.locator('[aria-live="polite"]')).toContainText('back in its place')
    await clear()

    // Dragged onto Publish, it stays above the bar; a smaller window keeps it clear too.
    const pub = await box(page.getByTestId('publish-button'))
    const g = await box(pill.getByTestId('assistant-grip'))
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2)
    await page.mouse.down()
    await page.mouse.move(pub.x + pub.width / 2, pub.y + pub.height / 2, { steps: 8 })
    await page.mouse.up()
    await clear()
    await page.setViewportSize({ width: size.width, height: size.height - 200 })
    await expect.poll(async () => (await box(pill)).y + (await box(pill)).height <= (await box(footer)).y).toBe(true)
    await clear()
    await page.setViewportSize(size)
    if (mobile) await noOverflow(page)

    // 2026-12-11: snap places. While dragged, both bottom corners show as outlines; let go near the left one and it snaps
    // there, the chat window opens in that corner (above the bottom bar); Home puts the pill back in the right one.
    {
      const g2 = await box(pill.getByTestId('assistant-grip'))
      const view = page.viewportSize()!
      await page.mouse.move(g2.x + g2.width / 2, g2.y + g2.height / 2)
      await page.mouse.down()
      await page.mouse.move(24, view.height - 24, { steps: 8 })
      await expect(page.getByTestId('assistant-snap')).toHaveCount(2)
      await expect(page.locator('[data-testid="assistant-snap"][data-near]')).toHaveAttribute('data-snap', 'left')
      await page.mouse.up()
      await expect(page.getByTestId('assistant-snap')).toHaveCount(0)
      await expect(pill).toHaveAttribute('data-moved', 'true')
      await expect.poll(async () => Math.round((await box(pill)).x)).toBe(16)
      await clear()
      await page.setViewportSize({ width: size.width - 100, height: size.height })
      await expect.poll(async () => Math.round((await box(pill)).x), 'a snapped pill keeps its corner').toBe(16)
      await page.setViewportSize(size)
      await open.click()
      await expect(panel).toHaveAttribute('data-side-placed', 'left')
      if (!mobile) {
        await expect.poll(async () => Math.round((await box(panel)).x), 'the chat window opens in the left corner (after its slide-in)').toBe(16)
        const w = await box(panel)
        expect(w.y + w.height, 'the chat window sits above the bottom bar').toBeLessThanOrEqual((await box(footer)).y)
        expect(w.height, 'a window, not the full height').toBeLessThan(view.height - 100)
      }
      await panel.getByTestId('assistant-more').click() // TES-825: in the header's ⋯
      await page.getByTestId('assistant-minimize').click()
      await open.focus()
      await page.keyboard.press('Home')
      await expect(pill).not.toHaveAttribute('data-moved')
      await clear()
    }

    // A reply that ends while minimized: badge 1 on the pill; docked next to Publish it keeps the badge; opening clears it.
    await open.click()
    await expect(panel).toBeVisible()
    await askSlowly('Summarize this')
    await expect(pill.getByTestId('assistant-unread')).toHaveText('1')
    await expect(pill.getByRole('button', { name: /^Open .*1 unread reply$/ })).toBeVisible()
    await pill.getByTestId('assistant-dock').click()
    await expect(pill).toHaveCount(0)
    const docked = footer.getByTestId('assistant-docked')
    await expect(docked).toBeVisible()
    await expect(docked).toBeFocused()
    await expect(docked.getByTestId('assistant-unread')).toHaveText('1')
    await expect(docked).toHaveAttribute('aria-label', 'Open Ada, 1 unread reply')
    const [d, p2] = [await box(docked), await box(page.getByTestId('publish-button'))]
    expect(d.x + d.width <= p2.x && Math.abs(d.y + d.height / 2 - (p2.y + p2.height / 2)) <= 2, 'docked right before Publish').toBe(true)
    await expect(ask.getByTestId('assistant-unread')).toHaveCount(0) // the badge is on the docked button, once
    await docked.click()
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Here is my slow answer.')
    await panel.getByTestId('assistant-more').click() // TES-825: in the header's ⋯
    await page.getByTestId('assistant-minimize').click()
    await expect(pill.getByTestId('assistant-unread')).toHaveCount(0)

    // No editor on screen: docked, the assistant is the top bar's Ask button, with the badge.
    await pill.getByTestId('assistant-dock').click()
    await page.goto(`/admin/p/${PID}/production/content/post`)
    await expect(footer).toHaveCount(0)
    await expect(ask).toHaveAttribute('data-assistant-target', 'true')
    await ask.click()
    await askSlowly('List the posts')
    await expect(pill.getByTestId('assistant-dock')).toHaveAttribute('aria-label', 'Dock in the top bar')
    await pill.getByTestId('assistant-dock').click()
    await expect(ask).toBeFocused()
    await expect(ask.getByTestId('assistant-unread')).toHaveText('1')
    await expect(ask).toHaveAttribute('aria-label', 'Ask Ada, 1 unread reply')
    if (mobile) await noOverflow(page)
    await ask.click()
    await expect(panel).toBeVisible()
    await expect(ask.getByTestId('assistant-unread')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

// 0.54: AI is a module. This throwaway server's instance setting is this worker's own, so the test switches the module
// for the instance: off, the assistant, the ✨ menu and Server admin › AI are gone (AI routes answer 404 module_disabled);
// on again, the assistant is back.
test('the AI module off hides the assistant and Server admin › AI; on again restores them', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const before = (await (await api.get('/v1/instance/modules')).json()).modules as { name: string; enabled: boolean }[]
  const put = async (enabled: string[]) => { const r = await api.patch('/v1/instance/modules', { data: { modules: Object.fromEntries(before.map((m) => [m.name, enabled.includes(m.name)])) } }); expect(r.status(), await r.text()).toBe(200) }
  try {
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(page.locator(ASSISTANT_OPEN)).toBeVisible()
    await put(before.filter((m) => m.enabled && m.name !== 'ai').map((m) => m.name))
    expect((await api.get(`/p/${PID}/v1/ai/assistant/status?dataset=production`)).status()).toBe(404)
    await page.reload()
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await expect(page.locator(ASSISTANT_OPEN)).toHaveCount(0)
    await expect(page.getByTestId('editor-ai-menu')).toHaveCount(0)
    await page.goto('/admin/instance/ai')
    await expect(page.getByTestId('module-off')).toHaveAttribute('data-module', 'ai')
    if (mobile) await noOverflow(page)
  } finally {
    await put(before.filter((m) => m.enabled).map((m) => m.name))
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(page.locator(ASSISTANT_OPEN)).toBeVisible()
    await api.dispose()
    await context.close()
  }
})
