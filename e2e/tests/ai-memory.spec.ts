// TES-551 (M4, M5): AI memory in the Studio, desktop and 375 px. Account › AI: add a preference (live character count,
// surfaces), edit it, turn it off, a save that looks like personal data (saved, with a warning), delete it with the
// confirm dialog; a proposal an agent made over MCP (personal agent token, propose_instruction level user) is reviewed,
// edited and accepted, another one rejected; "Download my AI data" saves the JSON. Thumbs on an assistant answer
// (helpful, then not helpful with a note, then taken back) and on the run page of a custom agent's background run, with
// "Turn into an eval case" (a link to the agent’s page, Settings › AI › Agents › <agent> ?fromRun=<run>). TES-551: an instance
// admin's read of your preferences shows in Account › AI with its reason. The LLM is a tiny OpenAI-compatible
// streaming mock in the test process, so this spec starts its own throwaway server (the seeded server's AI settings stay
// untouched).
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
const DOC = 'memory-post'

/** The mock model: one short streamed answer to anything. */
function mockReply(): unknown[] {
  const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'e2e-memory-1', choices: [{ index: 0, delta, finish_reason: finish }] })
  return [chunk({ role: 'assistant', content: 'Here is a short ' }), chunk({ content: 'answer.' }, 'stop'), { choices: [], usage: { prompt_tokens: 800, completion_tokens: 12, cost: 0.0002 } }]
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'text/event-stream')
      res.end(mockReply().map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('memory-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the AI memory server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@memory.test', password: 'owner-password-1', projectName: 'Memory' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiOf()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/modules', { data: { modules: { ai: true, agents: true } } }))
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-memory-1' }], secrets: { main: { apiKey: 'sk-e2e-memory-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.put(`/v1/projects/${PID}/ai/agents/assistant`, { data: { enabled: true, name: 'Ada' } }))
  // A custom agent: its background runs have an answer to rate and can become eval cases.
  await ok(api.post(`/v1/projects/${PID}/ai/agents`, { data: { enabled: true, name: 'Reporter', slug: 'reporter', role: 'viewer', tools: { toolsets: ['core'] } } }))
  await ok(api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: DOC, attributes: { _type: 'post', title: 'Memory' } },
    { actionType: 'sanity.action.document.publish', publishedId: DOC },
  ] } }))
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
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile, acceptDownloads: true })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const prefs = async (api: APIRequestContext) => (await (await api.get('/v1/auth/ai/instructions')).json()) as { instructions: { id: string; title: string; body: string; enabled: boolean; appliesTo: { surfaces?: string[] } }[]; proposals: { id: string; title: string }[] }

