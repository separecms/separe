// TES-517 (C5), TES-551 (W-G2): saved AI actions ("Actions") in the editor's ✨ menus (they were the AI Assist plugin,
// then "saved instructions"), desktop and 375 px. The LLM is a tiny OpenAI-compatible mock in the test process that
// fills every requested property, so this spec starts its own throwaway server (the seeded server's Server admin › AI stays
// untouched for the other specs). Flow: the core ✨ items (Shorten) review and accept into the draft, excluded fields
// have no ✨; "Save an action…" opens the Actions dialog, a shared action with a placeholder and a named instruction
// ({{instruction:<slug>}}) is written there, shows in the field's ✨ menu, runs and is accepted; the document menu offers
// saving a document action. Settings › AI › Instructions lists the project's instructions, the assistant's persona is
// edited from its agent card, and the actions agent's switch stops the AI actions (ai_agent_disabled) until it is on again.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const requests: any[] = []

/** The mock model: every property of the requested JSON schema gets "AI suggestion for <key>". */
function answer(body: any) {
  const props = body?.response_format?.json_schema?.schema?.properties ?? {}
  const out = Object.fromEntries(Object.entries(props).map(([k, s]: [string, any]) => [k, s?.type === 'number' ? 1 : s?.type === 'boolean' ? true : `AI suggestion for ${k}`]))
  return { model: 'e2e-instr-1', choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 30 } }
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      requests.push(body)
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(answer(body)))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('instructions-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the instructions server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@instructions.test', password: 'owner-password-1', projectName: 'Instructions' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-instr-1' }], secrets: { main: { apiKey: 'sk-e2e-instructions-0123456789' } } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'excerpt', type: 'text', title: 'Excerpt' },
    { name: 'internal', type: 'string', title: 'Internal note', options: { aiAssist: { exclude: true } } },
  ] }] } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.post(`/v1/projects/${PID}/ai/instructions`, { data: { slug: 'brand-voice', title: 'Brand voice', activation: 'on_request', description: 'How we sound', body: 'Friendly and plain.' } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  await new Promise<void>((r) => mock.close(() => r()))
})

async function signedIn(browser: Browser, viewport: { width: number; height: number }, isMobile: boolean): Promise<{ context: BrowserContext; page: Page; api: APIRequestContext }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport, isMobile, hasTouch: isMobile })
  await context.addCookies([{ name, value, url }])
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  return { context, page: await context.newPage(), api }
}
async function post(api: APIRequestContext) {
  const id = uid('post-')
  const a = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: 'Hello from the e2e', excerpt: 'Old excerpt', internal: 'keep out' } }] } })
  expect(a.ok(), await a.text()).toBe(true)
  return id
}
const draftOf = async (api: APIRequestContext, id: string) => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents[0]
const noScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)

