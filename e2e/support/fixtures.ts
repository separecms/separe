// Shared fixtures: the seeded server, a signed-in Studio page and an admin API client.
import { test as base, expect, request, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { AUTH_FILE, SERVERS_FILE, TMP, type ServerInfo } from './paths.ts'
import { Recorder, specName } from '../../scripts/e2e-map.mjs'

export const servers = JSON.parse(readFileSync(SERVERS_FILE, 'utf8')) as { seeded: ServerInfo; empty: ServerInfo; empty2: ServerInfo; /** TES-537 */ signin: ServerInfo; /** TES-537: only with SEPARE_TEST_MAILPIT=1 */ mailpit?: ServerInfo }
export const seeded = servers.seeded
export const PID = seeded.projectId!

/** Unique suffix for names created by a test, so specs never collide (also across --repeat-each). */
export const uid = (prefix = '') => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** The button that opens the assistant: the top bar's Ask (with its label from 1024 px, an icon below). */
export const ASSISTANT_OPEN = '[data-testid="assistant-open-topbar"]:visible, [data-testid="assistant-open-phone"]:visible'

/** Session-authenticated API client (cookie + CSRF header) for the demo admin. */
export async function adminApi(baseURL = seeded.url, state: string = AUTH_FILE): Promise<APIRequestContext> {
  const probe = await request.newContext({ baseURL, storageState: state })
  const me = await (await probe.get('/v1/auth/me')).json()
  await probe.dispose()
  return request.newContext({ baseURL, storageState: state, extraHTTPHeaders: { 'x-csrf-token': me.csrfToken } })
}

/**
 * TES-385: map fields load their style from OpenFreeMap by default. Every page gets this plain style instead (a
 * background layer, no tiles), so no spec depends on the network; fields-map.spec.ts replaces it to test failures.
 */
export const MAP_STUB_STYLE = { version: 8, name: 'e2e', sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#dde6ec' } }] }
export const MAP_STYLE_HOST = 'https://tiles.openfreemap.org/**'

/**
 * TES-778: new people get a welcome dialog and a tour on their first visit to a project. They would cover the screens
 * every other spec tests, so every browser context of the specs sets the Studio's switch (admin/src/lib/welcome.ts
 * WELCOME_TEST_SWITCH) before any page runs: the default context and every `browser.newContext()` of a spec.
 * onboarding.spec.ts turns it off again with `welcomeOn(context)`. TES-835: the same switch keeps away the prompt
 * "Set up two-factor authentication" (the demo requires it of project admins); two-factor-policy.spec.ts turns it off.
 */
export const WELCOME_SWITCH = 'separe.e2e.noWelcome'
const welcomeOff = (context: BrowserContext) => context.addInitScript((key) => { try { localStorage.setItem(key, '1') } catch { /* about:blank */ } }, WELCOME_SWITCH)
/** onboarding.spec.ts: this context sees the welcome like a real first visit. */
export const welcomeOn = (context: BrowserContext) => context.addInitScript((key) => { try { localStorage.removeItem(key) } catch { /* about:blank */ } }, WELCOME_SWITCH)
const PATCHED = Symbol('welcome-off')

/**
 * The e2e usage map (scripts/e2e-map.mjs, read by scripts/gates-plan.mjs): while a test runs, every page it opens
 * records the Studio functions that ran (browser coverage) and every browser context the requests it made to the test
 * servers; the worker writes them out and e2e/global-teardown.ts merges them. SEPARE_E2E_RECORD=0 turns it off.
 * Recording never fails a test.
 */
const RECORD = process.env.SEPARE_E2E_RECORD !== '0'
export const USAGE_DIR = join(TMP, 'usage')
// The servers under test (servers.json, and those a spec starts itself) all listen on this machine.
const LOCAL = /^(?:127\.0\.0\.1|localhost|\[::1\])$/
let active: { spec: string; recorder: Recorder; pages: Set<Page> } | null = null
const tracked = new WeakSet<object>()
async function stopCoverage(page: Page) {
  const a = active
  if (!a || !a.pages.delete(page) || page.isClosed()) return
  try { a.recorder.coverage(a.spec, await page.coverage.stopJSCoverage()) } catch { /* the page went away */ }
}
async function startCoverage(page: Page) {
  if (!active || tracked.has(page)) return
  tracked.add(page)
  const a = active
  a.pages.add(page)
  const close = page.close.bind(page)
  page.close = async (...args) => { await stopCoverage(page); return close(...args) }
  try { await page.coverage.startJSCoverage({ resetOnNavigation: false }) } catch { a.pages.delete(page) /* not Chromium */ }
}
function trackContext(context: BrowserContext) {
  if (!RECORD || tracked.has(context)) return
  tracked.add(context)
  context.on('request', (req) => {
    const a = active
    if (!a) return
    try { const u = new URL(req.url()); if (LOCAL.test(u.hostname)) a.recorder.request(a.spec, req.url(), u.origin, PID) } catch { /* not a URL */ }
  })
  context.on('page', (page) => { void startCoverage(page) })
  const close = context.close.bind(context)
  context.close = async (...args) => { for (const p of context.pages()) await stopCoverage(p); return close(...args) }
}

export const test = base.extend<{ api: APIRequestContext; usage: void }, { browser: Browser; recorder: Recorder | null }>({
  recorder: [async ({}, use) => {
    const r = RECORD ? new Recorder() : null
    await use(r)
    try { r?.flush(USAGE_DIR) } catch { /* the map is a cache */ }
  }, { scope: 'worker' }],
  // Each test: what it runs is recorded under its spec; pages still open at the end give their coverage then.
  usage: [async ({ recorder }, use, testInfo) => {
    active = recorder ? { spec: specName(testInfo.file), recorder, pages: new Set() } : null
    await use()
    if (active) for (const p of [...active.pages]) await stopCoverage(p)
    active = null
  }, { auto: true }],
  browser: [async ({ browser }, use) => {
    const b = browser as Browser & { [PATCHED]?: true }
    if (!b[PATCHED]) {
      const newContext = b.newContext.bind(b)
      b.newContext = async (...args) => { const c = await newContext(...args); trackContext(c); await welcomeOff(c); return c }
      const newPage = b.newPage.bind(b)
      b.newPage = async (...args) => { const pg = await newPage(...args); trackContext(pg.context()); await startCoverage(pg); await welcomeOff(pg.context()); return pg }
      b[PATCHED] = true
    }
    await use(b)
  }, { scope: 'worker' }],
  context: async ({ context }, use) => { trackContext(context); await welcomeOff(context); await use(context) },
  baseURL: seeded.url,
  storageState: AUTH_FILE,
  page: async ({ page }, use) => {
    await page.route(MAP_STYLE_HOST, (route) => route.fulfill({ json: MAP_STUB_STYLE }))
    await startCoverage(page)
    await use(page)
  },
  api: async ({}, use) => {
    const api = await adminApi()
    await use(api)
    await api.dispose()
  },
})
export { expect }

/** Studio URL for the demo project. */
export const studio = (path = '') => `/admin/p/${PID}/production${path}`

/**
 * 0.37 (TES-376): the Server admin navigation. The sidebar from 1024 px up; below that the navigation sheet, opened here (close
 * it with Escape when the test goes on). Links are `admin-nav-<section>` and carry aria-current on the open section.
 */
export async function adminNav(page: Page): Promise<Locator> {
  await expect(page.getByTestId('admin-page')).toBeVisible()
  const sidebar = page.getByTestId('admin-sidebar')
  if (await sidebar.isVisible()) return sidebar.getByRole('navigation', { name: 'Server admin' })
  await page.getByRole('button', { name: 'Open navigation' }).click()
  return page.getByRole('dialog').getByRole('navigation', { name: 'Server admin' })
}

/** Phone width: the editor header keeps one row. */
export const isPhoneWidth = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640

/** TES-779, TES-822: the desktop sidebar's More (every tool that is not a row of the sidebar, by section), open. */
export async function openMore(page: Page): Promise<Locator> {
  const more = page.getByTestId('nav-more-popover')
  if (!(await more.isVisible())) await page.getByRole('navigation', { name: 'Project' }).first().getByTestId('nav-more').click()
  await expect(more).toBeVisible()
  return more
}

/** The desktop sidebar's entry of a tool: its row (the role's tools and the pins) or its item in More (which opens). */
export async function sidebarTool(page: Page, key: string): Promise<Locator> {
  const nav = page.getByRole('navigation', { name: 'Project' }).first()
  await expect(nav.getByTestId('nav-more')).toBeVisible()
  const row = nav.getByTestId('nav-tools').locator(`[data-nav="${key}"]`)
  if (await row.count()) return row
  return (await openMore(page)).getByTestId(`more-${key}`)
}

/** Whether the desktop sidebar offers a tool, as a row or in More (which closes again). */
export async function sidebarHas(page: Page, key: string): Promise<boolean> {
  const entry = await sidebarTool(page, key)
  const n = await entry.count()
  if (await page.getByTestId('nav-more-popover').isVisible()) await page.keyboard.press('Escape')
  return n > 0
}

/** TES-792, TES-822: opens the editor header's Document panels menu (the panels, Inspect and the document's actions). */
export async function openDocumentMenu(page: Page) {
  await page.getByTestId('editor-panels-menu').click()
}

/**
 * A panel of the editor header. Release and Validation are header buttons while they have something to say (the
 * document is in a release, or it has issues); every panel is an item of the Document panels menu otherwise.
 */
export async function editorControl(page: Page, which: 'release' | 'validation' | 'history' | 'links') {
  const bar = page.getByTestId('editor-toolbar')
  const button = which === 'release' ? bar.getByTestId('release-picker') : which === 'validation' ? bar.getByRole('button', { name: /^Validation: / }) : null
  if (button && await button.isVisible()) { await button.click(); return }
  await openDocumentMenu(page)
  await page.getByTestId(`menu-${which}`).click()
}

/** TES-517: Inspect (JSON, How to get) opens from the editor's Document panels menu; `view` picks its tab. */
export async function openInspect(page: Page, view: 'json' | 'access' = 'json') {
  await openDocumentMenu(page)
  await page.getByTestId('inspect-item').click()
  await expect(page.getByTestId('inspect-bar')).toBeVisible()
  if (view === 'access') await page.getByTestId('view-tab-access').click()
}

/** Opens a document in the desk via its legacy /content/<type>/<id> URL (the desk redirects to the structure path). */
export async function openDoc(page: Page, type: string, id: string) {
  await page.goto(studio(`/content/${type}/${encodeURIComponent(id)}`))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}

/**
 * Opens the editor's All fields tab: the plain form with every field. Types in the article layout (the demo's blog posts)
 * open on a writing canvas with the other fields in a sidebar; specs about the form itself use this tab.
 */
export async function allFields(page: Page) {
  await page.getByRole('tab', { name: /^All fields/ }).click()
  await expect(page.getByTestId('article-canvas')).toHaveCount(0)
}

/** Runs a GROQ-lite query as the admin (perspective `raw` sees drafts). */
export async function groq(api: APIRequestContext, query: string, perspective: 'published' | 'raw' | 'drafts' = 'published', params: Record<string, unknown> = {}) {
  const qs = new URLSearchParams({ query, perspective })
  for (const [k, v] of Object.entries(params)) qs.set(`$${k}`, JSON.stringify(v))
  const res = await api.get(`/p/${PID}/v1/data/query/production?${qs}`)
  if (!res.ok()) throw new Error(`query failed: ${res.status()} ${await res.text()}`)
  return (await res.json()).result
}

/**
 * 0.121: put one document type back to its default in the SEO plugin's Applies to list (the "content" settings page)
 * or the list of types with a share card ("templates"), through the settings pages, the one write path for plugin options.
 */
export async function resetAppliesTo(api: APIRequestContext, list: 'appliesTo' | 'cardTypes', type: string) {
  const path = `/v1/projects/${PID}/plugins/seo/settings/${list === 'appliesTo' ? 'content' : 'templates'}`
  const cur = (await (await api.get(path)).json()).values?.[list] ?? {}
  const drop = (l: unknown) => (Array.isArray(l) ? l.filter((t) => t !== type) : [])
  return api.put(path, { data: { values: { [list]: { on: drop(cur.on), off: drop(cur.off) } } } })
}

/** Creates (and optionally publishes) a document through the actions API; returns its id. */
export async function createDoc(api: APIRequestContext, type: string, attributes: Record<string, unknown>, opts: { id?: string; publish?: boolean } = {}) {
  const id = opts.id ?? uid(`e2e-${type}-`)
  const actions: unknown[] = [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } }]
  if (opts.publish) actions.push({ actionType: 'sanity.action.document.publish', publishedId: id })
  const res = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions } })
  if (!res.ok()) throw new Error(`create ${type} failed: ${res.status()} ${await res.text()}`)
  return id
}

