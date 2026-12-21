// TES-843: two approvers on a shared project (desktop). An approval rule asks two people to approve a publish; an agent
// writes a draft, so its review waits in both people's Inbox. The owner publishes it from Agent drafts (1 of 2: the
// draft stays a draft, and publishing again is refused). The second person's Inbox, open the whole time,
// shows "1 of 2 approvals" without a reload (the live Inbox stream), and the owner's no longer lists it. The second
// person publishes, and the draft is published. TES-931: the rule covers Publish; Approve keeps the change in the draft. The spec starts its own throwaway server: an approval rule on the shared project
// would hold every other spec's publish.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request, type Browser, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
let owner = { cookie: '', csrf: '' }
let agent = ''
const SECOND = { email: 'second@approvers.test', name: 'Sam Second', password: 'second-password-1' }
const DOC = 'two-approvers-post'
const TITLE = 'Needs two approvals'

test.beforeAll(async ({}, info) => {
  if (info.project.name === 'mobile') return
  const name = uid('approvers-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the approvers server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const srv = JSON.parse(readFileSync(out, 'utf8'))
  url = srv.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: srv.setupToken, email: 'owner@approvers.test', password: 'owner-password-1', projectName: 'Approvers' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  owner = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: owner.cookie, 'x-csrf-token': owner.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] } }))
  await ok(api.post('/v1/instance/users', { data: SECOND }))
  await ok(api.post(`/v1/projects/${PID}/members`, { data: { email: SECOND.email, role: 'admin', currentPassword: 'owner-password-1' } }))
  await ok(api.put(`/v1/projects/${PID}/approval-rules`, { data: { rules: [{ id: 'two-for-publish', title: 'Two people publish', actions: ['publish'], count: 2 }] } }))
  agent = (await (await ok(api.post(`/v1/projects/${PID}/tokens`, { data: { currentPassword: 'owner-password-1', label: 'Writer agent', permissions: ['content:read', 'content:write'] } }))).json()).secret
  // The agent writes a draft: a "draft to publish" task for the people who may publish.
  const mcp = await request.newContext({ baseURL: url, extraHTTPHeaders: { authorization: `Bearer ${agent}` } })
  const r = await (await ok(mcp.post('/mcp', { data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_document', arguments: { type: 'post', id: DOC, attributes: { title: TITLE } } } } }))).json()
  expect(r.result.isError, JSON.stringify(r)).toBeFalsy()
  await mcp.dispose()
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

const studio = (path: string) => `/admin/p/${PID}/production${path}`

async function signIn(browser: Browser, as: 'owner' | 'second'): Promise<Page> {
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 } })
  if (as === 'owner') {
    const [name, value] = owner.cookie.split('=')
    await context.addCookies([{ name, value, url }])
  } else {
    const r = await context.request.post('/v1/auth/login', { data: { email: SECOND.email, password: SECOND.password } })
    expect(r.ok(), await r.text()).toBe(true)
  }
  return context.newPage()
}

/** All tasks › Agent drafts: Publish… on the draft's card, and its confirm step. */
async function publish(page: Page, last: boolean) {
  await page.goto(studio('/inbox?tab=tasks&view=drafts'))
  await page.getByTestId('review-publish').click()
  const dialog = page.getByTestId('review-publish-dialog')
  await expect(dialog).toContainText(TITLE)
  await expect(dialog.getByTestId('review-publish-approvals')).toHaveCount(last ? 0 : 1)
  await dialog.getByTestId('review-publish-confirm').click()
  await expect(page.getByText(last ? `Published “${TITLE}”` : 'Your approval is recorded').first()).toBeVisible()
}

test('two approvers: the first approval waits for a second person, who publishes; the Inbox follows live', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  test.setTimeout(120_000)
  const first = await signIn(browser, 'owner')
  const second = await signIn(browser, 'second')
  const published = async () => {
    const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: owner.cookie } })
    const r = await (await api.get(`/p/${PID}/v1/data/doc/production/${DOC}`)).json()
    await api.dispose()
    return (r.documents ?? []).length > 0
  }
  try {
    // Both Inboxes: the draft waits, with the rule's 0 of 2. The second person's stays open from here on.
    await first.goto(studio('/inbox'))
    const item = first.getByTestId('inbox-item').filter({ hasText: TITLE })
    await expect(item.getByTestId('inbox-approvals')).toHaveText('0 of 2 approvals to publish')
    await second.goto(studio('/inbox'))
    const waiting = second.getByTestId('inbox-item').filter({ hasText: TITLE })
    await expect(waiting.getByTestId('inbox-approvals')).toHaveText('0 of 2 approvals to publish')

    // The first approval: recorded, not published; the same person cannot approve it again.
    await publish(first, false)
    await expect(first.getByTestId('task-approvals').first()).toHaveText('1 of 2 approvals to publish')
    expect(await published()).toBe(false)
    await expect(first.getByTestId('review-publish')).toBeDisabled()

    // The second person's open Inbox shows 1 of 2 without a reload (the live Inbox stream; without it the list polls
    // every 30 s). The owner's Inbox no longer lists it: they approved, and it waits for someone else.
    await expect(waiting.getByTestId('inbox-approvals')).toHaveText('1 of 2 approvals to publish', { timeout: 10_000 })
    await first.goto(studio('/inbox'))
    await expect(first.getByLabel('Loading the Inbox')).toHaveCount(0)
    await expect(item).toHaveCount(0)

    // The second approval publishes.
    await publish(second, true)
    await expect.poll(published, { timeout: 10_000 }).toBe(true)
  } finally {
    await first.context().close()
    await second.context().close()
  }
})
