// TES-808: the Studio's error and state screens. The whole Studio failing (the server down or answering 5xx) shows one
// calm state in the sign-in frame with Try again, a quiet automatic retry and the support details; an unknown address,
// a project that does not exist, a screen the role may not open and a module that is off each read as their own state
// with the right next step; a list that fails shows the one in-screen ErrorState; the Studio loading shows the faded
// mark. Failures are simulated with request interception, so the shared e2e server is never changed.
import { test, expect, studio, uid, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

const DEMO_HEADING = { name: 'Demo site', level: 1 } as const

/** GET /v1/projects/<demo> answers 500 while `state.fail` is true; returns the state to flip. */
async function failProject(page: Page) {
  const state = { fail: true }
  await page.route((u) => u.pathname === `/v1/projects/${PID}`, (route) => {
    if (route.request().method() !== 'GET' || !state.fail) return route.fallback()
    return route.fulfill({ status: 500, headers: { 'x-request-id': 'e2e-req-808' }, json: { error: { code: 'internal_error', message: 'Stand-in failure' } } })
  })
  return state
}

/** The project as GET /v1/projects/<demo> answers it, changed by `patch`. */
async function patchProject(page: Page, patch: (body: Record<string, any>) => Record<string, any>) {
  await page.route((u) => u.pathname === `/v1/projects/${PID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    await route.fulfill({ response: res, json: patch(await res.json()) })
  })
}

test('the whole Studio failing: one calm state, Details with Copy, and Try again recovers', async ({ page }) => {
  const state = await failProject(page)
  await page.goto(studio('/dashboard'))
  const screen = page.getByTestId('full-page-state')
  // A 5xx is retried twice by the query before the state shows.
  await expect(screen).toHaveAttribute('data-state', 'server', { timeout: 15_000 })
  const heading = screen.getByRole('heading', { level: 1, name: 'The server ran into a problem' })
  await expect(heading).toBeFocused() // the focus lands on the state's heading
  await expect(screen.getByRole('link', { name: 'All projects' })).toHaveAttribute('href', '/admin/projects')
  await expect(page.locator('[data-auth-frame]')).toBeVisible() // the sign-in family's frame, outside the app shell

  // Details: the error code, the status and the server's request id, and Copy details puts them on the clipboard.
  await screen.getByRole('button', { name: 'Details' }).click()
  await expect(screen.locator('[data-detail="Error"]')).toHaveText('internal_error')
  await expect(screen.locator('[data-detail="Status"]')).toHaveText('500')
  await expect(screen.locator('[data-detail="Request id"]')).toHaveText('e2e-req-808')
  await screen.getByTestId('state-copy-details').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Request id: e2e-req-808')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`Address: /admin/p/${PID}/production/dashboard`)

  // The server is back: Try again opens the project without a reload.
  state.fail = false
  await page.evaluate(() => { (window as any).__sameDocument = true })
  await screen.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible()
  expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true)
})

test('the whole Studio recovers by itself when the server comes back', async ({ page }) => {
  const state = await failProject(page)
  await page.goto(studio('/dashboard'))
  await expect(page.getByTestId('full-page-state')).toHaveAttribute('data-state', 'server', { timeout: 15_000 })
  await expect(page.getByTestId('state-note')).toContainText(/Trying again in \d+ s/)
  state.fail = false
  // The first automatic retry comes 5 s after the failure, without a click or a reload.
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible({ timeout: 15_000 })
})

test('a project that does not exist (or that the person may not open) says so, with All projects', async ({ page }) => {
  await page.goto('/admin/p/nosuchpx/production/dashboard')
  const screen = page.getByTestId('full-page-state')
  await expect(screen).toHaveAttribute('data-state', 'not_found')
  await expect(screen.getByRole('heading', { level: 1, name: 'Project not found' })).toBeFocused()
  await expect(screen).toContainText('“nosuchpx”')
  await expect(screen.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await screen.getByRole('link', { name: 'All projects' }).click()
  await expect(page).toHaveURL(/\/admin\/(projects|organizations\/)/)
})

test('an unknown address: inside a project and anywhere else in the Studio', async ({ page }) => {
  await page.goto(studio('/no-such-screen'))
  const inProject = page.getByTestId('full-page-state')
  await expect(inProject).toHaveAttribute('data-state', 'unknown_address')
  await expect(inProject.getByRole('heading', { level: 1, name: 'Page not found' })).toBeFocused()
  await expect(page.getByRole('navigation', { name: 'Project' })).toBeVisible() // centred in the content area of the shell
  await inProject.getByRole('link', { name: 'Go to the dashboard' }).click()
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible()

  await page.goto('/admin/no-such-page')
  const outside = page.getByTestId('full-page-state')
  await expect(outside.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
  await expect(outside.getByRole('link', { name: 'Go to the Studio' })).toHaveAttribute('href', /^\/admin\/?$/)
})

test('no access: a screen the role may not open names the permission and the way back', async ({ page }) => {
  await patchProject(page, (b) => ({ ...b, role: 'viewer', permissions: ['content:read'] }))
  await page.goto(studio('/schema'))
  const panel = page.locator('[data-state="no_access"]')
  await expect(panel).toContainText('Your role cannot open Schema')
  await expect(panel.getByTestId('role-off')).toContainText('schema:write')
  await panel.getByRole('link', { name: 'Go to the dashboard' }).click()
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible()
})

test('module off: the page says so, with Turn on for an admin and the way back', async ({ page }) => {
  await patchProject(page, (b) => ({ ...b, modules: (b.modules as { name: string }[]).map((m) => (m.name === 'calendar' ? { ...m, enabled: false, source: 'project' } : m)) }))
  await page.goto(studio('/calendar'))
  const panel = page.locator('[data-state="module_off"]')
  await expect(panel.getByTestId('module-off')).toHaveAttribute('data-module', 'calendar')
  await expect(panel).toContainText('calendar is off') // "Publishing calendar is off"
  await expect(panel.getByRole('link', { name: 'Turn on' })).toHaveAttribute('href', `/admin/p/${PID}/production/settings/plugins#modules`)
  await expect(panel.getByRole('link', { name: 'Go to the dashboard' })).toBeVisible()
})

test('a list that fails shows the one in-screen error; Try again loads it', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible()
  let fail = true
  await page.route((u) => u.pathname.startsWith(`/p/${PID}/v1/releases/`), (route) => (fail
    ? route.fulfill({ status: 500, json: { error: { code: 'internal_error', message: 'Stand-in failure' } } })
    : route.fallback()))
  await page.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: 'Releases', exact: true }).click()
  const error = page.getByTestId('error-state').first()
  await expect(error).toHaveAttribute('data-state', 'server', { timeout: 15_000 })
  await expect(error).toHaveAttribute('role', 'alert')
  await expect(error).toContainText('The server ran into a problem')
  await expect(error).toContainText('Stand-in failure') // the server's own words stay
  await expect(error.getByRole('button', { name: 'Details' })).toBeVisible()
  fail = false
  await error.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('error-state')).toHaveCount(0)
})