/**
 * 0.37 (TES-374): tests that change or depend on the server's LLM (Server admin › AI) run one at a time across workers: a lock
 * directory in e2e/.tmp, taken with mkdir (atomic) and released in a finally block. A lock older than two minutes (a
 * crashed worker) is taken over.
 */
export async function withInstanceLlm<T>(fn: () => Promise<T>): Promise<T> {
  return withLock('instance-llm', 'the Server admin › AI lock', fn)
}

/** TES-483: tests that change the demo admin's own profile run one at a time across workers (desktop and phone run the same test). */
export async function withAdminProfile<T>(fn: () => Promise<T>): Promise<T> {
  return withLock('admin-profile', 'the demo admin\'s profile lock', fn)
}

/** TES-518: tests that arrange the demo admin's dashboards run one at a time across workers (desktop and phone run the same test). */
export async function withDashboardLayout<T>(fn: () => Promise<T>): Promise<T> {
  return withLock('dashboard-layout', 'the demo admin\'s dashboard lock', fn)
}

async function withLock<T>(name: string, what: string, fn: () => Promise<T>): Promise<T> {
  const dir = join(TMP, `${name}-${seeded.port}.lock`)
  const until = Date.now() + 90_000
  for (;;) {
    try { mkdirSync(dir); break } catch {
      try { if (Date.now() - statSync(dir).mtimeMs > 120_000) { rmSync(dir, { recursive: true, force: true }); continue } } catch { continue }
      if (Date.now() > until) throw new Error(`Another test holds ${what} for too long`)
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  try { return await fn() } finally { rmSync(dir, { recursive: true, force: true }) }
}

/**
 * Keyboard reorder with a dnd-kit drag handle: Space, the arrow keys, Space. Each step waits for its condition instead of
 * a fixed delay (which raced under load):
 *  - the pick-up: the handle is aria-pressed (the drag is active), and one timer turn of the page later the keyboard
 *    sensor listens (it adds its keydown listener in a setTimeout(0) when the drag starts; timers run in order);
 *  - each move: dnd-kit's live region of this drag names another droppable area (a page can have several regions, and
 *    one may still hold an earlier drag's text), and the move's transform transition has ended (a drop key during it is
 *    ignored).
 */
export async function keyboardReorder(page: Page, handle: Locator, keys: ('ArrowUp' | 'ArrowDown')[]) {
  const regions = page.locator('[id^="DndLiveRegion"]')
  const announced = () => regions.evaluateAll((els) => els.map((e) => e.textContent ?? ''))
  const settled = () => page.evaluate(() => !document.getAnimations().some((a) => a instanceof CSSTransition && a.transitionProperty === 'transform' && a.playState === 'running'))
  await handle.focus()
  await page.keyboard.press('Space')
  await expect(handle).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => new Promise((r) => setTimeout(r, 0)))
  for (const key of keys) {
    const before = await announced()
    await page.keyboard.press(key)
    const moved = (t: string) => { const m = /item (\S+) was moved over droppable area (\S+?)\.?$/.exec(t.trim()); return !!m && m[1] !== m[2] }
    await expect.poll(async () => (await announced()).some((t, i) => t !== before[i] && moved(t))).toBe(true)
    await expect.poll(settled).toBe(true)
  }
  await page.keyboard.press('Space') // the drop: the caller checks the new order (a handle's name may hold its position)
}
