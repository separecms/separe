// 0.54: a type with no documents in the open dataset says which dataset has them and switches to it. The seeded demo
// keeps everything in production (its handbook and form submissions are private types there, 2026-11-16), so the spec starts its own
// throwaway server: wiki pages in a second dataset (`archive`, created over the API), posts in production.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }

test.beforeAll(async () => {
  const name = uid('elsewhere-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the type-elsewhere server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@elsewhere.test', password: 'owner-password-1', projectName: 'Elsewhere' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    { name: 'wiki', type: 'document', title: 'Wiki', tree: { maxDepth: 3 }, editor: { mode: 'document', icon: true },
      fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
    { name: 'post', type: 'document', title: 'Posts', fields: [{ name: 'title', type: 'string' }] },
  ] } }))
  // The second dataset, with the wiki pages; production keeps the posts.
  await ok(api.post(`/v1/projects/${PID}/datasets`, { data: { name: 'archive', visibility: 'private' } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/archive`, { data: { mutations: [
    { createOrReplace: { _id: 'w-handbook', _type: 'wiki', title: 'Handbook', icon: '📘', order: 10 } },
    { createOrReplace: { _id: 'w-onboarding', _type: 'wiki', title: 'Onboarding', icon: '🧭', parent: { _type: 'reference', _ref: 'w-handbook' }, order: 10 } },
  ] } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ createOrReplace: { _id: 'p-hello', _type: 'post', title: 'Hello' } }] } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

async function signedIn(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1440, height: 900 } })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}

test('an empty type in production points at the dataset that has its documents and switches to it', async ({ browser }) => {
  const { context, page } = await signedIn(browser)
  try {
    await page.goto(`/admin/p/${PID}/production/content/wiki`)
    const hint = page.getByTestId('type-elsewhere').first()
    await expect(hint).toBeVisible()
    await expect(hint).toContainText('2 documents of this type are in the archive dataset')
    await hint.getByRole('button', { name: 'Switch to archive' }).click()
    await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/archive/content/wiki`))
    await expect(page.getByTestId('type-elsewhere')).toHaveCount(0)
    await expect(page.getByText('Onboarding').first()).toBeVisible()
  } finally { await context.close() }
})

test('the other way round: posts opened in the second dataset point at production', async ({ browser }) => {
  const { context, page } = await signedIn(browser)
  try {
    await page.goto(`/admin/p/${PID}/archive/content/post`)
    const hint = page.getByTestId('type-elsewhere').first()
    await expect(hint).toContainText('1 document of this type is in the production dataset')
    await hint.getByRole('button', { name: 'Switch to production' }).click()
    await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/content/post`))
    await expect(page.getByTestId('type-elsewhere')).toHaveCount(0)
  } finally { await context.close() }
})
