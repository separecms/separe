// TES-1012: Settings › API › MCP servers (desktop). Make a server from an example, show only some documents of a type and
// see how many, make a token, call the server with it as a program would, turn it off and see the call
// refused. The tabs of a server and their one form. Two people editing. The consent screen of an app that connects to one server.
import { createHash, randomBytes } from 'node:crypto'
import type { APIRequestContext, Page } from '@playwright/test'
import { request } from '@playwright/test'
import { test, expect, uid, studio, seeded, PID } from '../support/fixtures.ts'

test.beforeEach(({}, info) => { test.skip(info.project.name === 'mobile', 'the Studio is desktop first') })
test.use({ viewport: { width: 1280, height: 900 } })

const S = `/v1/projects/${PID}/mcp-servers`
const made: string[] = []
test.afterAll(async () => {
  const { adminApi } = await import('../support/fixtures.ts')
  const api = await adminApi()
  for (const id of made) await api.delete(`${S}/${id}`)
  await api.dispose()
})
const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
/** A server over the API: what a test starts from. */
async function server(api: APIRequestContext, definition: Record<string, unknown>, title = uid('Server ')) {
  const r = await api.post(S, { data: { title, definition } })
  expect(r.status(), await r.text()).toBe(201)
  const s = (await r.json()).server as { id: string; url: string; title: string; revision: number }
  made.push(s.id)
  return s
}
/** A call as a program makes it: no session, only the token. */
async function call(url: string, token: string, method: string, params?: unknown) {
  const anyone = await request.newContext()
  try { const r = await anyone.post(url, { headers: { authorization: `Bearer ${token}` }, data: { jsonrpc: '2.0', id: 1, method, params } }); return { status: r.status(), body: await r.json() } } finally { await anyone.dispose() }
}

