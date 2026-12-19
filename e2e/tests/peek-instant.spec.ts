// TES-788, TES-787: peek and an instant Studio. In a release's document list Space peeks at the focused row (J moves
// and the peek follows, Space again and Esc close it), the eye button peeks at a row, Publish and Open work from the
// card, and a viewer's card has no Publish. Content has no Peek (the editor opens beside its lists): Space and the
// pointer do nothing there. A webhook switch flips at once (before the server answers), Undo and ⌘Z switch it back,
// and a refused write flips it back with the server's hint. Each worker works in a project of its own (desktop only:
// the Studio is designed for desktop first).
import { test, expect, uid, adminApi, seeded, type APIRequestContext } from '../support/fixtures.ts'
import type { Browser, Locator, Page } from '@playwright/test'

const PASSWORD = 'e2e-Peek-Passw0rd!'
const SCHEMA = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [
  { name: 'title', type: 'string', title: 'Title' },
  { name: 'category', type: 'string', title: 'Category' },
] }] }
let api: APIRequestContext
let PID = ''
let HOOK = ''
let viewerEmail = ''
let RELEASE = ''

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Peek ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  const deploy = await api.post(`/v1/projects/${PID}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const m = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [
    { createOrReplace: { _id: 'alpha', _type: 'post', title: 'Alpha post', category: 'News' } },
    { createOrReplace: { _id: 'drafts.beta', _type: 'post', title: 'Beta post', category: 'Guides' } },
    { createOrReplace: { _id: 'drafts.gamma', _type: 'post', title: 'Gamma post', category: 'Notes' } },
  ] } })
  expect(m.ok(), await m.text()).toBe(true)
  // A release with a version of each post: its document list is where Peek lives.
  const actions = `/p/${PID}/v1/data/actions/production`
  const rel = await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Peek release' } }] } })
  expect(rel.ok(), await rel.text()).toBe(true)
  RELEASE = (await rel.json()).releases[0].id
  for (const [id, title, category] of [['alpha', 'Alpha post', 'News'], ['beta', 'Beta post', 'Guides'], ['gamma', 'Gamma post', 'Notes']]) {
    const v = await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: id, versionId: `versions.${RELEASE}.${id}`,
      document: { _id: `versions.${RELEASE}.${id}`, _type: 'post', title, category } }] } })
    expect(v.ok(), await v.text()).toBe(true)
  }
  const hook = await api.post(`/v1/projects/${PID}/hooks`, { data: { name: 'Peek hook', url: 'http://127.0.0.1:9/peek-hook', dataset: 'production' } })
  expect(hook.status(), await hook.text()).toBe(201)
  HOOK = (await hook.json()).hook.id
  viewerEmail = `${uid('viewer-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email: viewerEmail, name: 'Vic Viewer', password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  const mem = await api.post(`/v1/projects/${PID}/members`, { data: { email: viewerEmail, role: 'viewer' } })
  expect(mem.status(), await mem.text()).toBeLessThan(300)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

const at = (path = '') => `/admin/p/${PID}/production${path}`
const peek = (page: Page) => page.getByTestId('peek-panel')
const rowOf = (page: Page, title: string) => page.getByTestId('release-documents').locator('[data-peek-id]').filter({ hasText: title })
/** The eye button of a row. */
async function peekButton(row: Locator) {
  return row.getByTestId('peek-button')
}
async function openList(page: Page) {
  await page.goto(at(`/releases/${RELEASE}`))
  await expect(page.getByTestId('release-documents').locator('[data-peek-id]')).toHaveCount(3)
}
const published = async (id: string) => {
  const r = await api.post(`/p/${PID}/v1/data/query/production`, { data: { query: `*[_id == "${id}"][0].title`, perspective: 'raw' } })
  return (await r.json()).result as string | null
}

test('Space peeks at the focused row; J moves and the peek follows; Space and Esc close it', async ({ page }) => {
  await openList(page)
  const rows = page.getByTestId('release-documents').locator('[data-peek-id]')
  const titles = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-peek-title')!))
  const url = page.url()
  await rows.nth(0).locator('[data-peek-key]').first().focus()
  await page.keyboard.press('Space')
  const card = peek(page)
  await expect(card).toBeVisible()
  await expect(card.getByTestId('document-peek-title')).toHaveText(titles[0])
  await expect(card.getByTestId('document-peek-fields')).toContainText('Category')
  expect(page.url(), 'Space does not open the editor').toBe(url)
  // J: the next row, and the peek follows it (the editor does not open).
  await page.keyboard.press('j')
  await expect(card.getByTestId('document-peek-title')).toHaveText(titles[1])
  expect(page.url()).toBe(url)
  await expect(rows.nth(1).locator('[data-peek-key]').first()).toBeFocused()
  // Space on the row it shows closes it; Space opens it again; Esc closes it.
  await page.keyboard.press('Space')
  await expect(card).toBeHidden()
  await page.keyboard.press('Space')
  await expect(card).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
})

test('the eye button peeks; Publish publishes the draft and Open opens the editor', async ({ page }) => {
  await openList(page)
  const row = rowOf(page, 'Beta post')
  await (await peekButton(row)).click()
  const card = peek(page)
  await expect(card).toBeVisible()
  await expect(card.getByTestId('document-peek-title')).toHaveText('Beta post')
  await card.getByTestId('peek-publish').click()
  await expect.poll(() => published('beta')).toBe('Beta post')
  // Nothing left to publish: the button stays, greyed out.
  await expect(card.getByTestId('peek-publish')).toBeDisabled()
  await card.getByTestId('peek-open').click()
  await expect(page).toHaveURL(/\/content\/post\/beta(\?|$)/)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await expect(peek(page)).toHaveCount(0)
})

async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  return ctx.newPage()
}

test('a viewer peeks too, with Open and without Publish', async ({ browser }) => {
  const page = await signIn(browser, viewerEmail)
  try {
    await openList(page)
    await (await peekButton(rowOf(page, 'Gamma post'))).click()
    const card = peek(page)
    await expect(card.getByTestId('document-peek-title')).toHaveText('Gamma post')
    await expect(card.getByTestId('peek-open')).toBeVisible()
    await expect(card.getByTestId('peek-publish')).toHaveCount(0)
  } finally { await page.context().close() }
})

test('Content has no Peek: no eye button on its rows, and Space opens no card', async ({ page }) => {
  await page.goto(at('/content/post/alpha'))
  const rows = page.getByTestId('doc-list').locator('[data-peek-id]')
  await expect(rows).toHaveCount(3)
  await rows.nth(1).hover()
  await expect(page.getByTestId('doc-list').getByTestId('peek-button')).toHaveCount(0)
  await rows.nth(1).getByRole('link').first().focus()
  await page.keyboard.press('Space')
  await expect(peek(page)).toHaveCount(0)
})

test('a webhook switch flips at once; Undo and ⌘Z switch it back; a refusal flips it back with the reason', async ({ page }) => {
  const enabled = async () => ((await (await api.get(`/v1/projects/${PID}/hooks`)).json()).hooks as { id: string; enabled: boolean }[]).find((h) => h.id === HOOK)?.enabled
  const route = `**/v1/projects/${PID}/hooks/${HOOK}`
  await page.goto(at('/settings/api/webhooks'))
  const card = page.locator(`[data-testid="webhook-card"][data-hook="${HOOK}"]`)
  const toggle = card.getByRole('switch')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  const toastWith = (text: string) => page.locator('[data-sonner-toast]:not([data-removed="true"])').filter({ has: page.getByText(text, { exact: true }) })

  // The server answers late: the switch and the card show the change before it does.
  let release!: () => void
  const answered = new Promise<void>((r) => { release = r })
  await page.route(route, async (r) => { if (r.request().method() === 'PATCH') await answered; await r.continue() })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false', { timeout: 1500 })
  await expect(card.getByText('Disabled', { exact: true })).toBeVisible()
  expect(await enabled(), 'not written yet').toBe(true)
  release()
  await expect.poll(enabled).toBe(false)
  await page.unroute(route)

  // Undo in the message switches it back.
  await toastWith('Webhook off').getByRole('button', { name: 'Undo' }).click()
  await expect(toastWith('Webhook on again')).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect.poll(enabled).toBe(true)

  // ⌘Z runs the same Undo while the message shows.
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(toastWith('Webhook off').getByRole('button', { name: 'Undo' })).toBeVisible()
  await expect.poll(enabled).toBe(false)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect.poll(enabled).toBe(true)

  // A refused write: the switch goes back, and the message says what failed and why (the hint).
  await page.route(route, (r) => r.request().method() === 'PATCH'
    ? r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'forbidden', message: 'Webhooks are locked here', hint: 'Ask a project admin to unlock webhooks' } }) })
    : r.continue())
  await toggle.click()
  const failed = toastWith('Could not switch the webhook off')
  await expect(failed).toBeVisible()
  await expect(failed).toContainText('Ask a project admin to unlock webhooks')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(await enabled()).toBe(true)
  await page.unroute(route)
})
