// TES-770: the assistant chat, desktop and 375 px, on its own throwaway server with a scripted OpenAI-compatible mock
// (never a real model). One flow per run:
//  - suggested questions follow the screen and the role (the content list, the schema screen for its owner);
//  - tool steps are compact cards: three reads in a row fold into "3 reads", a click shows a step's input and output;
//  - citations are numbered (a chip in the text and in Sources), and one opens its document with the chat kept;
//  - "Remember this?": the assistant offers a card (nothing saved), the click saves it for the person, Account › AI shows
//    "Saved from a chat", Undo removes it;
//  - a text file attached (paperclip) shows its token estimate, reaches the model as data and taints the chat: the
//    person's own Remember then warns and offers no project save, only the person's own or a suggestion;
//  - the conversation list searches (/ focuses it) with a no-results state.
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
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const DOC = 'welcome-post'
const requests: any[] = []

/** The mock model, by the person's last message (an attachment adds its text after it). */
function mockReply(body: any): unknown[] {
  const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-chat-1', choices: [{ index: 0, delta, finish_reason: finish }] })
  const usage = { choices: [], usage: { prompt_tokens: 900, completion_tokens: 30, cost: 0.0003 } }
  const lastUser = body.messages.map((m: any) => m.role).lastIndexOf('user')
  const asked = String(body.messages[lastUser]?.content ?? '')
  const tools = body.messages.slice(lastUser).filter((m: any) => m.role === 'tool').length
  const call = (name: string, args: unknown, id: string) => [chunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls'), usage]
  if (asked.includes('Check the welcome post')) {
    // Three reads in a row (one card line), then an answer with a citation.
    if (tools === 0) return call('get_documents', { ids: [DOC] }, 'call_r1')
    if (tools === 1) return call('query', { query: '*[_type == "post"]{_id, title}' }, 'call_r2')
    if (tools === 2) return call('get_documents', { ids: [DOC] }, 'call_r3')
    return [chunk({ content: `The post [Welcome](doc:production/${DOC}) reads well.` }, 'stop'), usage]
  }
  if (asked.includes('British spelling')) {
    if (tools === 0) return call('propose_instruction', { level: 'user', title: 'British spelling', body: 'Use British spelling in every answer.', reason: 'You asked me to remember it.' }, 'call_mem')
    return [chunk({ content: 'Shall I remember that? Click below.' }, 'stop'), usage]
  }
  if (asked.includes('Summarize the attached notes')) return [chunk({ content: 'Your notes are about tea.' }, 'stop'), usage]
  return [chunk({ content: 'Hello.' }, 'stop'), usage]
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
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('assistant-x-')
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
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@experience.test', password: 'owner-password-1', projectName: 'Experience' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-chat-1' }], secrets: { main: { apiKey: 'sk-e2e-experience-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' }] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: true, name: 'Ada' } }))
  await ok(api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: DOC, attributes: { _type: 'post', title: 'Welcome', excerpt: 'Hello' } },
    { actionType: 'sanity.action.document.publish', publishedId: DOC },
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
const shot = async (page: Page, name: string) => { if (process.env.SEPARE_E2E_SHOTS) await page.screenshot({ path: join(process.env.SEPARE_E2E_SHOTS, `${name}.png`) }) }