test('a server from an example: some documents of a type, a token, a call, off', async ({ page, context }) => {
  const title = uid('Website assistant ')
  await page.goto(studio('/settings/api/mcp-servers'))
  await expect(page.getByRole('heading', { name: 'MCP servers', level: 1 })).toBeVisible()
  await expect(page.getByTestId('mcp-global')).toContainText(`${seeded.url}/mcp`)
  await page.getByTestId('mcp-server-new').first().click()
  await page.getByTestId('mcp-preset-website').click()
  await expect(page.getByTestId('mcp-server-title')).toHaveValue('Website assistant')
  await page.getByTestId('mcp-server-title').fill(title)

  // The example takes what has a page on the website. Its rows say what they show; one opens for the rest.
  await expect(page.locator('[data-testid="mcp-server-type"][data-type="menu"]')).toHaveCount(0)
  const post = page.locator('[data-testid="mcp-server-type"][data-type="post"]')
  const row = post.locator('button[aria-expanded]'), count = post.getByTestId('mcp-server-count')
  await expect(count).toHaveText(/^\d+ of \d+, private ones left out$/)
  const before = Number((await count.innerText()).match(/\d+/)![0])
  await row.focus()
  await page.keyboard.press('Enter')
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await expect(post.getByTestId('mcp-server-samples')).toContainText('For example “')
  // Only the posts of one category. A condition that is not finished is never saved as "every document".
  await post.getByTestId('mcp-server-type-some').click()
  await page.getByTestId('mcp-server-save').click()
  await expect(post).toContainText('Finish the condition')
  await post.getByTestId('write-limit-field').click()
  await page.getByRole('option', { name: 'Primary category' }).click()
  await post.getByText('Pick a document').click()
  await page.getByRole('option', { name: 'Development' }).click()
  await expect(count).toHaveText(/^\d+ of \d+: Primary category is Development$/)
  const shown = Number((await count.innerText()).match(/\d+/)![0])
  expect(shown).toBeGreaterThan(0); expect(shown).toBeLessThan(before)
  expect(await noHorizontalScroll(page)).toBe(true)
  await page.getByTestId('mcp-server-save').click()

  // Created: Connect is the first tab.
  await expect(page).toHaveURL(/\/mcp-servers\/mcs_\w+$/)
  made.push(page.url().split('/').at(-1)!)
  const url = await page.getByTestId('mcp-server-url').inputValue()
  await expect(page.getByTestId('mcp-server-usage')).toHaveText('Not used yet.')
  await expect(page.getByTestId('connect-clients')).toContainText(`claude mcp add --transport http ${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')} ${url}`)
  await page.getByTestId('mcp-token-new').click()
  const form = page.getByTestId('mcp-token-form')
  await expect(form.getByTestId('mcp-token-create')).toBeDisabled()
  await form.getByLabel('Name').fill('Chat on the website')
  await expect(form.getByLabel('Works for')).toHaveValue('90')
  await expect(form.getByRole('radio', { name: /Only reads/ })).toBeChecked()
  await form.getByTestId('mcp-token-create').click()

  // The secret once, with Copy in focus; each client's setup shows it shortened and copies all of it.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const dialog = page.getByRole('dialog', { name: 'Token created' }), secret = dialog.getByTestId('mcp-token-secret')
  const token = await secret.getByRole('textbox').inputValue()
  expect(token).toMatch(/^tsm_/)
  await expect(secret.getByRole('button', { name: 'Copy' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(secret.getByRole('button', { name: 'Copied' })).toBeVisible()
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  expect(await clipboard()).toBe(token)
  await expect(dialog).not.toContainText(token)
  await expect.poll(async () => (await dialog.boundingBox())!.width, 'the dialog grows to its second step').toBe(640)
  const height = (await dialog.boundingBox())!.height
  for (const client of ['cursor', 'codex', 'other', 'claude']) {
    await dialog.locator(`[data-client="${client}"]`).click()
    const block = dialog.getByTestId(`connect-client-${client}`)
    await expect(block.locator('pre')).toContainText(`${token.slice(0, 8)}…${token.slice(-6)}`)
    await block.getByRole('button', { name: 'Copy' }).click()
    await expect.poll(clipboard).toContain(`Bearer ${token}`)
    expect((await dialog.boundingBox())!.height, client).toBe(height)
  }
  expect(await clipboard()).toContain(`${url} --header "Authorization: Bearer ${token}"`)
  await page.getByTestId('mcp-token-done').click()
  await expect(page.getByTestId('mcp-token-row')).toContainText('Chat on the website')

  const answer = await call(url, token, 'tools/call', { name: 'query', arguments: { query: 'count(*[_type == "post"])' } })
  expect(answer.body.result.structuredContent.result, JSON.stringify(answer.body)).toBe(shown)
  const tools = (await call(url, token, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name)
  expect(tools).toContain('search_documents'); expect(tools).not.toContain('create_document')

  // Off acts at once, with nothing to save; the list says so.
  await page.getByTestId('mcp-server-switch').click()
  await expect(page.getByTestId('mcp-server-switch')).not.toBeChecked()
  expect((await call(url, token, 'tools/list')).status).toBe(404)
  await page.reload()
  await expect(page.getByTestId('mcp-server-usage')).toContainText('1 call in the last 7 days')
  await page.getByTestId('mcp-server-back').click()
  const listed = page.getByTestId('mcp-server-row').filter({ hasText: title })
  await expect(listed).toContainText('Off'); await expect(listed).toContainText('Reads published')
  await listed.getByRole('button', { name: `Actions for ${title}` }).click()
  await page.getByTestId('mcp-server-row-toggle').click()
  await expect(listed.getByTestId('mcp-server-state')).toHaveText('On')
  expect((await call(url, token, 'tools/list')).status).toBe(200)
})

test('tabs: the edits of one stay while another is open, a tab with something to fix says so, saving opens it', async ({ page, api }) => {
  const s = await server(api, { types: { author: {} } })
  const tab = (name: string) => page.getByTestId(`mcp-server-tab-${name}`)
  await page.goto(studio(`/settings/api/mcp-servers/${s.id}`))
  await expect(tab('connect')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('mcp-server-savebar')).toHaveCount(0)
  await tab('about').click()
  await expect(page).toHaveURL(new RegExp(`${s.id}/about$`))
  await page.getByTestId('mcp-server-title').fill('')
  await tab('abilities').click()
  await page.getByTestId('mcp-server-access').getByRole('radio', { name: /Write drafts/ }).click()
  await expect(page.getByTestId('mcp-server-work')).toContainText('Choose which document types it may change')
  await expect(tab('abilities')).toHaveAccessibleName('Abilities, 1 field needs a fix')
  await page.getByTestId('mcp-server-write-all').click()
  await expect(tab('abilities')).toHaveAccessibleName('Abilities')
  // Back and forward between the tabs ask nothing; leaving the page does.
  await page.goBack(); await expect(tab('about')).toHaveAttribute('aria-selected', 'true'); await page.goForward()
  await tab('connect').click()
  await expect(page.getByTestId('mcp-server-savebar')).toBeVisible()
  await page.getByTestId('mcp-server-save').click()
  await expect(page).toHaveURL(new RegExp(`${s.id}/about$`))
  await expect(page.getByTestId('mcp-server-title')).toBeFocused()
  await expect(tab('about')).toHaveAccessibleName('About, 1 field needs a fix')
  await page.getByTestId('mcp-server-title').fill(s.title)
  await page.getByTestId('mcp-server-back').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()

  // A form holds what visitors sent: it needs a word of its own. The switch acts at once and leaves the edits alone.
  await tab('content').click()
  await expect(page.getByTestId('mcp-server-type-access')).toContainText('Read and change')
  await page.getByTestId('mcp-server-add-type').click()
  await page.locator('[role="option"]').filter({ hasText: 'Form' }).first().click()
  await page.keyboard.press('Escape')
  await expect(page.getByText('what visitors sent is personal data')).toBeVisible()
  await page.getByTestId('mcp-server-switch').click()
  await expect(page.getByTestId('mcp-server-switch')).not.toBeChecked()
  await expect(page.getByText('what visitors sent is personal data')).toBeVisible()
  await page.getByTestId('mcp-server-switch').click()
  await expect(page.getByTestId('mcp-server-switch')).toBeChecked()
  await page.getByTestId('mcp-server-private-fields').click()
  // Who may connect is on the Connect tab and saved at once, next to edits that are not.
  await tab('connect').click()
  await page.getByTestId('mcp-server-people').getByRole('radio', { name: /Nobody/ }).click()
  await expect.poll(async () => (await (await api.get(`${S}/${s.id}`)).json()).server.definition.people).toEqual([])
  await page.getByTestId('mcp-server-save').click()
  await expect(page.getByTestId('mcp-server-savebar')).toHaveCount(0)
  const d = (await (await api.get(`${S}/${s.id}`)).json()).server.definition
  expect([d.access, d.privateFields, d.types.author.write, d.people]).toEqual(['draft', true, true, []])
})

test('a token that writes asks who you are; revoke it', async ({ page, api }) => {
  const s = await server(api, { access: 'draft', types: { author: { write: true } } })
  await page.goto(studio(`/settings/api/mcp-servers/${s.id}`))
  await page.getByTestId('mcp-token-new').click()
  const form = page.getByTestId('mcp-token-form')
  await form.getByLabel('Name').fill('Import')
  await form.getByRole('radio', { name: /What the server allows/ }).click()
  await form.getByTestId('mcp-token-create').click()
  const confirm = page.getByTestId('reauth-dialog')
  await confirm.getByLabel('Your password').fill(seeded.admin!.password)
  await confirm.getByTestId('reauth-confirm').click()
  await expect(page.getByTestId('mcp-token-secret').getByRole('button', { name: 'Copy' })).toBeFocused()
  await page.getByTestId('mcp-token-done').click()
  await expect(page.getByTestId('mcp-token-row')).toContainText('What the server allows')
  await page.getByRole('button', { name: 'Revoke Import' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click()
  await expect(page.getByTestId('mcp-token-row')).toHaveCount(0)
})

test('two people editing: the second one is told and keeps their part', async ({ page, api }) => {
  const s = await server(api, { types: { author: {} } })
  await page.goto(studio(`/settings/api/mcp-servers/${s.id}/about`))
  await page.getByTestId('mcp-server-description').fill('Mine')
  expect((await api.patch(`${S}/${s.id}`, { data: { instructions: 'Theirs' } })).status()).toBe(200)
  await page.getByTestId('mcp-server-save').click()
  await expect(page.getByTestId('mcp-server-conflict')).toBeVisible()
  await page.getByTestId('mcp-server-save-over').click()
  await expect(page.getByTestId('mcp-server-conflict')).toHaveCount(0)
  await expect(page.getByTestId('mcp-server-instructions')).toHaveValue('Theirs')
  const saved = (await (await api.get(`${S}/${s.id}`)).json()).server
  expect([saved.description, saved.instructions]).toEqual(['Mine', 'Theirs'])
})

/** An app that asks to connect to a server: the address of the consent screen. */
async function consent(api: APIRequestContext, resource: string) {
  const redirect = 'http://localhost/callback'
  const client = (await (await api.post('/oauth/register', { data: { client_name: 'Desk app', redirect_uris: [redirect], token_endpoint_auth_method: 'none' } })).json()).client_id
  const q = new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: redirect, code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256', resource })
  const at = await api.get(`/oauth/authorize?${q}`, { maxRedirects: 0 })
  return at.headers().location
}

test('consent: which server and what it gives, without a choice of projects; who is not on its list gets no Allow', async ({ page, api }) => {
  const s = await server(api, { access: 'draft', types: { author: { write: true } } })
  await page.goto(await consent(api, s.url))
  const screen = page.getByTestId('consent')
  await expect(screen.getByTestId('consent-server')).toContainText(s.title)
  await expect(screen.getByTestId('consent-server-summary')).toContainText('writes drafts of Author')
  await expect(screen.getByTestId('consent-where')).toHaveCount(0)
  await expect(screen.getByRole('radio')).toHaveCount(2) // only read, or drafts too: the server does not publish
  await expect(screen.getByRole('button', { name: 'Allow access' })).toBeEnabled()
  // Allow goes back to the app.
  await page.route('http://localhost/callback**', (r) => r.fulfill({ body: 'back in the app' }))
  await screen.getByRole('button', { name: 'Allow access' }).click()
  await expect(page.locator('body')).toContainText('back in the app')

  const closed = await server(api, { types: { author: {} }, people: [] })
  await page.goto(await consent(api, closed.url))
  await expect(page.getByRole('heading', { name: `You cannot connect to “${closed.title}”` })).toBeVisible()
  await expect(page.locator('body')).toContainText('can add you')
  await expect(page.getByRole('button', { name: 'Allow access' })).toHaveCount(0)
})
