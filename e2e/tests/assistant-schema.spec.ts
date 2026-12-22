// TES-456: the assistant proposes a schema change, desktop and 375 px. Like ai-assistant.spec.ts, the LLM is a tiny
// OpenAI-compatible streaming mock in the test process and this spec starts its own throwaway server. Flow: open a
// document, ask the assistant to add a Status field to Projects; the mock reads the type (get_schema) and calls
// propose_schema_change; the card shows the diff, the impact and the server's check; Apply saves it, and the type
// builder (Open in the type builder) shows the new field. An editor (no schema:write) gets the read-only card, sends it to
// All tasks, and an admin applies it in All tasks › AI proposals (TES-879: a tab of the Inbox). E2E_SHOTS_DIR saves screenshots of the card.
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
const DOC = 'website-relaunch'
const EDITOR = { email: 'editor@schema-ai.test', password: 'editor-password-1' }
const SHOTS = process.env.E2E_SHOTS_DIR

/** The mock model: read the type, propose the field, then answer. */
function mockReply(body: any): unknown[] {
  const tools = body.messages.filter((m: any) => m.role === 'tool').length
  const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-chat-1', choices: [{ index: 0, delta, finish_reason: finish }] })
  const usage = { choices: [], usage: { prompt_tokens: 900, completion_tokens: 40, cost: 0.0003 } }
  const call = (id: string, name: string, args: unknown) => chunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
  const asked = String(body.messages.filter((m: any) => m.role === 'user').at(-1)?.content ?? '')
  // TES-945: the fourth and fifth test: several turns in one conversation, so only the tool results after the last message count.
  const now = body.messages.slice(body.messages.findLastIndex((m: any) => m.role === 'user')).filter((m: any) => m.role === 'tool').length
  const propose = (summary: string, changes: unknown[]) => [call(`call_${uid('c')}`, 'propose_schema_change', { summary, changes }), usage]
  const say = (content: string) => [chunk({ content }, 'stop'), usage]
  if (/The person applied your schema change/.test(asked)) return say(/Sort projects by topic/.test(JSON.stringify(body.messages)) ? 'Done. **Topics** has 4 terms, and Projects has a Topics field.' : 'Done. Projects has a **Status** field.')
  if (/Sort projects by topic/.test(asked)) {
    return now ? say('I proposed a taxonomy. Click Apply to make it.') : propose('Sort projects by topic', [
      { op: 'add_field', type: 'project', field: { title: 'Topics', name: 'topics', kind: 'taxonomy', description: 'What the project is about', required: false, options: [], to: ['topic'] } },
      { op: 'add_taxonomy', type: 'topic', title: 'Topics', hierarchical: true, terms: [{ title: 'Design', children: [{ title: 'Branding' }, { title: 'Interfaces' }] }, { title: 'Engineering' }] },
    ])
  }
  if (/Add a Budget field/.test(asked)) {
    return now ? say('Projects has a **Budget** field now.') : propose('Keep the budget of each project', [
      { op: 'add_field', type: 'project', field: { title: 'Budget', name: 'budget', kind: 'number', description: 'In euros', required: false, options: [], to: [] } }])
  }
  if (/Drop the Client field/.test(asked)) {
    return now ? say('This hides stored values, so it waits for you.') : propose('Clients are kept elsewhere', [{ op: 'remove_field', type: 'project', path: 'client' }])
  }
  // The third test (the editor's conversation): a field the editor may not add themselves.
  if (/Add a Priority field/.test(asked)) {
    return tools === 0 ? [call('call_priority', 'propose_schema_change', { summary: 'Rank projects by priority', changes: [
      { op: 'add_field', type: 'project', field: { title: 'Priority', name: 'priority', kind: 'select', description: 'How urgent the project is', required: false, options: ['Low', 'High'], to: [] } },
    ] }), usage] : [chunk({ content: 'I proposed a Priority field with Low and High.' }, 'stop'), usage]
  }
  // The second test (a new conversation): a removal on a schema managed in code.
  if (/Remove the Client field/.test(asked)) {
    return tools === 0 ? [call('call_remove', 'propose_schema_change', { summary: 'Clients move to their own type', changes: [{ op: 'remove_field', type: 'project', path: 'client' }] }), usage]
      : [chunk({ content: 'I proposed removing the Client field.' }, 'stop'), usage]
  }
  if (tools === 0) return [chunk({ role: 'assistant', content: 'Let me look at Projects. ' }), call('call_schema', 'get_schema', { type: 'project' }), usage]
  if (tools === 1) return [call('call_propose', 'propose_schema_change', { summary: 'Track where each project stands', changes: [
    { op: 'add_field', type: 'project', field: { title: 'Status', name: 'status', kind: 'select', description: 'Where the project stands', required: false, options: ['Draft', 'Review', 'Done'], to: [] } },
  ] }), usage]
  return [chunk({ content: 'I proposed a **Status** field with Draft, Review and Done. Apply it when it looks right.' }, 'stop'), usage]
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      res.setHeader('content-type', 'text/event-stream')
      res.end(mockReply(body).map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('schema-ai-')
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
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@schema-ai.test', password: 'owner-password-1', projectName: 'Studio' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-chat-1' }], secrets: { main: { apiKey: 'sk-e2e-schema-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'project', type: 'document', title: 'Projects', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'client', type: 'string', title: 'Client' }] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true, roles: ['owner', 'admin', 'editor'] } }))
  await ok(api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: true, name: 'Ada' } }))
  await ok(api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: DOC, attributes: { _type: 'project', title: 'Website relaunch', client: 'Acme' } },
    { actionType: 'sanity.action.document.publish', publishedId: DOC },
    { actionType: 'sanity.action.document.create', publishedId: 'brand-refresh', attributes: { _type: 'project', title: 'Brand refresh' } },
  ] } }))
  // An editor: may use the assistant, may not change the schema.
  await ok(api.post('/v1/instance/users', { data: { email: EDITOR.email, name: 'Eddie Editor', password: EDITOR.password } }))
  await ok(api.post(`/v1/projects/${PID}/members`, { data: { email: EDITOR.email, role: 'editor' } }))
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

