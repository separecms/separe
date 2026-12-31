// TES-518, TES-640, TES-725: dashboards are role-aware; a project admin arranges the project dashboard (edit mode:
// dashboard-edit.spec.ts). The demo project's dashboard is defined in code (src/cli/seed/dashboard.ts, deployed as
// examples/next-site's separe.config.ts does), so the Studio shows it read-only with a Managed in code notice: Today, editor
// first (TES-801: tasks, recently edited, a team note, Submissions, then Getting started and the documents that cannot be
// published; no Quick links, they are off by default),
// Blog (Query widgets on the demo's saved views as numbers, a chart, a list and a table, and the publishing calendar as
// a View widget) on the Overview tab, and the Site health tab for developers (API, activity, Project health, Backups,
// webhook deliveries and the plugins' widgets; TES-817 tabs, the open tab in the address).
// Each widget takes its width of a 12-column grid on a desktop; at 375 px they stack in the dashboard's order, without
// horizontal scroll. An editor sees the Overview tab only, without the technical widgets, and no Edit dashboard; a
// developer sees both tabs. A plugin
// widget (reading-time's Longest reads) shows where its plugin is on and draws the data of its server provider, on a
// project with the default dashboard. The instance dashboard on All organizations shows the server's health, backups,
// disk and storage, and updates.
// The Intro banner opens the Overview: what the Demo site is, its picture from the media library and two buttons; the
// primary one opens the posts.
// The Getting started checklist is driven through a mocked /onboarding (the demo project is shared by parallel specs):
// every open step on a new project, compact once half of them are done, hidden and restored per person.
// The organization dashboard's widgets are covered by org-home.spec.ts. Tests that read the demo project's arranged
// dashboard hold the dashboard lock (dashboard-edit.spec.ts changes it; desktop and phone run in parallel).
import { test, expect, studio, seeded, adminApi, withDashboardLayout, PID } from '../support/fixtures.ts'
import type { Browser, Page } from '@playwright/test'

const DASHBOARD = studio('/dashboard')
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const desktop = (page: Page) => (page.viewportSize()?.width ?? 1440) >= 1024
const grid = (page: Page) => page.getByTestId('dashboard-grid')
/** The ids of the widgets the dashboard shows, in their order. */
const widgets = (page: Page) => grid(page).locator('[data-widget]').filter({ visible: true }).evaluateAll((els) => els.map((e) => e as HTMLElement).sort((a, b) => Number(a.dataset.order) - Number(b.dataset.order)).map((e) => e.dataset.widget!))
const cell = async (page: Page, id: string) => (await grid(page).locator(`[data-widget="${id}"]`).boundingBox())!
/** Widgets that show only while they matter (the project's setup, invalid documents, tasks waiting). */
const SOMETIMES = new Set(['getting-started', 'publish-blockers', 'tasks'])

interface Item { id: string; title: string; done: boolean; adminOnly: boolean; person?: { steps: { what: string; done: boolean }[] } }
interface Onboarding { items: Item[]; done: number; total: number; complete: boolean; dismissed: boolean; dismissedAt: string | null }

/** Serves the project's real checklist with the first `done` steps done, and the first of a person's steps in each; PUT { dismissed } is kept in the page only. */
async function mockOnboarding(page: Page, done: number) {
  let state: Onboarding | null = null
  await page.route('**/v1/projects/*/onboarding', async (route) => {
    if (!state) {
      const real = await (await route.fetch()).json() as Onboarding
      const items = real.items.map((i, n) => ({ ...i, done: n < done, ...(i.person ? { person: { ...i.person, steps: i.person.steps.map((s, k) => ({ ...s, done: k === 0 })) } } : {}) }))
      state = { ...real, items, done, total: items.length, complete: false, dismissed: false, dismissedAt: null }
    }
    if (route.request().method() === 'PUT') state = { ...state, dismissed: !!route.request().postDataJSON().dismissed }
    await route.fulfill({ json: state })
  })
}