/** An agent proposes a preference for the person: MCP propose_instruction (level user) with a personal agent token. */
async function propose(secret: string, title: string, body: string, reason: string) {
  const agent = await request.newContext({ baseURL: url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
  const r = await agent.post(`/mcp?project=${PID}&toolsets=all`, {
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_instruction', arguments: { level: 'user', title, body, reason } } },
  })
  const result = (await r.json()).result
  await agent.dispose()
  expect(result?.isError, JSON.stringify(result)).toBe(false)
}

test('Account › AI: add, edit, turn off and delete a preference; accept and reject proposals; download the AI data', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const api = await apiOf()
  const { context, page } = await signedIn(browser, mobile)
  try {
    for (const i of (await prefs(api)).instructions) await api.delete(`/v1/auth/ai/instructions/${i.id}`)
    await page.goto('/admin/account/ai')
    await expect(page.getByTestId('account-page')).toBeVisible()
    await expect(page.getByTestId('ai-prefs-empty')).toBeVisible()
    await expect(page.getByTestId('ai-proposals-empty')).toBeVisible()
    await expect(page.getByText('Nothing an AI proposes applies until you accept it')).toBeVisible()
    await noOverflow(page)

    // Add: the live count, a surface; saved and listed.
    await page.getByTestId('ai-pref-add-first').click()
    const dialog = page.getByTestId('ai-pref-dialog')
    await expect(dialog.getByRole('heading', { name: 'New preference' })).toBeVisible()
    await dialog.getByTestId('ai-pref-title').fill('Short answers')
    await dialog.getByTestId('ai-pref-body-input').fill('Answer in two sentences at most.')
    await expect(dialog.getByTestId('ai-pref-count')).toHaveText('32 / 2,000')
    await dialog.getByTestId('ai-pref-surface-assistant').click()
    await expect(dialog.getByTestId('ai-pref-surface-assistant')).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog).toContainText('Only Assistant.')
    if (mobile) await noOverflow(page)
    await dialog.getByTestId('ai-pref-save').click()
    await expect(page.getByText('Preference added')).toBeVisible()
    await expect(dialog).toBeHidden()
    const row = page.getByTestId('ai-pref').filter({ hasText: 'Short answers' })
    await expect(row.getByTestId('ai-pref-surfaces')).toHaveText('Assistant')
    await expect(row.getByTestId('ai-pref-used')).toHaveText('Not used yet')
    await expect(page.getByTestId('instruction-budget')).toBeVisible()
    let saved = (await prefs(api)).instructions.find((i) => i.title === 'Short answers')!
    expect(saved.appliesTo.surfaces).toEqual(['assistant'])

    // Edit: a new text and an expiry.
    await row.getByTestId('ai-pref-edit').click()
    await expect(dialog.getByRole('heading', { name: 'Edit preference' })).toBeVisible()
    await dialog.getByTestId('ai-pref-body-input').fill('Answer in three sentences at most.')
    await dialog.getByTestId('ai-pref-expires').fill('2099-12-31')
    await dialog.getByTestId('ai-pref-save').click()
    await expect(page.getByText('Preference saved')).toBeVisible()
    await expect(row.getByTestId('ai-pref-body')).toHaveText('Answer in three sentences at most.')
    await expect(row.getByTestId('ai-pref-expiry')).toContainText('Until Dec 31, 2099')

    // Turn it off (the switch is labelled by the preference).
    await page.getByRole('switch', { name: 'Use “Short answers”' }).click()
    await expect(row).toHaveAttribute('data-enabled', 'false')
    saved = (await prefs(api)).instructions.find((i) => i.title === 'Short answers')!
    expect(saved.enabled).toBe(false)

    // A preference that looks like personal data is saved, with a warning.
    await page.getByTestId('ai-pref-add').click()
    await dialog.getByTestId('ai-pref-title').fill('Copy my editor')
    await dialog.getByTestId('ai-pref-body-input').fill('Copy editor.person@example.com on drafts.')
    await dialog.getByTestId('ai-pref-save').click()
    await expect(page.getByText('Saved, but check it')).toBeVisible()
    const warned = page.getByTestId('ai-pref').filter({ hasText: 'Copy my editor' })
    await expect(warned).toBeVisible()

    // Delete with the confirm dialog (no browser dialog).
    await warned.getByTestId('ai-pref-delete').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Preference deleted')).toBeVisible()
    await expect(warned).toHaveCount(0)
    expect((await prefs(api)).instructions.map((i) => i.title)).toEqual(['Short answers'])

    // Proposals: an agent proposes two preferences; one is edited and accepted, the other rejected.
    const token = await (await api.post('/v1/auth/agent-tokens', { data: { label: uid('Memory agent '), currentPassword: 'owner-password-1' } })).json() // TES-596: an instance-wide token asks for step-up
    await propose(token.secret, 'Answer in Slovak', 'Answer in Slovak, even when I write in English.', 'The person asked for Slovak twice.')
    await propose(token.secret, 'Use emoji', 'Add an emoji to every answer.', 'Guessing.')
    await page.reload()
    const proposals = page.getByTestId('ai-proposal')
    await expect(proposals).toHaveCount(2)
    const slovak = proposals.filter({ hasText: 'Answer in Slovak' })
    await expect(slovak.getByTestId('ai-proposal-reason')).toHaveText('Why: The person asked for Slovak twice.')
    await expect(slovak).toContainText('expires in')
    if (mobile) await noOverflow(page)
    await slovak.getByTestId('ai-proposal-accept').click()
    await expect(dialog.getByRole('heading', { name: 'Accept this proposal' })).toBeVisible()
    await expect(dialog.getByTestId('ai-pref-title')).toHaveValue('Answer in Slovak')
    await dialog.getByTestId('ai-pref-title').fill('Slovak answers')
    await dialog.getByTestId('ai-pref-save').click()
    await expect(page.getByText('Proposal accepted')).toBeVisible()
    await expect(page.getByTestId('ai-pref').filter({ hasText: 'Slovak answers' })).toBeVisible()
    await proposals.filter({ hasText: 'Use emoji' }).getByTestId('ai-proposal-reject').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reject' }).click()
    await expect(page.getByText('Proposal rejected')).toBeVisible()
    await expect(page.getByTestId('ai-proposals-empty')).toBeVisible()
    const after = await prefs(api)
    expect(after.proposals).toEqual([])
    expect(after.instructions.map((i) => i.title).sort()).toEqual(['Short answers', 'Slovak answers'])
    await api.delete(`/v1/auth/agent-tokens/${token.token.id}`)

    // Download my AI data: a JSON file with the preferences.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('ai-export').click()])
    expect(download.suggestedFilename()).toBe('separe-ai-data.json')
    const data = JSON.parse(readFileSync(await download.path(), 'utf8'))
    expect(data.preferences.map((p: { title: string }) => p.title).sort()).toEqual(['Short answers', 'Slovak answers'])
    if (mobile) await noOverflow(page)
    await page.screenshot({ path: info.outputPath('account-ai.png'), fullPage: true }) // for the visual pass
  } finally {
    await context.close()
    await api.dispose()
  }
})