for (const [label, viewport, isMobile] of [['desktop', { width: 1280, height: 900 }, false], ['375 px', { width: 375, height: 812 }, true]] as const) {
  test(`✨ menus and saved instructions (${label})`, async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'one throwaway server; both widths from the desktop project')
    test.setTimeout(120_000)
    const { context, page, api } = await signedIn(browser, viewport, isMobile)
    try {
      const id = await post(api)
      await page.goto(`/admin/p/${PID}/production/content/post/${id}`)
      await expect(page.getByTestId('editor-footer')).toBeVisible()
      await expect(page.getByRole('button', { name: 'AI assist for Internal note' })).toHaveCount(0) // options.aiAssist.exclude

      // A core ✨ item: review the diff, accept into the draft.
      await page.getByRole('button', { name: 'AI assist for Title' }).click()
      await page.getByRole('menuitem', { name: 'Shorten' }).click()
      const dialog = page.getByRole('dialog', { name: 'Shorten Title' })
      await expect(dialog.getByTestId('proposal-change').getByTestId('field-diff')).toBeVisible() // TES-815: the shared FieldDiff
      expect(await noScroll(page)).toBe(true)
      await dialog.getByRole('button', { name: /Accept/ }).click()
      await expect(dialog).toBeHidden()
      await expect.poll(async () => (await draftOf(api, id))?.title).toBe('AI suggestion for title')

      // Save an action from the Excerpt field's ✨ menu: a shared one with a placeholder and a named instruction.
      await page.getByRole('button', { name: 'AI assist for Excerpt' }).click()
      await expect(page.getByTestId('ai-actions-manage')).toHaveText('Save an action…')
      await page.getByTestId('ai-actions-manage').click()
      const manager = page.getByTestId('ai-actions')
      await expect(manager.getByRole('heading', { name: 'Actions' })).toBeVisible()
      await expect(manager.getByText('No actions yet')).toBeVisible()
      await expect(manager.getByRole('combobox', { name: 'Action for' })).toContainText('Excerpt')
      expect(await noScroll(page)).toBe(true)
      await manager.getByTestId('ai-action-new').click()
      const title = `Teaser ${label}`
      await manager.getByLabel('Name').fill(title)
      await manager.getByLabel('Prompt', { exact: true }).fill('Write a two-sentence teaser about ')
      await manager.getByRole('button', { name: 'Insert a placeholder' }).click()
      await page.getByRole('button', { name: /^Title\s*\{\{field:title\}\}/ }).click()
      await expect(manager.getByLabel('Prompt', { exact: true })).toHaveValue('Write a two-sentence teaser about {{field:title}}')
      await manager.getByRole('button', { name: 'Insert a placeholder' }).click()
      await page.getByRole('button', { name: /^Brand voice\s*\{\{instruction:brand-voice\}\}/ }).click()
      await manager.getByRole('switch', { name: 'Visible to everyone in the project' }).click()
      await expect(manager.getByRole('button', { name: 'Create' })).toBeVisible()
      await manager.getByTestId('ai-action-save').click()
      await expect(manager.getByText(title)).toBeVisible()
      await expect(manager.getByText('Shared').first()).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(manager).toBeHidden()

      // It is in the field's ✨ menu now: run it and accept.
      await page.getByRole('button', { name: 'AI assist for Excerpt' }).click()
      await page.getByRole('menuitem', { name: title }).click()
      const run = page.getByRole('dialog', { name: title })
      await expect(run.getByTestId('proposal-change').getByTestId('field-diff')).toBeVisible()
      await run.getByRole('button', { name: /Accept/ }).click()
      await expect(run).toBeHidden()
      await expect.poll(async () => (await draftOf(api, id))?.excerpt).toBe('AI suggestion for excerpt')
      const list = await (await api.get(`/v1/projects/${PID}/ai/actions?type=post&path=excerpt`)).json()
      expect(list.actions.find((i: { title: string }) => i.title === title).prompt).toContain('{{instruction:brand-voice}}')
      const sent = JSON.stringify(requests.at(-1))
      expect(sent).toContain('Friendly and plain.') // the named instruction went to the model with the task's instructions

      // The field menu now manages its actions; the document ✨ menu offers saving a document action.
      await page.getByRole('button', { name: 'AI assist for Excerpt' }).click()
      await expect(page.getByTestId('ai-actions-manage')).toHaveText('Manage actions…')
      await page.keyboard.press('Escape')
      await page.getByTestId('editor-ai-menu').click()
      const menu = page.getByRole('menu')
      await expect(menu.getByText('Results go to the draft for review')).toBeVisible()
      await expect(menu.getByTestId('ai-actions-manage')).toHaveText('Save an action…')
      await page.keyboard.press('Escape')
    } finally {
      // Both widths share one server: remove this run's instructions so the next one starts from "No instructions yet".
      const left = (await (await api.get(`/v1/projects/${PID}/ai/actions?type=post&path=excerpt`)).json()).actions ?? []
      for (const i of left as { id: string }[]) await api.delete(`/v1/projects/${PID}/ai/actions/${i.id}`)
      await context.close(); await api.dispose()
    }
  })
}