test('project dashboard: the demo\'s sections, the widths of a 12-column grid on a desktop, one column on a phone', async ({ page }) => withDashboardLayout(async () => {
  await page.goto(DASHBOARD)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(grid(page)).toHaveAttribute('data-layout', 'sections')
  await expect(page.getByTestId('dashboard-recent').getByRole('link').first()).toBeVisible()

  // The tabs, the sections and the order of their widgets.
  const tabs = page.getByTestId('dashboard-tabs')
  await expect(tabs.getByRole('tab')).toHaveText(['Overview', 'Site health'])
  await expect(page.getByTestId('dashboard-tab-overview')).toHaveAttribute('aria-selected', 'true')
  await expect(grid(page).getByRole('heading', { level: 2, name: 'Today' })).toBeVisible()
  await expect(grid(page).getByRole('heading', { level: 2, name: 'Blog' })).toBeVisible()
  expect((await widgets(page)).filter((id) => !SOMETIMES.has(id))).toEqual(['intro', 'recently-edited', 'text', 'submissions', 'upcoming', 'comments-for-you', 'content-stats', 'query', 'query', 'query', 'query', 'query', 'view'])
  await expect(page.getByTestId('dashboard-quick-links')).toHaveCount(0) // TES-801: off by default
  // TES-879: Needs you is the Inbox's one count: the widget and the bell say the same number.
  await expect(page.getByTestId('inbox-button')).toHaveAttribute('data-needs', /^\d+$/) // once the counts have loaded
  const needs = Number(await page.getByTestId('inbox-button').getAttribute('data-needs'))
  if (needs > 0) {
    const card = grid(page).locator('[data-widget="tasks"]')
    await expect(card.getByRole('heading', { name: 'Needs you' })).toBeVisible()
    await expect(card.getByTestId('dashboard-needs-count')).toHaveText(`${needs.toLocaleString('en')} ${needs === 1 ? 'item' : 'items'}`)
    await expect(card.getByRole('link', { name: 'Open Inbox' })).toHaveAttribute('href', /\/production\/inbox$/)
  }

  // Defined in code: no Edit dashboard, a notice that says where to change it. The header names the project; Content
  // and Media are in the sidebar.
  const header = page.locator('header', { has: page.getByRole('heading', { level: 1 }) })
  await expect(header.getByRole('link')).toHaveCount(0)
  await expect(page.getByTestId('dashboard-owner-chip')).toHaveText('Managed in code')
  await page.getByTestId('dashboard-owner-chip').click()
  await expect(page.getByTestId('dashboard-owner')).toContainText('separe.config.ts')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('dashboard-edit')).toHaveCount(0)
  await expect(page.getByText('Content types', { exact: true })).toHaveCount(0)

  // The team note (a Text widget with its own heading) and Recently edited.
  const note = page.getByTestId('dashboard-text')
  await expect(note.getByRole('heading', { name: 'Team note' })).toBeVisible()
  await expect(note.getByTestId('dashboard-text-body')).toContainText('This week')
  const recent = page.getByTestId('dashboard-recent')
  await expect(recent.getByRole('heading', { name: 'Recently edited' })).toBeVisible()
  await expect(recent.getByRole('link', { name: 'Open content' })).toHaveAttribute('href', /\/production\/content$/)

  // Submissions is compact: the number of new submissions, at most three forms, the rest behind one link.
  const submissions = page.getByTestId('dashboard-leads')
  await expect(submissions.getByTestId('dashboard-new-leads')).toContainText(/New submissions?\s*\d+/)
  await expect(submissions.getByRole('link', { name: 'Open Submissions' })).toHaveAttribute('href', /\/production\/submissions$/)
  await expect(submissions.locator('li a[href*="/submissions/"]')).toHaveCount(3)

  // Blog: the saved views of posts as numbers, a chart, a list and a table, and the calendar view itself.
  const query = (title: string) => page.getByTestId('dashboard-query').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  await expect(query('Posts').getByTestId('dashboard-query-number')).toHaveText(/^(Documents?|Pages?)\s*\d+$/)
  await expect(query('Posts').getByRole('link', { name: 'Open' })).toHaveAttribute('href', /\/production\/content\/post\?view=all-posts$/)
  await expect(query('Posts per category').getByTestId('dashboard-query-chart').locator('li').first()).toBeVisible()
  await expect(query('Reading list').getByTestId('dashboard-query-list').getByRole('link').first()).toHaveAttribute('href', /\/production\/content\/post\//)
  await expect(query('Latest posts').getByTestId('dashboard-query-table').locator('tbody tr')).toHaveCount(5)
  const calendar = page.getByTestId('dashboard-view')
  await expect(calendar.getByRole('heading', { name: 'Publishing calendar' })).toBeVisible()
  await expect(calendar.getByTestId('linked-view')).toHaveAttribute('data-layout', 'calendar')

  // Site health, a tab of its own (the keyboard reaches it; the address names it): the API card, Project health,
  // Backups, webhook deliveries and the plugins' widgets.
  await page.getByTestId('dashboard-tab-overview').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('dashboard-tab-site-health')).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/[?&]tab=site-health/)
  await expect.poll(async () => (await widgets(page)).filter((id) => !SOMETIMES.has(id))).toEqual(['api', 'activity', 'health', 'backups', 'webhook-deliveries', 'site-status', 'agent-activity', 'seo.score', 'seo-insights.search', 'seo.ai-visibility'])
  await expect(page.getByTestId('dashboard-analytics').getByText('p95 latency')).toBeVisible()
  await expect(page.getByTestId('dashboard-activity').getByRole('link', { name: 'Open activity' })).toHaveAttribute('href', /\/production\/activity$/)
  const health = page.getByTestId('dashboard-health')
  await expect(health.getByTestId('dashboard-health-ok').or(health.getByTestId('dashboard-health-issues').getByRole('link').first())).toBeVisible()
  await expect(page.getByTestId('dashboard-backups').getByTestId('dashboard-backups-body')).toContainText('Last snapshot')
  await expect(page.getByTestId('dashboard-webhook-deliveries').getByText('failed · 404')).toBeVisible()
  await expect(page.getByTestId('seo-score')).toContainText(/average of \d+ pages?/)
  await expect(page.getByTestId('ai-visibility')).toContainText('Citation readiness')
  // TES-817: the purpose widgets: Content at a glance (a stat tile per type), Coming up, Comments for you, the
  // website and the agents' runs. On an arranged dashboard the publish blockers keep their card.
  await expect(page.getByTestId('dashboard-site-status-body')).toContainText('Last publish')
  await expect(page.getByTestId('dashboard-agent-activity-body')).toContainText('Waiting for you')
  await page.getByTestId('dashboard-tab-overview').click()
  await expect(page).not.toHaveURL(/[?&]tab=/)
  const stats = page.getByTestId('dashboard-content-stats')
  await expect(stats.getByTestId('dashboard-content-stat')).toHaveCount(3)
  await expect(stats.getByTestId('dashboard-content-stat').first()).toContainText(/Blog post\s*\d+/)
  await expect(page.getByTestId('dashboard-upcoming').getByRole('heading', { name: 'Coming up' })).toBeVisible()
  await expect(page.getByTestId('dashboard-comments-for-you').getByRole('heading', { name: 'Comments for you' })).toBeVisible()
  await expect(page.getByTestId('dashboard-blockers')).toBeVisible()

  // Widths: halves and a full-width calendar on a desktop; one column on a phone.
  const [a, b, c] = [await cell(page, 'text'), await cell(page, 'recently-edited'), await cell(page, 'submissions')]
  const cal = await cell(page, 'view')
  const main = (await grid(page).boundingBox())!
  if (desktop(page)) {
    for (const w of [a, b, c]) expect(Math.abs(w.width - main.width / 2)).toBeLessThan(20)
    expect(b.y).toBeLessThanOrEqual(a.y) // Recently edited before the team note
    expect(Math.abs(cal.width - main.width)).toBeLessThan(2)
  } else {
    expect(Math.abs(a.x - b.x)).toBeLessThan(2)
    expect(b.y).toBeGreaterThan(a.y + a.height - 1)
    expect(Math.abs(a.width - main.width)).toBeLessThan(2)
  }
  expect(await overflowX(page)).toBeLessThanOrEqual(0)

  // Keyboard: the first row of a widget is reachable and opens its target.
  await recent.getByRole('link', { name: 'Open content' }).focus()
  await page.keyboard.press('Tab')
  await expect(recent.locator('li a').first()).toBeFocused()
}))

