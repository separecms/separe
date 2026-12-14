// TES-770 / TES-772: the AI parts of the editor's daily work in the Studio (desktop; the Studio is designed for desktop). The model is a tiny
// OpenAI-compatible mock in the test process (no paid model), so the spec starts its own throwaway server with the AI
// and agents modules on.
//  - Save as action: a chat about a post, then Save as action in the assistant's header: the draft (type, target,
//    prompt) is reviewed in the action editor and created; it then lists for the type.
//  - Delegate on a selection: two posts selected in the list, Actions › Delegate to an agent…: the agent picker, the
//    documents it gets, the run starts with them; on its page, Continue in chat opens the assistant about the run.
//  - Release summary: Draft with AI drafts it, the person edits it and saves it on the release.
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
const requests: { system: string; user: string }[] = []

const textOf = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c ?? ''))
/** The mock model: a release summary, a saved action draft (both JSON), and "Done." for every chat. */
function reply(body: any): string {
  const system = (body.messages as { role: string; content: unknown }[]).filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n')
  if (system.includes('summary of a content release')) return JSON.stringify({ summary: 'This release renames the first post.' })
  if (system.includes('saved AI action')) return JSON.stringify({ title: 'Friendly excerpt', type: 'post', target: 'field', path: 'excerpt', prompt: 'Write a friendly excerpt of at most 40 words from {{field:title}}.', icon: 'Pencil' })
  return 'Done.'
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      const msgs = (body.messages ?? []) as { role: string; content: unknown }[]
      requests.push({ system: msgs.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n'), user: textOf(msgs.filter((m) => m.role === 'user').at(-1)?.content) })
      const content = reply(body)
      const usage = { prompt_tokens: 600, completion_tokens: 20, cost: 0.0002 }
      if (body.stream) {
        const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-editor-1', choices: [{ index: 0, delta, finish_reason: finish }] })
        res.setHeader('content-type', 'text/event-stream')
        res.end([chunk({ role: 'assistant', content }), chunk({}, 'stop'), { choices: [], usage }].map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ model: 'e2e-editor-1', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('editor-work-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the editor-work server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@editor-work.test', password: 'owner-password-1', projectName: 'Editor work' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiOf()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/modules', { data: { modules: { ai: true, agents: true } } }))
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-editor-1' }], secrets: { main: { apiKey: 'sk-e2e-editor-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' }] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: true, name: 'Ada' } }))
  await ok(api.post(`/v1/projects/${PID}/ai/agents`, { data: { enabled: true, name: 'Polisher', slug: 'polisher', role: 'editor', tools: { toolsets: ['core'] } } }))
  await ok(api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'ew-one', attributes: { _type: 'post', title: 'First post', excerpt: 'Hello' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'ew-one' },
    { actionType: 'sanity.action.document.create', publishedId: 'ew-two', attributes: { _type: 'post', title: 'Second post' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'ew-two' },
  ] } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  await new Promise<void>((r) => mock.close(() => r()))
})

const apiOf = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 } })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}
const studio = (path: string) => `/admin/p/${PID}/production${path}`

