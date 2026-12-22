// TES-584: the review before publishing, end to end (desktop, its own throwaway server: the rule would hold what other
// specs publish). An administrator adds the rule on the Approvals screen; an editor's Publish becomes Request review;
// the approver finds the request in Needs you with the changes, rejects it with a comment, approves the next version,
// and the editor publishes it. Changing an approved draft asks again. An administrator publishes their own change
// without the review, with a reason. A recommended rule of the server is switched off in the project.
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
const EDITOR = { email: 'editor@reviews.test', name: 'Eva Editor', password: 'editor-password-1' }
const DOC = 'reviewed-post'
const call = async (method: 'post' | 'put' | 'get', path: string, data?: unknown) => {
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: owner.cookie, 'x-csrf-token': owner.csrf } })
  const r = await api[method](path, data === undefined ? {} : { data })
  const text = await r.text()
  await api.dispose()
  expect(r.ok(), text).toBe(true)
  return JSON.parse(text)
}
const studio = (path: string) => `/admin/p/${PID}/production${path}`
const live = async (id = DOC) => ((await call('get', `/p/${PID}/v1/data/doc/production/${id}`)).documents ?? [])[0]?.title ?? null

test.beforeAll(async ({}, info) => {
  if (info.project.name === 'mobile') return
  const name = uid('reviews-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the reviews server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const srv = JSON.parse(readFileSync(out, 'utf8'))
  url = srv.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: srv.setupToken, email: 'owner@reviews.test', password: 'owner-password-1', projectName: 'Reviews' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  owner = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  await ctx.dispose()
  await call('put', `/v1/projects/${PID}/schema/owner`, { owner: 'live' })
  await call('put', `/v1/projects/${PID}/schema`, { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] })
  await call('post', '/v1/instance/users', EDITOR)
  await call('post', `/v1/projects/${PID}/members`, { email: EDITOR.email, role: 'editor', currentPassword: 'owner-password-1' })
  await call('post', `/p/${PID}/v1/data/actions/production`, { actions: [{ actionType: 'sanity.action.document.create', publishedId: DOC, attributes: { _type: 'post', title: 'First version' } }, { actionType: 'sanity.action.document.publish', publishedId: DOC }] })
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

async function signIn(browser: Browser, as: 'owner' | 'editor'): Promise<Page> {
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 } })
  if (as === 'owner') {
    const [name, value] = owner.cookie.split('=')
    await context.addCookies([{ name, value, url }])
  } else {
    const r = await context.request.post('/v1/auth/login', { data: { email: EDITOR.email, password: EDITOR.password } })
    expect(r.ok(), await r.text()).toBe(true)
  }
  return context.newPage()
}
const open = async (page: Page, id = DOC) => { await page.goto(studio(`/content/post/${id}`)); await expect(page.getByTestId('editor-footer')).toBeVisible() }
/** Types a title and waits for the autosave. */
const title = async (page: Page, text: string) => {
  await page.getByLabel('Title', { exact: true }).first().fill(text)
  await expect.poll(async () => (await call('get', `/p/${PID}/v1/data/info/production/${DOC}`)).draft?.title).toBe(text)
}