test('assistant experience: suggestions, step cards, numbered citations, Remember this?, attachments, search', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const w = mobile ? '375' : '1280'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1280, height: 860 }, mobile)
  try {
    // 2. Suggestions for the screen: the post list; the owner may write, so a draft is suggested too.
    await page.goto(`/admin/p/${PID}/production/content/post`)
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel.getByTestId('assistant-empty')).toBeVisible()
    await expect(panel.getByTestId('assistant-suggestion')).toHaveCount(3)
    await expect(panel.getByTestId('assistant-empty')).toContainText('Which post documents changed this week?')
    await expect(panel.getByTestId('assistant-empty')).toContainText('Draft a new post')
    await shot(page, `2-suggestions-${w}`)
    if (mobile) await noOverflow(page)

    // 1 and 5. Three reads fold into one line; a click opens the reads, a step its input and output.
    await panel.getByTestId('assistant-input').fill('Check the welcome post')
    await panel.getByTestId('assistant-input').press('Enter')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('reads well')
    const group = answer.getByTestId('assistant-step-group')
    await expect(group).toHaveAttribute('data-count', '3')
    await expect(group).toContainText('3 reads')
    await group.getByRole('button').first().click()
    const first = answer.getByTestId('assistant-step-card').first()
    await expect(first.getByTestId('assistant-step-target')).toContainText('Welcome')
    await first.getByRole('button').first().click()
    await expect(first.getByTestId('assistant-step-detail')).toContainText('Input')
    await expect(first.getByTestId('assistant-step-detail')).toContainText('Output')
    await expect(first.getByTestId('assistant-step-detail')).toContainText(DOC)
    // The run and its cost: behind Details (TES-825).
    await answer.getByTestId('assistant-steps').click()
    await expect(answer.getByTestId('assistant-run-summary')).toContainText('4 model calls · 3 tools')
    // Numbered citations: in the text and in Sources.
    await expect(answer.getByTestId('assistant-cite-link')).toContainText('Welcome')
    await expect(answer.getByTestId('assistant-cite-link').getByTestId('assistant-cite-number')).toHaveText('1')
    await expect(answer.getByTestId('assistant-citation')).toContainText('1')
    await shot(page, `1-step-cards-${w}`)
    if (mobile) await noOverflow(page)
    // A citation opens its document and keeps the chat (on a phone the chat minimizes to its pill).
    await answer.getByTestId('assistant-citation').click()
    await expect(page).toHaveURL(new RegExp(`/content/post/${DOC}`))
    if (mobile) {
      await expect(panel).toBeHidden()
      await page.getByTestId('assistant-minimized').getByRole('button', { name: /^Open / }).click()
    }
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('reads well')
    await shot(page, `5-citation-opened-${w}`)

    // 4. Remember this? The assistant offers; nothing is saved until the click.
    await panel.getByTestId('assistant-input').fill('Please always use British spelling')
    await panel.getByTestId('assistant-input').press('Enter')
    const remember = panel.getByTestId('assistant-remember')
    await expect(remember).toHaveAttribute('data-status', 'pending')
    await expect(remember).toContainText('British spelling')
    const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
    const prefs = async () => ((await (await api.get('/v1/auth/ai/instructions')).json()).instructions as { title: string }[]).map((x) => x.title)
    expect(await prefs()).not.toContain('British spelling')
    await expect(remember.locator('[data-testid="assistant-remember-save"][data-target="personal"]')).toBeVisible()
    await expect(remember.locator('[data-testid="assistant-remember-save"][data-target="project"]')).toBeVisible() // the owner may
    await shot(page, `4-remember-card-${w}`)
    await remember.locator('[data-testid="assistant-remember-save"][data-target="personal"]').click()
    await expect(remember).toHaveAttribute('data-status', 'saved')
    await expect(remember).toContainText('Saved for you')
    expect(await prefs()).toContain('British spelling')
    await shot(page, `4-remember-saved-${w}`)
    // Account › AI shows where it came from.
    await page.goto('/admin/account/ai')
    const pref = page.locator('[data-testid="ai-pref"]', { hasText: 'British spelling' })
    await expect(pref.getByTestId('instruction-source')).toContainText('Saved from a chat')
    await shot(page, `4-account-source-${w}`)
    // Back in the chat (the link opens it), Undo removes it.
    await pref.getByTestId('instruction-source-open').click()
    await expect(page).toHaveURL(new RegExp(`/p/${PID}/`))
    await expect(panel).toBeVisible()
    await panel.getByTestId('assistant-remember-undo').click()
    await expect(page.getByText('Removed', { exact: true })).toBeVisible()
    expect(await prefs()).not.toContain('British spelling')

    // 6. A text file by the paperclip: its token estimate, then it reaches the model as data and taints the chat.
    await panel.getByTestId('assistant-attach-input').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\n\nTea is a drink.\n') })
    const chip = panel.getByTestId('assistant-attachment')
    await expect(chip).toHaveAttribute('data-status', 'ready')
    await expect(chip).toContainText('tokens')
    await shot(page, `6-attachment-${w}`)
    if (mobile) await noOverflow(page)
    await panel.getByTestId('assistant-input').fill('Summarize the attached notes')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('about tea')
    await expect(panel.getByTestId('assistant-message-attachments').last()).toContainText('notes.md')
    // TES-815: the third turn also retitles the conversation (a call of its own); the turn's request is the last other one.
    const sent = requests.filter((r) => !JSON.stringify(r.messages?.[0] ?? '').includes('short title for a conversation')).at(-1).messages as { role: string; content: unknown }[]
    expect(JSON.stringify(sent.filter((m) => m.role === 'user').at(-1))).toContain('attachment:notes.md')
    // The chat read a file: the person's own Remember warns, and offers no project save.
    const cards = await panel.getByTestId('assistant-remember').count()
    await panel.getByTestId('assistant-remember-start').last().click()
    const mine = panel.getByTestId('assistant-remember').last()
    await expect(mine.getByTestId('assistant-remember-tainted')).toBeVisible()
    await expect(mine.locator('[data-testid="assistant-remember-save"][data-target="project"]')).toHaveCount(0)
    await expect(mine.locator('[data-testid="assistant-remember-save"][data-target="suggest"]')).toBeVisible()
    await shot(page, `4-remember-tainted-${w}`)
    await mine.getByRole('button', { name: 'Not now' }).click()
    await expect(panel.getByTestId('assistant-remember')).toHaveCount(cards)

    // 3. Search the conversations: / focuses the box; no results has its own state.
    await panel.getByTestId('assistant-history').click()
    await expect(panel.getByTestId('assistant-conversations')).toBeVisible()
    await panel.getByTestId('assistant-search').fill('tea')
    await expect(panel.getByTestId('assistant-conversation')).toHaveCount(1)
    await panel.getByTestId('assistant-search').fill('zzz-nothing')
    await expect(panel.getByTestId('assistant-search-empty')).toBeVisible()
    await shot(page, `3-search-empty-${w}`)
    await panel.getByTestId('no-matches-clear').click() // the shared No matches state
    await expect(panel.getByTestId('assistant-search')).toBeFocused()
    await panel.getByTestId('assistant-search').blur()
    await page.keyboard.press('/')
    await expect(panel.getByTestId('assistant-search')).toBeFocused()
    await shot(page, `3-search-${w}`)
    if (mobile) await noOverflow(page)
    await api.dispose()
  } finally {
    await context.close()
  }
})