test('the Intro: a full-width banner with the eyebrow, the title, Markdown, the image and two buttons; the primary one opens the posts', async ({ page }) => withDashboardLayout(async () => {
  await page.goto(DASHBOARD)
  const intro = page.getByTestId('dashboard-intro')
  await expect(intro).toBeVisible()
  // The card's heading is the title (for screen readers); the banner shows the eyebrow and the title.
  await expect(intro.getByRole('heading', { level: 2, name: 'The Demo site: every feature of Separe in one project' })).toBeAttached()
  await expect(intro.getByTestId('dashboard-intro-eyebrow')).toHaveText('Separe demo')
  await expect(intro.getByTestId('dashboard-text-body').locator('strong').first()).toHaveText('Start here:')
  // The image, resolved for this viewer from the media library, beside the text on a desktop.
  const img = intro.getByTestId('dashboard-intro-image')
  await expect(img).toBeVisible()
  await expect(img).toHaveAttribute('alt', /Studio and the website/)
  await expect.poll(() => img.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0) // lazy: it loads after the card shows
  await expect(intro.getByTestId('dashboard-intro-body')).toHaveAttribute('data-layout', 'image-right')
  if (desktop(page)) {
    const [text, picture] = [await intro.getByTestId('dashboard-intro-title').boundingBox(), await img.boundingBox()]
    expect(picture!.x).toBeGreaterThan(text!.x + text!.width - 1)
    // The whole row of the grid.
    expect(Math.round((await cell(page, 'intro')).width)).toBeGreaterThan(Math.round((await grid(page).boundingBox())!.width) - 4)
  }
  // Two buttons: the primary one first. A body link is a project screen.
  const ctas = intro.getByTestId('dashboard-intro-cta')
  await expect(ctas).toHaveText(['Open the posts', 'Browse the media'])
  await expect(intro.getByRole('link', { name: 'calendar' })).toHaveAttribute('href', /\/production\/calendar$/)
  await ctas.first().focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/production\/content\/post$/)
}))