// One server per worker: the tests share it (the second one switches the schema owner), so they run in order.
test.describe.configure({ mode: 'serial' })

test('assistant schema change: the card shows the diff, the impact and the check; Apply adds the field; the type builder shows it', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  try {
    await page.goto(`/admin/p/${PID}/production/content/project/${DOC}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    await panel.getByTestId('assistant-input').fill('Add a Status field with Draft, Review and Done to Projects')
    await panel.getByTestId('assistant-input').press('Enter')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('I proposed a Status field')
    // The card: the diff grouped by type, the impact badges and the server's check; nothing saved yet.
    // In the panel, not in the last answer: after Apply the assistant answers again (TES-945).
    const card = panel.getByTestId('assistant-schema-proposal')
    await expect(card).toHaveAttribute('data-status', 'pending')
    await expect(card).toHaveAttribute('data-owner', 'live')
    const group = card.getByTestId('schema-proposal-type')
    await expect(group).toHaveAttribute('data-type', 'project')
    await expect(group).toContainText('Projects')
    const change = group.getByTestId('schema-proposal-change')
    await expect(change).toHaveAttribute('data-kind', 'field_added')
    await expect(change).toContainText('Projects › Status')
    await expect(change).toContainText('Select: Draft, Review, Done')
    await expect(card.getByTestId('schema-proposal-impact')).toContainText('2 documents affected')
    await expect(card.getByTestId('schema-proposal-impact')).toContainText('Check passed')
    await expect(group).toContainText('2 documents of this type')
    if (mobile) await noOverflow(page)
    if (SHOTS) await card.screenshot({ path: join(SHOTS, `card-${info.project.name}.png`) })
    // Keyboard: Apply is a focusable button.
    await card.getByTestId('proposal-apply').focus()
    await page.keyboard.press('Enter')
    await expect(card).toHaveAttribute('data-status', 'applied')
    await expect(page.getByText('Schema updated')).toBeVisible()
    if (SHOTS) await card.screenshot({ path: join(SHOTS, `applied-${info.project.name}.png`) })
    const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
    const schema = (await (await api.get(`/v1/projects/${PID}/schema`)).json())
    expect(schema.schema.types.find((t: any) => t.name === 'project').fields.map((f: any) => f.name)).toContain('status')
    await api.dispose()
    // Open in the type builder: the new field is there.
    await card.getByTestId('schema-proposal-open').click()
    await expect(page).toHaveURL(/\/schema\/project\?edit=1$/)
    const builder = page.getByTestId('type-builder')
    await expect(builder).toBeVisible()
    await expect(builder.locator('[data-testid="builder-field"][data-field="status"]')).toBeVisible()
    if (mobile) await noOverflow(page)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `builder-${info.project.name}.png`) })
  } finally {
    await context.close()
  }
})

test('a schema managed in code: the card shows the defineType code and the deploy command to copy; a removal is destructive; Dismiss', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, mobile)
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'code' } })).ok()).toBe(true)
  try {
    await page.goto(`/admin/p/${PID}/production/content/project/${DOC}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await panel.getByTestId('assistant-input').fill('Remove the Client field from Projects')
    await panel.getByTestId('assistant-input').press('Enter')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('I proposed removing the Client field')
    const card = answer.getByTestId('assistant-schema-proposal')
    await expect(card).toHaveAttribute('data-owner', 'code')
    await expect(card.getByTestId('schema-proposal-destructive')).toBeVisible()
    await expect(card.getByTestId('schema-proposal-change')).toHaveAttribute('data-kind', 'field_removed')
    await expect(card).toContainText('1 document holds a value')
    const code = card.getByTestId('schema-proposal-code')
    await expect(code).toContainText('defineType({')
    await expect(code).not.toContainText("name: 'client'")
    await expect(code.getByRole('button', { name: 'Copy code' })).toBeVisible()
    await expect(card.getByTestId('schema-proposal-command')).toContainText('npx separe schema deploy')
    await expect(card.getByTestId('proposal-apply')).toHaveCount(0)
    if (mobile) await noOverflow(page)
    if (SHOTS) await card.screenshot({ path: join(SHOTS, `code-${info.project.name}.png`) })
    await card.getByTestId('proposal-discard').click()
    await expect(card).toHaveAttribute('data-status', 'discarded')
    const schema = await (await api.get(`/v1/projects/${PID}/schema`)).json()
    expect(schema.schema.types.find((t: any) => t.name === 'project').fields.map((f: any) => f.name)).toContain('client')
  } finally {
    await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })
    await api.dispose()
    await context.close()
  }
})

