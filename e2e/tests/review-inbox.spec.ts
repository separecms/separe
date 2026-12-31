// TES-771: the review inbox, All tasks › AI proposals (desktop; TES-879: a tab of the Inbox). The model is a tiny OpenAI-compatible mock in the test process,
// so the spec starts its own throwaway server with the AI and agents modules on. An agent with autonomy suggest proposes
// changes to two posts in one run; the inbox groups them under the run, shows the field diff (text and a reference as a
// chip with the person's name), and the keyboard moves the focus. The first proposal is applied in part (one field
// unticked) with an edited excerpt and another author picked in place of the proposed one (TES-843); the second is rejected with `R`, a reason and "Suggest this reason as an
// instruction", which then waits in the same inbox and is accepted. The API confirms what was written.
// TES-1014: the mock gives the author by the bare id. TES-1011: a run of its own proposes covers for a memo (a private type), a private
// brief (each brief chooses) and a post.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const TASK = 'Tighten the copy of the two posts'
const COVERS = 'Give the memo, the brief and the third post a cover'
let cover = ''

/** The mock model: one proposal per post, then a report. */
function reply(body: any): { content: string; toolCalls?: { id: string; name: string; arguments: string }[] } {
  const tools = (body.messages as { role: string }[]).filter((m) => m.role === 'tool').length
  if (JSON.stringify(body.messages).includes(COVERS)) {
    const id = ['m1', 'b1', 'p3'][tools]
    if (!id) return { content: 'I proposed three covers.' }
    return { content: '', toolCalls: [{ id: `call_${id}`, name: 'propose_edit', arguments: JSON.stringify({ documentId: id, summary: 'A cover', set: { cover: { _type: 'image', asset: { _type: 'reference', _ref: cover } } } }) }] }
  }
  if (tools === 0) return { content: '', toolCalls: [{ id: 'call_p1', name: 'propose_edit', arguments: JSON.stringify({ documentId: 'p1', summary: 'Sharper copy',
    set: { title: 'Hello, structured world', excerpt: 'A sharper excerpt', author: 'ada' } }) }] }
  if (tools === 1) return { content: '', toolCalls: [{ id: 'call_p2', name: 'propose_edit', arguments: JSON.stringify({ documentId: 'p2', summary: 'Title case', set: { title: 'A Second Post In Title Case' } }) }] }
  return { content: 'I proposed two changes.' }
}