test('a review rule: request, reject, approve, change again, publish; the exception with a reason', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  test.setTimeout(150_000)
  const admin = await signIn(browser, 'owner')
  const editor = await signIn(browser, 'editor')
  const button = editor.getByTestId('publish-button')
  const notice = editor.getByTestId('review-notice')
  try {
    // No rule: Publish is Publish, and nothing speaks of reviews.
    await open(editor)
    await title(editor, 'Second version')
    await expect(button).toHaveText('Publish')
    await expect(button).toBeEnabled()
    await expect(notice).toHaveCount(0)

    // The administrator adds the rule.
    await admin.goto(studio('/settings/members/approvals'))
    await admin.getByTestId('approval-rules-review-empty').click()
    await expect(admin.getByTestId('approval-rule-review')).toContainText('Publish becomes Request review')
    await expect(admin.getByTestId('approval-rule-recommended')).toHaveCount(0) // a project has nothing below it
    await admin.getByRole('button', { name: /^Save/ }).click()
    await expect.poll(async () => (await call('get', `/v1/projects/${PID}/approval-rules`)).approvals.rules.length).toBe(1)

    // The editor asks.
    await editor.reload()
    await expect(button).toHaveText('Request review')
    await button.click()
    await editor.getByTestId('review-note').fill('New headline')
    await editor.getByTestId('review-request-send').click()
    await expect(button).toHaveText('Waiting for review')
    await expect(button).toBeDisabled()
    await expect(notice).toHaveAttribute('data-state', 'open')

    // The approver: Needs you, the changes, a rejection with a comment.
    await admin.goto(studio('/inbox'))
    await admin.getByTestId('inbox-item').filter({ hasText: 'Second version' }).getByTestId('inbox-item-link').click()
    const card = admin.getByTestId('publish-review')
    await expect(card.getByTestId('publish-review-note')).toContainText('New headline')
    await expect(card.getByTestId('publish-review-changes')).toContainText('FirstSecond version') // the word diff against the published version
    await card.getByTestId('publish-review-reject').click()
    await expect(admin.getByTestId('publish-review-confirm')).toBeDisabled()
    await admin.getByTestId('publish-review-comment').fill('Shorter, please')
    await admin.getByTestId('publish-review-confirm').click()
    await expect(card).toHaveCount(0)
    await expect(notice).toHaveAttribute('data-state', 'rejected', { timeout: 25_000 }) // the open editor looks again by itself
    await expect(notice).toContainText('Shorter, please')

    // The next version is approved; changing it once more asks again.
    await title(editor, 'Second')
    await expect(notice).toContainText('Shorter, please') // what to change stays in sight until it is asked about again
    await button.click()
    await editor.getByTestId('review-request-send').click()
    await expect(button).toHaveText('Waiting for review')
    const approve = async () => {
      await admin.goto(studio('/inbox?tab=tasks&view=publishing'))
      await card.getByTestId('publish-review-approve').click()
      await admin.getByTestId('publish-review-confirm').click()
      await expect(card).toHaveCount(0)
    }
    await approve()
    await editor.reload()
    await expect(notice).toHaveAttribute('data-state', 'approved')
    await expect(button).toHaveText('Publish')
    await title(editor, 'Second!')
    await expect(button).toHaveText('Request review')
    await expect(notice).toHaveAttribute('data-state', 'changed')
    expect(await live()).toBe('First version')
    await button.click()
    await editor.getByTestId('review-request-send').click()
    await expect(button).toHaveText('Waiting for review')
    await approve()
    await editor.reload()
    await button.click()
    await expect.poll(() => live()).toBe('Second!')

    // An administrator's own change: the exception takes a reason, and Activity keeps it.
    await open(admin)
    await title(admin, 'Urgent')
    await expect(admin.getByTestId('publish-button')).toHaveText('Request review')
    await expect(admin.getByTestId('publish-button')).toBeEnabled()
    await admin.getByTestId('editor-panels-menu').click()
    await admin.getByTestId('publish-exception').click()
    await expect(admin.getByTestId('review-exception-confirm')).toBeDisabled()
    await admin.getByTestId('review-reason').fill('The price was wrong')
    await admin.getByTestId('review-exception-confirm').click()
    await expect.poll(() => live()).toBe('Urgent')
  } finally {
    await admin.context().close()
    await editor.context().close()
  }
})

test('a recommended rule of the server is switched off in the project', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  await call('put', `/v1/projects/${PID}/approval-rules`, { rules: [] })
  await call('put', '/v1/instance/approval-rules', { rules: [{ id: 'everywhere', title: 'Reviewed everywhere', review: true, enforcement: 'recommended' }] })
  const page = await signIn(browser, 'owner')
  try {
    await page.goto(studio('/settings/members/approvals'))
    const rule = page.getByTestId('approval-rules-inherited').getByRole('listitem').filter({ hasText: 'Reviewed everywhere' })
    await expect(rule).toContainText('Recommended')
    await rule.getByTestId('approval-rule-off').click()
    await expect(rule.getByTestId('approval-rule-state')).toHaveText('Off here')
    await page.getByRole('button', { name: /^Save/ }).click()
    await expect.poll(async () => (await call('get', `/v1/projects/${PID}/approval-rules`)).inherited[0].state).toBe('off')
  } finally {
    await page.context().close()
  }
})