test('an editor without schema:write sends the change for approval; an admin applies it in All tasks › AI proposals; the type builder shows the field', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const viewport = mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }
  const edCtx = await browser.newContext({ baseURL: url, viewport, isMobile: mobile, hasTouch: mobile, storageState: { cookies: [], origins: [] } })
  let admin: BrowserContext | null = null
  try {
    const login = await edCtx.request.post('/v1/auth/login', { data: EDITOR })
    expect(login.ok(), await login.text()).toBe(true)
    const ed = await edCtx.newPage()
    await ed.goto(`/admin/p/${PID}/production/content/project/${DOC}`)
    await expect(ed.getByTestId('editor-footer')).toBeVisible()
    await ed.locator(ASSISTANT_OPEN).click()
    const panel = ed.getByTestId('assistant-panel')
    await expect(panel).toBeVisible()
    await panel.getByTestId('assistant-input').fill('Add a Priority field with Low and High to Projects')
    await panel.getByTestId('assistant-input').press('Enter')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('I proposed a Priority field')
    // The read-only card: the diff, why the editor cannot apply it, no impact counts, no Apply.
    const card = answer.getByTestId('assistant-schema-proposal')
    await expect(card).toHaveAttribute('data-status', 'pending')
    await expect(card.getByTestId('schema-proposal-change')).toContainText('Projects › Priority')
    await expect(card.getByTestId('schema-proposal-readonly')).toContainText('You cannot apply this change.')
    await expect(card.getByTestId('schema-proposal-impact-hidden')).toBeVisible()
    await expect(card.getByTestId('proposal-apply')).toHaveCount(0)
    if (mobile) await noOverflow(ed)
    if (SHOTS) await card.screenshot({ path: join(SHOTS, `readonly-${info.project.name}.png`) })
    await card.getByRole('button', { name: 'Send for approval' }).click()
    await expect(card).toHaveAttribute('data-status', 'discarded')
    await expect(card.getByRole('status')).toContainText('Sent for approval')
    await expect(card.getByRole('link', { name: 'Open All tasks' })).toBeVisible()
    if (mobile) await noOverflow(ed)

    // The admin: All tasks › AI proposals shows the change with its impact; Apply saves it.
    ;({ context: admin } = await signedIn(browser, viewport, mobile))
    const page = await admin.newPage()
    await page.goto(`/admin/p/${PID}/production/inbox?tab=tasks&view=review`)
    await expect(page.getByTestId('agent-run-tasks')).toBeVisible()
    const task = page.getByTestId('ai-proposal-task').filter({ hasText: 'Projects › Priority' })
    await expect(task).toHaveAttribute('data-status', 'open')
    await expect(task).toContainText('Proposed by Eddie Editor')
    await expect(task.getByTestId('schema-proposal-impact')).toContainText('Check passed')
    await expect(task.getByTestId('schema-proposal-impact-hidden')).toHaveCount(0)
    if (mobile) await noOverflow(page)
    if (SHOTS) await task.screenshot({ path: join(SHOTS, `task-${info.project.name}.png`) })
    await task.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(page.getByText('Schema updated')).toBeVisible()
    await expect(task).toHaveCount(0)

    // The type builder shows the new field.
    await page.goto(`/admin/p/${PID}/production/schema/project?edit=1`)
    const builder = page.getByTestId('type-builder')
    await expect(builder).toBeVisible()
    await expect(builder.locator('[data-testid="builder-field"][data-field="priority"]')).toBeVisible()
    if (mobile) await noOverflow(page)
  } finally {
    await admin?.close()
    await edCtx.close()
  }
})