test('save as action: a chat becomes a saved AI action, reviewed in the action editor', async ({ browser }) => {
  const { context, page } = await signedIn(browser)
  const api = await apiOf()
  try {
    await page.goto(studio('/content/post/ew-one'))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    // No conversation yet: nothing to save.
    await panel.getByTestId('assistant-more').click()
    await expect(page.getByTestId('assistant-save-action')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await panel.getByTestId('assistant-input').fill('Write a short, friendly excerpt for this post.')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-messages')).toContainText('Done.')
    await panel.getByTestId('assistant-more').click() // TES-825: in the header's ⋯
    await page.getByTestId('assistant-save-action').click()

    const dialog = page.getByTestId('save-as-action')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Name')).toHaveValue('Friendly excerpt', { timeout: 15_000 })
    await expect(dialog.getByTestId('save-as-action-type')).toContainText('Post')
    await expect(dialog.getByTestId('save-as-action-target')).toContainText('Excerpt')
    await expect(dialog.getByLabel('Prompt')).toHaveValue(/friendly excerpt of at most 40 words/)
    // The person edits it before saving.
    const title = 'Friendly excerpt, edited'
    await dialog.getByLabel('Name').fill(title)
    await dialog.getByTestId('ai-action-save').click()
    await expect(dialog).toBeHidden()
    const list = await (await api.get(`/v1/projects/${PID}/ai/actions`, { params: { type: 'post', dataset: 'production' } })).json()
    const saved = (list.actions as { title: string; path: string; visibility: string }[]).find((a) => a.title === title)
    expect(saved).toMatchObject({ path: 'excerpt', visibility: 'private' })
    // The model got the conversation as data and the types it may use.
    expect(requests.some((r) => r.system.includes('saved AI action') && r.user.includes('Write a short, friendly excerpt'))).toBe(true)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('delegate a selection to an agent, then continue its run in the chat', async ({ browser }) => {
  test.setTimeout(90_000)
  const { context, page } = await signedIn(browser)
  try {
    await page.goto(studio('/content/post'))
    // TES-822: the type's list opens wide; its table selects with the row checkboxes.
    const list = page.getByTestId('view-table')
    await expect(list.getByTestId('view-row')).toHaveCount(2)
    const bar = page.getByTestId('doc-selection-bar')
    await list.getByTestId('view-row').first().hover()
    await list.getByRole('checkbox', { name: /First post/ }).click()
    await list.getByRole('checkbox', { name: /Second post/ }).click()
    await expect(bar).toContainText('2 selected')
    await bar.getByTestId('bulk-actions').click()
    await page.getByTestId('bulk-delegate').click()

    const dialog = page.getByTestId('run-agent-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'Delegate to an agent' })).toBeVisible()
    await expect(dialog.getByTestId('run-agent')).toContainText('Polisher')
    await expect(dialog.getByTestId('run-documents')).toHaveAttribute('data-count', '2')
    await dialog.getByTestId('run-task').fill('Tighten the titles of these posts.')
    await dialog.getByTestId('run-start').click()

    // The run's page; the run got the documents (its task names them, read with the agent's access).
    const run = page.getByTestId('run-page')
    await expect(run).toBeVisible({ timeout: 15_000 })
    await expect(run).toHaveAttribute('data-status', 'succeeded', { timeout: 30_000 })
    expect(requests.some((r) => r.user.includes('You were handed these 2 documents') && r.user.includes('First post'))).toBe(true)

    // Continue in chat: the assistant opens a new chat about the run.
    await run.getByTestId('run-continue-in-chat').click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('assistant-run-chip')).toContainText('Polisher run')
    await panel.getByTestId('assistant-input').fill('What did you change?')
    await panel.getByTestId('assistant-input').press('Enter')
    await expect(panel.getByTestId('assistant-messages')).toContainText('Done.')
    expect(requests.some((r) => r.user.includes('opened this chat from an AI agent run') && r.user.includes('Tighten the titles'))).toBe(true)
    // Removing the chip sends the next message without the run.
    await panel.getByRole('button', { name: 'Stop asking about Polisher run' }).click()
    await expect(panel.getByTestId('assistant-run-chip')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

test('release summary: Draft with AI drafts it, the person edits and saves it', async ({ browser }) => {
  const { context, page } = await signedIn(browser)
  const api = await apiOf()
  try {
    const created = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring', releaseType: 'asap' } }] } })
    expect(created.ok(), await created.text()).toBe(true)
    const rel = (await created.json()).releases[0].id as string
    const version = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: 'ew-one', versionId: `versions.${rel}.ew-one`, document: { _type: 'post', title: 'First post, renamed', excerpt: 'Hello' } }] } })
    expect(version.ok(), await version.text()).toBe(true)

    await page.goto(studio(`/releases/${rel}`))
    const section = page.getByTestId('release-summary')
    await expect(section.getByTestId('release-summary-empty')).toBeVisible()
    await section.getByTestId('release-summary-draft').click()
    const text = section.getByTestId('release-summary-text')
    await expect(text).toHaveValue('This release renames the first post.', { timeout: 15_000 })
    expect(requests.some((r) => r.system.includes('summary of a content release') && r.user.includes('First post, renamed'))).toBe(true)
    await text.fill('This release renames the first post. Reviewed by the editor.')
    await section.getByTestId('release-summary-save').click()
    await expect(section.getByTestId('release-summary-stored')).toHaveText('This release renames the first post. Reviewed by the editor.')
    await expect(section).toContainText('Drafted with e2e-editor-1')
    const stored = await (await api.get(`/p/${PID}/v1/releases/production/${rel}`)).json()
    expect(stored.summary).toMatchObject({ text: 'This release renames the first post. Reviewed by the editor.', model: 'e2e-editor-1', unreadable: 0 })
  } finally {
    await api.dispose()
    await context.close()
  }
})