test('Getting started: every open step on a new project', async ({ page }) => withDashboardLayout(async () => {
  await mockOnboarding(page, 1)
  await page.goto(DASHBOARD)
  const card = page.getByTestId('getting-started')
  await expect(card.getByRole('heading', { name: 'Getting started' })).toBeVisible()
  await expect(card.getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute('aria-valuenow', '1')
  await expect(card.getByTestId('next-step-title')).not.toBeEmpty()
  await expect(card.getByTestId('checklist-rest').locator('> li').first()).toBeVisible() // the other open steps are listed
  await expect(card.getByTestId('checklist-toggle')).toHaveText('Show completed (1)')
  // TES-913: a person's steps are ticked one by one while the step they belong to is open.
  const yours = card.getByTestId('checklist-person-website').getByRole('listitem')
  await expect(yours.nth(0)).toContainText('Done: Create a read token')
  await expect(yours.nth(1)).toContainText('To do: Allow the website')
  // TES-801: after the editor's widgets (tasks, Recently edited, the team note, Submissions), full width.
  const shown = await widgets(page)
  expect(shown.indexOf('getting-started')).toBeGreaterThan(shown.indexOf('recently-edited'))
  await expect(grid(page).locator('[data-widget="getting-started"]')).toHaveAttribute('data-width', '12')
  expect(await overflowX(page)).toBeLessThanOrEqual(0)
}))

test('Getting started: compact once half is done; hidden for the person and restored from the header', async ({ page }) => {
  await mockOnboarding(page, 5)
  await page.goto(DASHBOARD)
  const card = page.getByTestId('getting-started')
  await expect(card.getByTestId('next-step-title')).not.toBeEmpty()
  // Compact: the next step with its action; the other steps on demand.
  await expect(card.getByTestId('checklist-rest')).toHaveCount(0)
  const toggle = card.getByTestId('checklist-toggle')
  await expect(toggle).toHaveText(/^Show all steps \(\d+ more to do, 5 completed\)$/)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(card.getByTestId('checklist-rest').locator('> li').first()).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(0)

  // Hide it: the card goes (the grid closes the gap) and the header offers it back.
  await card.getByRole('button', { name: 'Hide the checklist' }).click()
  await expect(card).toHaveCount(0)
  expect(await widgets(page)).not.toContain('getting-started')
  const restore = page.getByTestId('getting-started-restore')
  await expect(restore).toContainText('5/')
  await restore.click()
  await expect(page.getByTestId('getting-started')).toBeVisible()
  await expect(restore).toHaveCount(0)
})

test('role-aware: an editor sees the Overview tab without the technical widgets, and no Edit dashboard; a developer sees both tabs', async ({ browser }) => withDashboardLayout(async () => {
  // Mira is an editor of the Demo site: no analytics, no activity log, no webhooks.
  const mira = await signIn(browser, 'mira@example.com')
  try {
    await mira.goto(DASHBOARD)
    await expect(mira.getByTestId('dashboard-recent').getByRole('link').first()).toBeVisible()
    const order = (await widgets(mira)).filter((id) => !SOMETIMES.has(id))
    expect(order).toEqual(['intro', 'recently-edited', 'text', 'submissions', 'upcoming', 'comments-for-you', 'content-stats', 'query', 'query', 'query', 'query', 'query', 'view'])
    // One tab for her role: no tab bar, and a link to Site health answers the Overview.
    await expect(mira.getByTestId('dashboard-tabs')).toHaveCount(0)
    await mira.goto(`${DASHBOARD}?tab=site-health`)
    await expect(mira.getByTestId('dashboard-recent').getByRole('link').first()).toBeVisible()
    await expect(grid(mira).locator('[data-widget="api"]')).toHaveCount(0)
    await expect(mira.getByTestId('dashboard-edit')).toHaveCount(0)
    await expect(mira.getByTestId('dashboard-owner')).toHaveCount(0) // where it is defined is for admins and developers
    expect(await overflowX(mira)).toBeLessThanOrEqual(0)
  } finally { await mira.context().close() }
  // Sam is a developer: both tabs; Site health without the admins' widgets.
  const sam = await signIn(browser, 'sam@example.com')
  try {
    await sam.goto(`${DASHBOARD}?tab=site-health`)
    await expect(sam.getByTestId('dashboard-tabs').getByRole('tab')).toHaveText(['Overview', 'Site health'])
    await expect(sam.getByTestId('dashboard-tab-site-health')).toHaveAttribute('aria-selected', 'true')
    await expect(grid(sam).locator('[data-widget="seo.score"]')).toBeVisible()
    await expect(grid(sam).locator('[data-widget="backups"]')).toHaveCount(0) // a project admin's
  } finally { await sam.context().close() }
}))

test('a plugin widget: Longest reads shows where its plugin is on and draws its server data', async ({ page }) => {
  const acme = seeded.organizations?.acme?.projectId
  test.skip(!acme, 'the seed has no Acme project')
  const api = await adminApi()
  const on = await api.patch(`/v1/projects/${acme}/plugins`, { data: { plugins: { 'reading-time': true } } })
  expect(on.ok()).toBeTruthy()
  try {
    await page.goto(`/admin/p/${acme}/production/dashboard`)
    const card = page.getByTestId('plugin-widget-reading-time-longest-reads')
    await expect(card.getByRole('heading', { name: 'Longest reads' })).toBeVisible()
    await expect(card.getByTestId('longest-reads').or(card.getByText('No text to count yet'))).toBeVisible()
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
  } finally {
    await api.patch(`/v1/projects/${acme}/plugins`, { data: { plugins: { 'reading-time': false } } })
    await api.dispose()
  }
})

test('Server admin › Modules & plugins: the plugins that add dashboard widgets say so, and a search finds them', async ({ page }) => {
  await page.goto('/admin/instance/plugins')
  const list = page.getByTestId('plugins-list')
  await expect(list.locator('[data-plugin="reading-time"]').getByTestId('plugin-kind-widgets')).toHaveText('Dashboard widgets')
  await expect(list.locator('[data-plugin="color-palette"]').getByTestId('plugin-kind-widgets')).toHaveCount(0)
  // modules-ui: the search covers what a plugin adds (the Widgets filter became a badge and a search word).
  await page.getByRole('textbox', { name: 'Search plugins' }).fill('widgets')
  await expect(list.getByText('Reading time', { exact: true })).toBeVisible()
  await expect(list.getByText('Color palette', { exact: true })).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(0)
})

test('the instance dashboard on Server admin › Health: backups, disk and storage, and updates; the homes link there', async ({ page }) => {
  // TES-823: All organizations has no server cards, only the link while something needs attention.
  await page.goto('/admin/organizations')
  await expect(page.getByTestId('project-groups')).toBeVisible()
  await expect(page.getByTestId('instance-dashboard')).toHaveCount(0)
  const attention = page.getByTestId('server-attention')
  if (await attention.count()) await expect(attention).toHaveAttribute('href', /\/instance\/health$/)
  await page.goto('/admin/instance/health')
  const dash = page.getByTestId('instance-dashboard')
  await expect(dash.getByRole('heading', { name: 'Setup, backups, disk and updates' })).toBeVisible()
  await expect(dash.getByTestId('instance-health')).toHaveCount(0) // the page has every check itself
  await expect(dash.getByTestId('instance-backups-body')).toContainText('Last server backup')
  await expect(dash.getByTestId('instance-updates-body')).toContainText('Running')
  // TES-661: Disk and storage: the data disk, the database and the media in use.
  const storage = dash.getByTestId('instance-storage-body')
  await expect(storage).toContainText(/Data (and backups )?disk/)
  await expect(storage).toContainText(/SQLite|Postgres/)
  await expect(dash.getByTestId('instance-storage').getByRole('link', { name: 'Stored files' })).toHaveAttribute('href', /\/instance\/database\/files$/)
  await expect(dash.getByRole('button', { name: 'Customize' })).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(0)
})

async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: 'demo' } })
  expect(r.ok(), `sign in as ${email}`).toBeTruthy()
  return ctx.newPage()
}