const openChat = async (page: Page) => {
  await page.goto(`/admin/p/${PID}/production/content/project/${DOC}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.locator(ASSISTANT_OPEN).click()
  const panel = page.getByTestId('assistant-panel')
  await expect(panel).toBeVisible()
  return { panel, ask: async (text: string) => { await panel.getByTestId('assistant-input').fill(text); await panel.getByTestId('assistant-input').press('Enter') } }
}
/** One picture in light and one in dark. */
async function shots(page: Page, name: string) {
  if (!SHOTS) return
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

test('a taxonomy with terms and the field that uses it: Apply makes both, the assistant goes on, Undo says what it would lose', async ({ browser }) => {
  const { context, page } = await signedIn(browser, { width: 1440, height: 900 }, false)
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const types = async () => (await (await api.get(`/v1/projects/${PID}/schema`)).json()).schema.types as { name: string; fields: { name: string }[] }[]
  try {
    const { panel, ask } = await openChat(page)
    await panel.getByTestId('assistant-new').click()
    await expect(panel.getByTestId('assistant-mode-picker')).toHaveAttribute('data-mode', 'ask')
    await ask('Sort projects by topic')
    const card = panel.getByTestId('assistant-schema-proposal')
    await expect(card).toHaveAttribute('data-status', 'pending')
    const words = card.getByTestId('schema-proposal-words')
    await expect(words).toContainText('Makes the taxonomy “Topics”; its terms nest. It starts with 4 terms: Design, Branding, Interfaces and Engineering.')
    await expect(words).toContainText('Adds “Topics” to “Projects”.')
    await expect(card.getByTestId('schema-proposal-terms')).toContainText('Branding')
    expect((await types()).map((t) => t.name)).not.toContain('topic')
    await shots(page, 'ask-card')
    await card.getByTestId('proposal-apply').click()
    await expect(card).toHaveAttribute('data-status', 'applied')
    await expect(card.getByTestId('schema-proposal-outcome')).toContainText('4 terms in Topics')
    // Nobody typed: the assistant finishes the task and reports.
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Topics has 4 terms')
    await expect(panel.getByTestId('assistant-user-message')).toHaveCount(1)
    await expect(page.getByText('Select topics…')).toBeAttached()
    await shots(page, 'applied-report')
    expect((await types()).map((t) => t.name)).toContain('topic')
    // A project uses the field: Undo lists what is lost, Cancel keeps the change.
    const term = (await (await api.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('*[_type=="topic"][0]._id')}`)).json()).result as string
    const edit = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
      { actionType: 'sanity.action.document.create', publishedId: 'with-topic', attributes: { _type: 'project', title: 'With a topic', topics: [{ _key: 'a', _type: 'reference', _ref: term }] } }] } })
    expect(edit.ok(), await edit.text()).toBe(true)
    await card.getByTestId('proposal-undo').click()
    const dialog = page.getByTestId('proposal-undo-dialog').or(page.getByRole('alertdialog'))
    await expect(dialog.first()).toContainText('The values of “Topics” in 1 document of “Projects” are no longer shown')
    await shots(page, 'undo-dialog')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(card).toHaveAttribute('data-status', 'applied')
    await card.getByTestId('proposal-undo').click()
    await page.getByTestId('proposal-undo-confirm').click()
    await expect(card).toHaveAttribute('data-status', 'undone')
    const after = await types()
    expect(after.map((t) => t.name)).not.toContain('topic')
    expect(after.find((t) => t.name === 'project')!.fields.map((f) => f.name)).not.toContain('topics')
    // The state is the server's: it is the same after a reload.
    await page.reload()
    await page.locator(`${ASSISTANT_OPEN}, [data-assistant-target]`).first().click().catch(() => {})
    await expect(page.getByTestId('assistant-schema-proposal')).toHaveAttribute('data-status', 'undone')
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('Do it: a safe change is made without a click, a removal still asks, and a new conversation starts with Ask', async ({ browser }) => {
  const { context, page } = await signedIn(browser, { width: 1440, height: 900 }, false)
  try {
    const { panel, ask } = await openChat(page)
    await panel.getByTestId('assistant-new').click()
    const picker = panel.getByTestId('assistant-mode-picker')
    await picker.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('assistant-mode-option')).toHaveCount(2)
    await shots(page, 'mode-menu')
    await page.locator('[data-testid="assistant-mode-option"][data-mode="do"]').click()
    await expect(picker).toHaveAttribute('data-mode', 'do')
    await ask('Add a Budget field to Projects')
    const made = panel.getByTestId('assistant-schema-proposal').first()
    await expect(made).toHaveAttribute('data-status', 'applied')
    await expect(made).toHaveAttribute('data-auto', 'true')
    await expect(made.getByRole('status')).toContainText('Ada applied it to the schema')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('Projects has a Budget field now')
    // The editor behind the chat shows the new field without a reload.
    await expect(page.locator('[data-field="budget"], [data-path="budget"]').or(page.getByLabel('Budget')).first()).toBeAttached()
    await ask('Drop the Client field from Projects')
    const asks = panel.getByTestId('assistant-schema-proposal').last()
    await expect(asks).toHaveAttribute('data-status', 'pending')
    await expect(asks.getByTestId('proposal-asks')).toHaveAttribute('data-reason', 'destructive')
    await expect(panel.getByTestId('assistant-answer').last()).toContainText('it waits for you')
    await expect(asks.getByTestId('proposal-discard')).toBeInViewport()
    await shots(page, 'do-it')
    await asks.getByTestId('proposal-discard').click()
    await expect(asks).toHaveAttribute('data-status', 'discarded')
    // The switch belongs to this conversation.
    await panel.getByTestId('assistant-new').click()
    await expect(picker).toHaveAttribute('data-mode', 'ask')
  } finally {
    await context.close()
  }
})