test('a screen whose code fails to download after an update says to reload the page', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible()
  await page.route(/\/admin\/assets\/ReleasesPage-[^/]*\.js$/, (route) => route.fulfill({ status: 404, body: 'gone' }))
  await page.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: 'Releases', exact: true }).click()
  const screen = page.getByTestId('full-page-state')
  await expect(screen).toHaveAttribute('data-state', 'outdated')
  await expect(screen.getByRole('heading', { level: 1, name: 'The Studio was updated' })).toBeFocused()
  await expect(screen.getByRole('button', { name: 'Reload the page' })).toBeVisible()
  // Another screen works again: the boundary resets when the address changes.
  await screen.getByRole('link', { name: 'Go to the dashboard' }).click()
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible()
})

test('the Studio loading: the faded mark and "Loading", announced as a status', async ({ page }) => {
  await page.route((u) => u.pathname === `/v1/projects/${PID}`, () => { /* held */ })
  await page.goto(studio('/dashboard'))
  const loading = page.getByRole('status').filter({ hasText: 'Loading the Studio' })
  await expect(loading).toBeVisible()
  await expect(loading).toHaveAttribute('data-shown', 'true') // after 300 ms
  await expect(loading.locator('svg').first()).toBeVisible()
})

// ---------------------------------------------------------------------------------------------------------- TES-809