// TES-551 (design §7.2): a read of your preferences by an instance admin shows in Account › AI with its reason.
test('Account › AI: reads of your preferences by an instance admin, with their reasons', async ({ browser }) => {
  const api = await apiOf()
  const { context, page } = await signedIn(browser, false)
  try {
    const me = (await (await api.get('/v1/auth/me')).json()).user.id as string
    const read = await api.get(`/v1/instance/users/${me}/ai/preferences`, { params: { reason: 'Checking the support ticket 42' } })
    expect(read.ok(), await read.text()).toBe(true)
    await page.goto('/admin/account/ai')
    const reads = page.getByTestId('ai-pref-reads')
    await expect(page.getByRole('heading', { name: 'Read by an instance admin' })).toBeVisible()
    await expect(reads.getByTestId('ai-pref-read').first()).toBeVisible()
    await expect(reads.getByTestId('ai-pref-read-reason').first()).toHaveText('Checking the support ticket 42')
    await noOverflow(page)
  } finally { await context.close(); await api.dispose() }
})

test('thumbs on an assistant answer and on its run page', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the assistant panel at 375 px is covered by ai-assistant.spec.ts')
  const api = await apiOf()
  const { context, page } = await signedIn(browser, false)
  try {
    await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.locator(ASSISTANT_OPEN).click()
    const panel = page.getByTestId('assistant-panel')
    await panel.getByTestId('assistant-input').fill('Say something short')
    await panel.getByTestId('assistant-input').press('Enter')
    const answer = panel.getByTestId('assistant-answer').last()
    await expect(answer).toContainText('Here is a short answer.')
    const thumbs = answer.getByTestId('answer-feedback')
    await expect(thumbs).toHaveAttribute('data-rating', 'none')

    // Helpful, then not helpful with a note.
    await thumbs.getByRole('button', { name: 'Helpful', exact: true }).click()
    await expect(thumbs).toHaveAttribute('data-rating', 'up')
    await expect(thumbs.getByRole('button', { name: 'Helpful', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await thumbs.getByRole('button', { name: 'Not helpful', exact: true }).click()
    await expect(thumbs).toHaveAttribute('data-rating', 'down')
    const pop = page.getByTestId('answer-feedback-popover')
    await expect(pop).toBeVisible()
    await pop.getByTestId('answer-feedback-note').fill('Too short for my question.')
    await pop.getByTestId('answer-feedback-send').click()
    await expect(page.getByText('Thanks for the feedback')).toBeVisible()
    await expect(pop).toBeHidden()

    const conv = (await (await api.get(`/p/${PID}/v1/ai/assistant/conversations`)).json()).conversations[0]
    const mine = (await (await api.get(`/v1/projects/${PID}/ai/feedback`, { params: { thread: conv.id } })).json()).feedback
    expect(mine).toEqual([expect.objectContaining({ rating: 'down', comment: 'Too short for my question.' })])

    // A reload shows the stored rating; clicking the pressed thumb takes it back.
    await page.reload()
    const again = page.getByTestId('assistant-panel').getByTestId('assistant-answer').last().getByTestId('answer-feedback')
    await expect(again).toHaveAttribute('data-rating', 'down')
    await again.getByRole('button', { name: 'Not helpful', exact: true }).click()
    await expect(again).toHaveAttribute('data-rating', 'none')
    expect((await (await api.get(`/v1/projects/${PID}/ai/feedback`, { params: { thread: conv.id } })).json()).feedback).toEqual([])

    // TES-551: Details under the answer opens its run; your own assistant turn becomes an eval case of the assistant.
    const msgs = (await (await api.get(`/p/${PID}/v1/ai/assistant/conversations/${conv.id}`)).json()).messages as { role: string; runId?: string }[]
    const turnRun = msgs.find((m) => m.role === 'assistant' && m.runId)!.runId!
    const last = page.getByTestId('assistant-panel').getByTestId('assistant-answer').last()
    await last.getByTestId('assistant-steps').click()
    await expect(last.getByTestId('assistant-run-open')).toHaveAttribute('href', `/admin/p/${PID}/production/settings/ai/calls/${turnRun}`)
    await page.getByTestId('assistant-close').click() // the panel stays open across pages otherwise
    await page.goto(`/admin/p/${PID}/production/settings/ai/calls/${turnRun}`)
    await expect(page.getByTestId('run-page')).toHaveAttribute('data-state', 'ready')
    await expect(page.getByTestId('run-to-eval')).toHaveAttribute('href', `/admin/p/${PID}/production/settings/ai/agents?fromRun=${turnRun}`)
    await page.getByTestId('run-to-eval').click()
    const sheet = page.getByTestId('eval-case-sheet')
    await expect(sheet).toHaveAttribute('data-case', 'new')
    await expect(sheet.getByTestId('eval-case-task')).toHaveValue('Say something short')
    await expect(sheet.locator('[data-testid="eval-check"][data-kind="no_writes"]')).toHaveCount(1)

    // A background run of the custom agent: thumbs on its answer, and "Turn into an eval case" for the admin.
    const started = await api.post(`/v1/projects/${PID}/ai/runs`, { data: { agent: 'reporter', task: 'Report on the posts' } })
    expect(started.status(), await started.text()).toBe(202)
    const runId = (await started.json()).run.id as string
    await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/ai/runs/${runId}`)).json()).run.status, { timeout: 20_000 }).toBe('succeeded')
    await page.goto(`/admin/p/${PID}/production/settings/ai/calls/${runId}`)
    await expect(page.getByTestId('run-answer')).toContainText('Here is a short answer.')
    await page.getByTestId('run-more').click() // TES-853: a background run keeps Open agent and the eval case in ⋯
    await expect(page.getByTestId('run-to-eval')).toHaveAttribute('href', `/admin/p/${PID}/production/settings/ai/agents/reporter?fromRun=${runId}`)
    await page.keyboard.press('Escape')
    const runThumbs = page.getByTestId('run-page').getByTestId('answer-feedback')
    await runThumbs.getByRole('button', { name: 'Helpful', exact: true }).click()
    await expect(runThumbs).toHaveAttribute('data-rating', 'up')
    const all = (await (await api.get(`/v1/projects/${PID}/ai/feedback`)).json()).feedback as { runId: string | null; messageId: string | null; rating: string }[]
    expect(all.find((f) => f.runId === runId && !f.messageId)?.rating).toBe('up')
  } finally {
    await context.close()
    await api.dispose()
  }
})