test('Settings › AI: Instructions lists the project\'s; a rule from the actions agent\'s card; its switch (desktop and 375 px)', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'one throwaway server; both widths from the desktop project')
  test.setTimeout(120_000)
  for (const [viewport, isMobile] of [[{ width: 1280, height: 900 }, false], [{ width: 375, height: 812 }, true]] as const) {
    const { context, page, api } = await signedIn(browser, viewport, isMobile)
    try {
      // From the Settings tab to the Instructions tab, which lists Brand voice.
      await page.goto(`/admin/p/${PID}/production/settings/ai`)
      await page.getByRole('tab', { name: 'Instructions' }).click()
      await expect(page.locator('[data-testid="instruction-row"][data-slug="brand-voice"]')).toBeVisible()
      expect(await noScroll(page)).toBe(true)

      // TES-966: the assistant has a name and a link to its personas, and no button for an instruction of its own.
      await page.goto(`/admin/p/${PID}/production/settings/ai/agents`)
      const assistant = page.locator('[data-testid="agent-card"][data-agent="assistant"]')
      await expect(assistant.getByTestId('agent-name')).toBeVisible()
      await expect(assistant.getByTestId('agent-add-instruction')).toHaveCount(0)
      await expect(assistant.getByTestId('agent-voice').getByRole('link', { name: 'persona' })).toHaveAttribute('href', /settings\/ai\/personas$/)

      // An instruction of the actions agent, added from its card; its name is fixed.
      const actionsCard = page.locator('[data-testid="agent-card"][data-agent="actions"]')
      await expect(actionsCard.getByTestId('agent-name')).toHaveCount(0)
      const rule = `Write for the e2e helper (${viewport.width}).`
      const ruleOf = async () => ((await (await api.get(`/v1/projects/${PID}/ai/instructions?agent=actions`)).json()).instructions as { slug: string; body: string }[]).find((i) => i.slug === 'e2e-rule')
      const sheet = page.getByTestId('instruction-sheet')
      if (await ruleOf()) await actionsCard.locator('[data-testid="agent-instruction"][data-slug="e2e-rule"]').click()
      else { await actionsCard.getByTestId('agent-add-instruction').click(); await sheet.getByTestId('instruction-title').fill('E2E rule') }
      await sheet.getByTestId('instruction-body').fill(rule)
      await expect(sheet.getByTestId('instruction-effect')).toHaveAttribute('data-state', 'ok')
      expect(await noScroll(page)).toBe(true)
      await sheet.getByTestId('instruction-save').click()
      await expect(sheet).toBeHidden()
      await expect.poll(async () => (await ruleOf())?.body).toBe(rule)
      await expect(actionsCard.locator('[data-testid="agent-instruction"][data-slug="e2e-rule"]')).toBeVisible()

      // The actions agent's switch: off (asked first, saying what it stops), the AI actions refuse; on again.
      const actions = page.locator('[data-testid="agent-card"][data-agent="actions"]')
      await actions.getByTestId('agent-enabled').click()
      const ask = page.getByRole('alertdialog')
      await expect(ask).toContainText('ai_agent_disabled')
      await ask.getByRole('button', { name: 'Turn off' }).click()
      await expect(actions).toHaveAttribute('data-enabled', 'false')
      await expect(actions.getByTestId('agent-off-note')).toBeVisible()
      const id = await post(api)
      const refused = await api.post(`/p/${PID}/v1/agent/action/production`, { data: { action: 'summarize', documentId: id, dryRun: true } })
      expect(refused.status()).toBe(403)
      expect((await refused.json()).error.code).toBe('ai_agent_disabled')
      expect(await noScroll(page)).toBe(true)
      // The Studio offers no AI action while it is off: no ✨ on fields, one quiet line in the document menu, the bulk
      // Run AI action… disabled with the reason, and Settings › API › Connections says so (TES-551 review).
      await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/agent/status`)).json()).actionsAgent.enabled).toBe(false)
      await page.goto(`/admin/p/${PID}/production/content/post/${id}`)
      await expect(page.getByTestId('editor-footer')).toBeVisible()
      await expect(page.getByRole('button', { name: 'AI assist for Title' })).toHaveCount(0)
      await page.getByTestId('editor-ai-menu').click()
      await expect(page.getByTestId('editor-ai-off')).toHaveText('AI actions are off for this project. A project admin turns them on in Settings › AI › Agents.')
      await expect(page.getByRole('menuitem', { name: 'Fill empty fields' })).toHaveCount(0)
      await expect(page.getByTestId('ai-actions-manage')).toHaveCount(0)
      expect(await noScroll(page)).toBe(true)
      await page.keyboard.press('Escape')
      await page.goto(`/admin/p/${PID}/production/content/post`)
      // TES-822: the type's list opens wide; its table selects with the row checkboxes (the phone keeps the pane's menu).
      const bar = page.getByTestId('doc-selection-bar')
      if (isMobile) {
        await page.getByTestId('list-menu').click()
        await page.getByRole('menuitem', { name: 'Select documents…' }).click()
        await page.getByTestId('doc-list').getByRole('checkbox').first().click()
      } else {
        await page.getByTestId('view-table').getByTestId('view-row').first().hover()
        await page.getByTestId('view-table').getByTestId('select-row').first().click()
      }
      await bar.getByTestId('bulk-actions').click()
      await expect(page.getByTestId('bulk-runAction')).toBeDisabled()
      await expect(page.getByTestId('bulk-actions-off')).toBeVisible()
      await page.keyboard.press('Escape')
      await page.goto(`/admin/p/${PID}/production/settings/api/connections`)
      await expect(page.getByTestId('ai-assist-actions-off')).toBeVisible()
      await page.goto(`/admin/p/${PID}/production/settings/ai/agents`)
      await actions.getByTestId('agent-enabled').click()
      await expect(actions).toHaveAttribute('data-enabled', 'true')
      await page.goto(`/admin/p/${PID}/production/content/post/${id}`)
      await expect(page.getByRole('button', { name: 'AI assist for Title' })).toBeVisible()
      expect((await api.post(`/p/${PID}/v1/agent/action/production`, { data: { action: 'summarize', documentId: id, dryRun: true } })).ok()).toBe(true)
    } finally {
      await api.put(`/v1/projects/${PID}/ai/agents/actions`, { data: { enabled: true } })
      await context.close(); await api.dispose()
    }
  }
})
