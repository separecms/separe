// 0.37 (K1, TES-375): a Notion-style knowledge base on a private dataset: the desk tree view of a `tree` type (expand and
// collapse, add a child page, reorder from the keyboard, Move to…), the editor's breadcrumbs and its child pages list
// (with "Add child page"), desktop and 375 px without horizontal scroll. The spec starts its own throwaway server (the
// seeded demo's schema is deployed from code and must stay untouched).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const ref = (id: string) => ({ _type: 'reference', _ref: id })

test.beforeAll(async () => {
  const name = uid('kb-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the knowledge base server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@kb.test', password: 'owner-password-1', projectName: 'Handbook' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiCtx()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'kbPage', type: 'document', title: 'Handbook', icon: 'book-open', tree: { maxDepth: 4 }, fields: [
    { name: 'title', type: 'string', title: 'Title', validation: { required: true } },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
  ] }] } }))
  await ok(api.post(`/v1/projects/${PID}/datasets`, { data: { name: 'handbook', visibility: 'private' } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/handbook`, { data: { mutations: [
    { createOrReplace: { _id: 'eng', _type: 'kbPage', title: 'Engineering', order: 10 } },
    { createOrReplace: { _id: 'people', _type: 'kbPage', title: 'People', order: 20 } },
    { createOrReplace: { _id: 'oncall', _type: 'kbPage', title: 'On-call', parent: ref('eng'), order: 10 } },
    { createOrReplace: { _id: 'deploys', _type: 'kbPage', title: 'Deploys', parent: ref('eng'), order: 20 } },
    { createOrReplace: { _id: 'escalation', _type: 'kbPage', title: 'Escalation', parent: ref('oncall'), order: 10 } },
  ] } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

const apiCtx = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser, mobile: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
/** The tree as "-"-indented ids, from the server. */
async function serverTree(api: APIRequestContext): Promise<string[]> {
  const r = await api.get(`/p/${PID}/v1/tree/handbook/kbPage`)
  expect(r.ok()).toBe(true)
  return (await r.json()).nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.title}`)
}

test('knowledge base: tree view, add child, reorder, move, breadcrumbs and child pages', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  try {
    await page.goto(`/admin/p/${PID}/handbook/content/kbPage`)
    const tree = page.getByTestId('page-tree')
    await expect(tree).toBeVisible()
    await expect(tree.getByTestId('doc-count')).toHaveText('5')
    const row = (id: string) => tree.locator(`[data-page-id="${id}"]`)
    await expect(row('escalation')).toHaveAttribute('aria-level', '3')
    await expect(row('eng').getByTestId('page-child-count')).toHaveText('2')
    if (mobile) await noOverflow(page)

    // Collapse and expand from the keyboard, and with the chevron.
    await row('oncall').focus()
    await page.keyboard.press('ArrowLeft')
    await expect(row('escalation')).toHaveCount(0)
    await page.keyboard.press('ArrowRight')
    await expect(row('escalation')).toBeVisible()
    await row('oncall').getByRole('button', { name: 'Collapse On-call' }).click()
    await expect(row('escalation')).toHaveCount(0)
    await row('oncall').getByRole('button', { name: 'Expand On-call' }).click()
    await expect(row('escalation')).toBeVisible()

    // Add a child page inside Engineering: the title row, then the new page opens in the editor with its breadcrumb.
    await row('eng').getByRole('button', { name: 'Add a page inside Engineering' }).click()
    await page.getByTestId('page-tree-new-title').fill('Runbooks')
    await page.getByTestId('page-tree-new-title').press('Enter')
    await expect(page.getByTestId('editor-title')).toHaveText('Runbooks')
    await expect(page.getByTestId('editor-title-block')).toContainText('Engineering')
    await expect(page.getByTestId('child-pages')).toContainText('No child pages yet')
    if (mobile) await noOverflow(page)
    expect(await serverTree(api)).toEqual(['Engineering', '-On-call', '--Escalation', '-Deploys', '-Runbooks', 'People'])

    // The breadcrumb links to the parent page, whose child pages list shows the new page last.
    await page.getByTestId('editor-title-block').getByRole('link', { name: 'Engineering' }).click()
    await expect(page.getByTestId('editor-title')).toHaveText('Engineering')
    const children = page.getByTestId('child-pages').getByRole('listitem')
    await expect(children).toHaveText([/On-call/, /Deploys/, /Runbooks/])
    if (mobile) await noOverflow(page)

    // Add child page from the editor: an untitled page under Engineering opens.
    await page.getByTestId('add-child-page').click()
    await expect(page.getByTestId('editor-title')).toHaveText('Untitled')
    await expect(page.getByTestId('editor-title-block')).toContainText('Engineering')
    await page.locator('[data-editor-form] input').first().fill('Postmortems')
    await expect.poll(async () => (await serverTree(api)).includes('-Postmortems'), { timeout: 10_000 }).toBe(true)

    // Reorder from the keyboard (Alt+↑ moves Runbooks above Deploys) in the tree view.
    await page.goto(`/admin/p/${PID}/handbook/content/kbPage`)
    const runbooks = tree.getByTestId('page-tree-row').filter({ hasText: 'Runbooks' })
    await runbooks.focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => serverTree(api)).toEqual(['Engineering', '-On-call', '--Escalation', '-Runbooks', '-Deploys', '-Postmortems', 'People'])

    // Move to…: Deploys under People, with its accessible picker.
    await row('deploys').getByRole('button', { name: 'Actions for Deploys' }).click()
    await page.getByRole('menuitem', { name: /Move to/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByPlaceholder(/Move “Deploys” under/).fill('People')
    await dialog.getByRole('option', { name: /People/ }).click()
    await expect.poll(() => serverTree(api)).toEqual(['Engineering', '-On-call', '--Escalation', '-Runbooks', '-Postmortems', 'People', '-Deploys'])
    await expect(row('deploys')).toHaveAttribute('aria-level', '2')
    await expect(row('people').getByTestId('page-child-count')).toHaveText('1')
    if (mobile) await noOverflow(page)

    // Delete a page with children: they move up and take its place.
    await row('oncall').getByRole('button', { name: 'Actions for On-call' }).click()
    await page.getByRole('menuitem', { name: /Delete/ }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete and move 1 page up' }).click()
    await expect.poll(() => serverTree(api)).toEqual(['Engineering', '-Escalation', '-Runbooks', '-Postmortems', 'People', '-Deploys'])
    await expect(row('oncall')).toHaveCount(0)
  } finally {
    await api.dispose()
    await context.close()
  }
})