test('offline: one quiet bar while the connection is gone; it goes away and the data refreshes when it is back', async ({ page, context }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', DEMO_HEADING)).toBeVisible()
  await expect(page.getByTestId('connection-bar')).toHaveCount(0)
  await context.setOffline(true)
  const bar = page.getByTestId('connection-bar')
  await expect(bar).toHaveAttribute('data-state', 'offline')
  await expect(bar).toContainText('You are offline. Changes wait until the connection is back.')
  await expect(page.getByTestId('connection-status')).toHaveAttribute('role', 'status') // announced, not an alert
  await expect(page.locator('html')).toHaveAttribute('data-connection', 'offline') // placeholders stop pulsing
  const refreshed = page.waitForRequest((r) => r.url().includes(`/p/${PID}/`) || r.url().includes(`/v1/projects/${PID}`))
  await context.setOffline(false)
  await expect(page.getByTestId('connection-bar')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveAttribute('data-connection', /./)
  await refreshed // the screen's data is fetched again
})

test('a failed save: the compact action error with the server’s words, the code, the hint and Details', async ({ page }) => {
  await page.route((u) => u.pathname === '/v1/instance/search-engines', (route) => (route.request().method() === 'PATCH'
    ? route.fulfill({ status: 409, headers: { 'x-request-id': 'e2e-req-809' }, json: { error: { code: 'settings_conflict', message: 'Someone else saved these settings', hint: 'Reload the page, then save again' } } })
    : route.fallback()))
  await page.goto('/admin/instance/site#search-engines')
  await page.getByTestId('search-engines-hide-media').click()
  await page.getByTestId('search-engines-save').click()
  const error = page.getByTestId('action-error')
  await expect(error).toHaveAttribute('role', 'alert')
  await expect(error).toContainText('Someone else saved these settings')
  await expect(error.getByTestId('action-error-code')).toHaveText('settings_conflict')
  await expect(error).toContainText('Reload the page, then save again')
  // TES-813: in the card of the Save button, not at the end of the page.
  await expect(page.locator('section').filter({ has: page.getByTestId('search-engines-save') }).getByTestId('action-error')).toBeVisible()
  await error.getByRole('button', { name: 'Details' }).click()
  await expect(page.locator('[data-detail="Request id"]')).toHaveText('e2e-req-809')
  await page.getByTestId('state-copy-details').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Error: settings_conflict')
})

test('a plugin that crashes: a compact notice with its name, Try again and Details; the rest of the editor works', async ({ page, api }) => {
  const res = await api.post('/v1/projects', { data: { name: uid('Plugin crash ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  expect((await api.patch(`/v1/projects/${pid}/plugins`, { data: { plugins: { 'studio-points-example': true } } })).ok()).toBeTruthy()
  const schema = { types: [{ name: 'article', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }
  expect((await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema } })).status()).toBe(200)
  const id = uid('article-')
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'article', title: 'Crash test' } }] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  // The fixture plugin's Outline view throws while it draws.
  await page.route(/\/admin\/plugins\/studio-points-example\/.*\.js(\?.*)?$/, async (route) => {
    const body = (await (await route.fetch()).text()).replace("types: ['article'], component: (", "types: ['article'], component: () => { throw new Error('Outline broke') }, unused: (")
    await route.fulfill({ status: 200, contentType: 'text/javascript', body })
  })
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  await page.getByRole('tab', { name: 'Outline' }).click()
  const crash = page.getByTestId('plugin-crash')
  await expect(crash).toHaveAttribute('role', 'alert')
  await expect(crash).toContainText('The “studio-points-example” plugin stopped working')
  await expect(crash).toContainText('the “Outline” view')
  await expect(crash.getByRole('button', { name: 'Try again' })).toBeVisible()
  await crash.getByRole('button', { name: 'Details' }).click()
  await expect(page.locator('[data-detail="Message"]')).toHaveText('Outline broke')
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'Editor' }).click()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Crash test')
})

test('an unknown section of Settings: Page not found inside Settings, with the way back', async ({ page }) => {
  await page.goto(studio('/settings/no-such-section'))
  const screen = page.getByTestId('section-not-found')
  await expect(screen).toHaveAttribute('data-state', 'unknown_address')
  await expect(screen.getByRole('heading', { name: 'Page not found' })).toBeFocused()
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible()
  await screen.getByRole('link', { name: 'Go to Settings' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/settings(/[a-z-]+)?$`))
  await expect(page.getByTestId('section-not-found')).toHaveCount(0)
})