test.beforeAll(async ({}, info) => {
  if (info.project.name === 'mobile') return
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      const r = reply(body)
      const usage = { prompt_tokens: 900, completion_tokens: 30, cost: 0.0003 }
      const calls = r.toolCalls?.map((c, i) => ({ index: i, id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }))
      if (body.stream) {
        const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-review-1', choices: [{ index: 0, delta, finish_reason: finish }] })
        const events = [chunk({ role: 'assistant', content: r.content }), ...(calls ? [chunk({ tool_calls: calls }, 'tool_calls')] : [chunk({}, 'stop')]), { choices: [], usage }]
        res.setHeader('content-type', 'text/event-stream')
        res.end(events.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ model: 'e2e-review-1', choices: [{ index: 0, message: { role: 'assistant', content: r.content, ...(calls ? { tool_calls: calls } : {}) }, finish_reason: calls ? 'tool_calls' : 'stop' }], usage }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('review-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the review server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const srv = JSON.parse(readFileSync(out, 'utf8'))
  url = srv.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: srv.setupToken, email: 'owner@review.test', password: 'owner-password-1', projectName: 'Review' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiOf()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/modules', { data: { modules: { ai: true, agents: true } } }))
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-review-1' }], secrets: { main: { apiKey: 'sk-e2e-review-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    { name: 'person', type: 'document', title: 'Person', fields: [{ name: 'name', type: 'string', title: 'Name' }] },
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' },
      { name: 'author', type: 'reference', title: 'Author', to: [{ type: 'person' }] }, { name: 'cover', type: 'image', title: 'Cover' }] },
    { name: 'memo', type: 'document', title: 'Memo', visibility: 'private', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'cover', type: 'image', title: 'Cover' }] },
    { name: 'brief', type: 'document', title: 'Brief', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'cover', type: 'image', title: 'Cover' }] },
  ] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [
    { createOrReplace: { _id: 'ada', _type: 'person', name: 'Ada Lovelace' } },
    { createOrReplace: { _id: 'grace', _type: 'person', name: 'Grace Hopper' } },
    { createOrReplace: { _id: 'p1', _type: 'post', title: 'Hello world', excerpt: 'Old excerpt' } },
    { createOrReplace: { _id: 'p2', _type: 'post', title: 'Second post' } },
    { createOrReplace: { _id: 'p3', _type: 'post', title: 'Third post' } },
    { createOrReplace: { _id: 'm1', _type: 'memo', title: 'Board memo' } },
    { createOrReplace: { _id: 'b1', _type: 'brief', _visibility: 'private', title: 'Launch brief' } },
  ] } }))
  await ok(api.post(`/v1/projects/${PID}/ai/agents`, { data: { name: 'Copy editor', slug: 'copy', role: 'editor', autonomy: 'suggest', enabled: true, scope: { types: { read: ['*', 'memo', 'brief'] } } } }))
  const run = await ok(api.post(`/v1/projects/${PID}/ai/runs`, { data: { agent: 'copy', task: TASK } }))
  const runId = (await run.json()).run.id
  await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/ai/runs/${runId}`)).json()).run?.status, { timeout: 30_000 }).toBe('succeeded')
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  if (mock) await new Promise<void>((r) => mock.close(() => r()))
})

const apiOf = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
const studio = (path: string) => `/admin/p/${PID}/production${path}`

test('review inbox: group by run, field diff, keyboard, apply some fields with an edit, reject with a reason that becomes an instruction', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  test.setTimeout(120_000)
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 } })
  await context.addCookies([{ name, value, url }])
  const page = await context.newPage()
  const api = await apiOf()
  try {
    // The old address with the tab's oldest name opens All tasks › AI proposals (TES-879); the run is one group with both proposals.
    await page.goto(studio('/tasks?tab=agents'))
    await expect(page).toHaveURL(/\/inbox\?tab=tasks&view=review$/)
    await expect(page.getByTestId('tasks-view')).toContainText('AI proposals')
    await expect(page.getByTestId('tasks-view')).toContainText('2')
    const group = page.getByTestId('review-group').filter({ hasText: TASK })
    await expect(group).toContainText('Copy editor')
    await expect(group.getByTestId('task-run-link')).toBeVisible()
    const p1 = group.getByTestId('ai-proposal-task').filter({ hasText: 'Hello world' })
    const p2 = group.getByTestId('ai-proposal-task').filter({ hasText: 'Second post' })
    await expect(p1).toBeVisible()
    await expect(p2).toBeVisible()
    await expect(page.getByTestId('review-keys')).toContainText('approve')

    // The diff: text in place, the author as a chip with the person's name.
    await expect(p1.getByTestId('field-diff-ref')).toContainText('Ada Lovelace')
    await expect(p1.getByTestId('field-diff').first()).toContainText('Hello, structured world')

    // The keyboard: the first item has the focus, J moves to the next, K back.
    const item = (title: string) => page.locator('[data-review-item]').filter({ has: page.getByTestId('ai-proposal-task').filter({ hasText: title }) })
    await expect(item('Hello world')).toHaveAttribute('data-focused', 'true')
    await page.keyboard.press('j')
    await expect(item('Second post')).toHaveAttribute('data-focused', 'true')
    await page.keyboard.press('k')
    await expect(item('Hello world')).toHaveAttribute('data-focused', 'true')

    // Apply some fields: untick the title, edit the excerpt (E), apply.
    await p1.getByRole('checkbox', { name: 'Apply Title' }).click()
    await expect(p1.getByTestId('ai-proposal-apply')).toHaveText('Apply 2 of 3')
    await expect(item('Hello world')).toHaveAttribute('data-focused', 'true')
    await page.keyboard.press('e')
    await p1.getByRole('textbox', { name: 'Edit Excerpt' }).fill('My own excerpt')
    // TES-843: the proposed author is a chip with Change: pick another person.
    await expect(p1.getByTestId('proposal-edit-refs')).toContainText('Ada Lovelace')
    await p1.getByRole('combobox', { name: 'Change Author' }).click()
    await page.getByTestId('document-picker-option').filter({ hasText: 'Grace Hopper' }).click()
    await expect(p1.getByTestId('proposal-edit-refs')).toContainText('Grace Hopper')
    await expect(p1.getByTestId('proposal-edit-refs')).not.toContainText('Ada Lovelace')
    await p1.getByTestId('ai-proposal-apply').click()
    await expect(page.getByText('Applied to the draft')).toBeVisible()
    await expect(p1).toHaveCount(0)
    const draft = (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.p1`)).json()).documents?.[0]
    expect(draft.title).toBe('Hello world')
    expect(draft.excerpt).toBe('My own excerpt')
    expect(draft.author?._ref).toBe('grace')

    // Reject the second with R, a reason and "Suggest this reason as an instruction".
    await expect(item('Second post')).toHaveAttribute('data-focused', 'true')
    await page.keyboard.press('r')
    const dialog = page.getByTestId('ai-call-decide-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('ai-call-comment').fill('Titles are in sentence case')
    await dialog.getByTestId('review-learn').click()
    await dialog.getByTestId('ai-call-decide-confirm').click()
    await expect(dialog).toBeHidden()
    await expect(p2).toHaveCount(0)

    // The reason waits as a proposed instruction for the agent; accept it with an edited text.
    const instr = page.getByTestId('ai-instruction-task')
    await expect(instr).toBeVisible({ timeout: 15_000 })
    await expect(instr).toContainText('For Copy editor')
    await expect(instr.getByTestId('ai-instruction-text')).toContainText('Titles are in sentence case')
    await instr.getByTestId('ai-instruction-edit').click()
    await instr.getByTestId('ai-instruction-body').fill('Write titles in sentence case.')
    await instr.getByTestId('ai-instruction-accept').click()
    await expect(page.getByText('Instruction accepted')).toBeVisible()
    await expect(page.getByTestId('agent-run-tasks-empty')).toBeVisible()

    // Closed: the rejected proposal shows its reason.
    await page.getByRole('radio', { name: 'All' }).click()
    await expect(page.getByTestId('ai-proposal-task').filter({ hasText: 'Second post' }).getByTestId('review-decision')).toContainText('Titles are in sentence case')
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('review inbox: the image picker of a proposed change says which files are public when the document is private', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  test.setTimeout(120_000)
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 720 } })
  await context.addCookies([{ name, value, url }])
  const page = await context.newPage()
  const api = await apiOf()
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const up = await api.post(`/p/${PID}/v1/assets/images/production?filename=cover.png`, { data: png, headers: { 'content-type': 'image/png' } })
    expect(up.status(), await up.text()).toBe(201)
    cover = (await up.json()).document._id
    const run = await api.post(`/v1/projects/${PID}/ai/runs`, { data: { agent: 'copy', task: COVERS } })
    expect(run.ok(), await run.text()).toBe(true)
    const runId = (await run.json()).run.id
    await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/ai/runs/${runId}`)).json()).run?.status, { timeout: 30_000 }).toBe('succeeded')
    await page.goto(studio('/inbox?tab=tasks&view=review'))
    const picker = async (title: string) => {
      const card = page.getByTestId('ai-proposal-task').filter({ hasText: title })
      await card.getByTestId('ai-proposal-edit').click()
      await card.getByTestId('proposal-edit-image').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('button', { name: /^Details of / }).first()).toBeAttached()
      return dialog
    }
    for (const title of ['Board memo', 'Launch brief']) {
      const dialog = await picker(title)
      await expect(dialog.getByTestId('picker-public-files')).toContainText('This document is private, but a public file stays public in it')
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
    }
    const post = await picker('Third post')
    await expect(post.getByTestId('picker-public-files')).toHaveCount(0)
  } finally {
    await api.dispose()
    await context.close()
  }
})
