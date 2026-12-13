// WS-O, 0.14, TES-396 (0.42), TES-517 (B15): the first-run setup wizard on a fresh instance (desktop: the "empty"
// server, 375 px: "empty2"; both store the address as a setting, as the installer does): the setup token, the account
// and the site address (a check that names the cause, resumable after a reload, kept for now). Then the dashboard,
// where the server's Getting started checklist lists what the wizard no longer asks: email, the first project and
// backups; the first project is created from it. Then Server admin › Site address: a failing check, the review with what the change affects,
// a real change to another address of the same server, and the locked state on a server with SEPARE_PUBLIC_URL.
// Site address guard: the page is read-only first, the change is collapsed at the bottom and asks for the password.
// Screenshots of each step go to test-results/ for the visual pass.
import { test, expect, servers, seeded } from '../support/fixtures.ts'
import { request as playwrightRequest, type Page, type TestInfo } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] } })

async function noHorizontalScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }))
  expect(scroll, 'no horizontal scroll').toBeLessThanOrEqual(width)
}
async function shot(page: Page, info: TestInfo, name: string) {
  await noHorizontalScroll(page)
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true })
}

// TES-540: on a slow start (seen on Postgres), GET /v1/auth/me answers at once (no session, no database) while
// GET /v1/auth/status waits for the database. The Studio used to send the visitor to /admin/login first and to
// /admin/setup only when the status came, so a status slower than the assertion timeout left the spec on the sign-in
// page. Now a signed-out visit waits for both answers and goes straight to the wizard. Nothing is saved here.
test('a signed-out visit to a server without users goes straight to the setup wizard, however slow the status is', async ({ page }, info) => {
  const server = info.project.name === 'mobile' ? servers.empty2 : servers.empty
  const status = await (await page.request.get(`${server.url}/v1/auth/status`)).json()
  test.skip(!status.needsSetup, 'this instance was already set up by an earlier run')
  const visited: string[] = []
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname) })
  await page.route('**/v1/auth/status', async (route) => { await new Promise((r) => setTimeout(r, 2_000)); await route.continue() })
  await page.goto(`${server.url}/admin/`)
  await expect(page.getByRole('heading', { name: 'Setup token', level: 1 })).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/setup$/)
  expect(visited, 'never the sign-in page on the way').not.toContain('/admin/login')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('setup wizard: token, account, site address; the checklist on the dashboard takes over; then Server admin › Site address', async ({ page }, info) => {
  test.setTimeout(120_000)
  const server = info.project.name === 'mobile' ? servers.empty2 : servers.empty
  const status = await (await page.request.get(`${server.url}/v1/auth/status`)).json()
  test.skip(!status.needsSetup, 'this instance was already set up by an earlier run')

  // 1 The setup token, checked on its own. TES-540: wait for the wizard itself (the first status read on a cold
  // Postgres server can take longer than the default timeout).
  await page.goto(`${server.url}/admin/`)
  await expect(page.getByRole('heading', { name: 'Setup token', level: 1 })).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveURL(/\/admin\/setup$/)
  await expect(page.getByText('Step 1 of 3')).toBeVisible()
  // TES-804: the wizard sits in the sign-in family's frame (the lockup in the top bar), its step in one card.
  await expect(page.locator('[data-auth-frame] header').getByRole('img', { name: 'Separe' })).toBeVisible()
  await expect(page.getByTestId('wizard-step-token')).toHaveAttribute('data-auth-card')
  await expect(page.getByLabel('Setup token')).toBeFocused()
  // TES-758: the hint says where this server's token is. The test servers set SEPARE_SETUP_TOKEN in the environment
  // (no .env file, no container): the variable is named, a file and Docker are not.
  const hint = page.getByTestId('setup-token-hint')
  expect(status.setup.tokenSource).toBe('env')
  await expect(hint).toContainText('SEPARE_SETUP_TOKEN')
  if (status.setup.runsIn === 'other') { await expect(hint).not.toContainText('.env'); await expect(hint).not.toContainText('docker') }
  await shot(page, info, '01-token')
  await page.getByLabel('Setup token').fill('not-the-token')
  await page.getByTestId('token-continue').click()
  await expect(page.getByRole('alert')).toContainText('Wrong setup token')
  await expect(page.getByRole('alert')).toContainText('SEPARE_SETUP_TOKEN') // the same words as the hint
  await page.getByLabel('Setup token').fill(server.setupToken!)
  await page.getByTestId('token-continue').click()

  // 2 The account: a weak password keeps the button disabled.
  await expect(page.getByRole('heading', { name: 'Your account', level: 1 })).toBeVisible()
  await page.getByLabel('Your name').fill('E2E Owner')
  await page.getByLabel('Email').fill(`owner-${info.project.name}@example.com`)
  await page.getByLabel('Password', { exact: true }).fill('password1')
  await expect(page.getByRole('button', { name: 'Create my account' })).toBeDisabled()
  await page.getByLabel('Password', { exact: true }).fill('orbit-lantern-quiet-maple7')
  await expect(page.getByText('Strong')).toBeVisible()
  await shot(page, info, '02-account')
  await page.getByRole('button', { name: 'Create my account' }).click()

  // 3 The site address: a domain without DNS is explained, the step survives a reload, the address is kept for now.
  await expect(page.getByRole('heading', { name: 'Site address', level: 1 })).toBeVisible()
  await expect(page.getByText('Step 3 of 3')).toBeVisible()
  await expect(page.getByTestId('wizard-step-site')).toContainText(server.url)
  await expect(page.getByLabel('Domain')).toBeFocused() // TES-730: the step starts in its field, like steps 1 and 2
  await page.getByLabel('Domain').fill('cms.example.test')
  await page.getByTestId('wizard-site-check').click()
  const result = page.getByTestId('site-check-result')
  await expect(result).toHaveAttribute('data-cause', 'no_dns')
  await expect(result).toContainText('No DNS record yet')
  await expect(page.getByTestId('wizard-site-use')).toBeDisabled()
  // TES-440: after a check, the skip options are offered; skipping the checks would allow the change.
  // TES-825: folded under "Behind a proxy?" (no proxy was seen).
  await expect(page.getByTestId('wizard-site-options')).toHaveCount(0)
  await page.getByTestId('wizard-proxy-toggle').click()
  await expect(page.getByTestId('wizard-site-options')).toContainText('Skip the certificate')
  await page.getByTestId('wizard-skip-checks').click()
  await expect(page.getByTestId('wizard-site-use')).toBeEnabled()
  await page.getByTestId('wizard-skip-checks').click()
  await expect(page.getByTestId('wizard-site-use')).toBeDisabled()
  await shot(page, info, '03-site')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Site address', level: 1 })).toBeVisible()
  await page.getByTestId('wizard-skip').click()

  // The wizard is over. TES-823: the home says the server needs attention; Server admin › Health has Getting started,
  // which lists the rest: email is next, then the first project and backups.
  await expect(page).toHaveURL(/\/admin\/(projects|organizations\/[^/]+)$/)
  await expect(page.getByTestId('server-attention')).toContainText(/Server needs attention \(\d+\)/)
  await page.getByTestId('server-attention').click()
  await expect(page).toHaveURL(/\/admin\/instance\/health$/)
  const checklist = page.getByTestId('server-getting-started')
  await expect(checklist).toContainText('1 of 4 done') // the address was kept: a decision
  await expect(checklist.getByTestId('next-step-title')).toHaveText('Send real email')
  await expect(checklist.getByTestId('checklist-email').getByRole('link', { name: 'Set up email' })).toHaveAttribute('href', /\/admin\/instance\/email$/)
  await expect(checklist.getByTestId('checklist-backups').getByRole('link', { name: 'Set up' })).toHaveAttribute('href', /\/admin\/instance\/backups\/settings$/)
  await expect(checklist.getByTestId('checklist-site_address')).toHaveCount(0)
  await expect(checklist.getByTestId('checklist-email')).not.toContainText('capture') // TES-758: plain words, not the transport's name
  await shot(page, info, '04-checklist')
  // TES-758: the checklist asks for the first project, so the projects list does not ask again in a card of its own.
  await page.goto(`${server.url}/admin/projects`)
  await expect(page.getByTestId('first-project')).toHaveCount(0)
  await expect(page.getByTestId('org-projects-empty')).toBeVisible()
  // The wizard does not open again.
  await page.goto(`${server.url}/admin/`)
  await expect(page).not.toHaveURL(/\/setup$/)
  // Agents read the same checklist (GET /v1/instance/setup, the MCP tool get_instance_status).
  const setup = await (await page.request.get(`${server.url}/v1/instance/setup`)).json()
  expect(setup.active).toBe(false)
  expect(setup.checklist.items.map((i: { id: string; done: boolean }) => [i.id, i.done])).toEqual([['site_address', true], ['email', false], ['project', false], ['backups', false]])

  // The first project, from the checklist on Server admin › Health: a name (with "Let an agent create it" beside it).
  await page.goto(`${server.url}/admin/instance/health`)
  await page.getByTestId('server-getting-started').getByTestId('checklist-project').getByRole('link', { name: 'Set up' }).click()
  await expect(page.getByRole('heading', { name: 'New project', level: 1 })).toBeVisible()
  await expect(page.getByTestId('agent-create')).toContainText('create_project')
  await page.getByLabel('Project name').fill('E2E company')
  await shot(page, info, '05-project')
  await page.getByTestId('create-project').click()

  // The project's dashboard, with the project's own checklist.
  await expect(page.getByRole('heading', { name: 'E2E company', level: 1 })).toBeVisible()
  await expect(page.getByTestId('getting-started')).toBeVisible()
  await expect(page.getByTestId('next-step-title')).toHaveText('Define your content model')
  // Back on Server admin › Health the server's checklist moved on; hiding it is per person.
  await page.goto(`${server.url}/admin/instance/health`)
  await expect(page.getByTestId('server-getting-started')).toContainText('2 of 4 done')
  await page.getByTestId('server-getting-started').getByRole('button', { name: 'Hide the checklist' }).click()
  await expect(page.getByTestId('server-getting-started')).toHaveCount(0)
  expect((await (await page.request.get(`${server.url}/v1/instance/setup`)).json()).checklist.dismissed).toBe(true)

  // Server admin › Site address: read-only first (the address, its status, project hosts); the change is collapsed at the
  // bottom. Inside: a failing check, the review, then a real change to another address of this same server, confirmed
  // with the password (a wrong one is refused, nothing changes).
  await page.goto(`${server.url}/admin/instance/site`)
  await expect(page.getByRole('heading', { name: 'Site address', level: 1 })).toBeVisible()
  await expect(page.getByTestId('site-current')).toContainText('Setting')
  await expect(page.getByTestId('site-status')).toHaveAttribute('data-state', /^(ok|failed)$/)
  const zone = page.getByTestId('site-change-zone')
  await expect(zone).toHaveAttribute('data-open', 'false')
  await expect(zone).toContainText('Change the site address')
  await expect(page.getByTestId('site-change-form')).toHaveCount(0)
  await expect(page.getByTestId('project-hosts')).toBeVisible()
  await shot(page, info, '08-site-read-only')
  await page.getByTestId('site-change-toggle').click()
  await expect(zone).toHaveAttribute('data-open', 'true')
  // No options (and no empty "Options" line) before there is an address to move to.
  await expect(page.getByTestId('site-change-options')).toHaveCount(0)
  await expect(zone.getByText('Options', { exact: true })).toHaveCount(0)
  await page.getByLabel('New address', { exact: true }).fill('cms.example.test')
  await expect(page.getByTestId('site-change-options')).toContainText('Redirect the old address for')
  await page.getByTestId('site-check').click()
  await expect(page.getByTestId('site-check-result')).toHaveAttribute('data-cause', 'no_dns')
  await page.getByTestId('site-review-button').click()
  await expect(page.getByTestId('site-affects')).toContainText('Studio sign-ins')
  await expect(page.getByTestId('site-change-button')).toBeDisabled()
  await shot(page, info, '09-site-review-failed')
  const other = `http://127.0.0.1:${server.port}`
  await page.getByLabel('New address', { exact: true }).fill(other)
  await page.getByTestId('site-review-button').click()
  await expect(page.getByTestId('site-check-result')).toHaveAttribute('data-ok', 'true')
  await expect(page.getByTestId('site-affects').locator('[data-affect="mcp"]')).toContainText(`${other}/mcp`)
  await page.getByTestId('site-change-button').click()
  const reauth = page.getByTestId('reauth-dialog')
  await expect(reauth).toContainText(`Move to ${other}?`)
  await expect(page.getByTestId('reauth-confirm')).toBeDisabled()
  await reauth.getByLabel('Your password').fill('not-my-password-at-all')
  await page.getByTestId('reauth-confirm').click()
  await expect(reauth.getByRole('alert')).toContainText('The password is wrong')
  await shot(page, info, '10-site-reauth-wrong')
  expect((await (await page.request.get(`${server.url}/v1/instance/site-address`)).json()).url, 'a wrong password changes nothing').toBe(server.url)
  await reauth.getByLabel('Your password').fill('orbit-lantern-quiet-maple7')
  await page.getByTestId('reauth-confirm').click()
  await expect(page.getByTestId('site-changed')).toContainText(`The site address is ${other}`)
  // TES-398: the link carries a one-time sign-in in its fragment: the new address opens signed in, once.
  const link = page.getByTestId('site-open-new')
  await expect(link).toHaveAttribute('href', new RegExp(`^${other.replace(/\./g, '\\.')}/admin/instance/site#handoff=[\\w-]+$`))
  await shot(page, info, '11-site-changed')
  const href = (await link.getAttribute('href'))!
  await page.goto(href)
  await expect(page.getByRole('heading', { name: 'Site address', level: 1 })).toBeVisible()
  await expect(page.getByTestId('site-current')).toContainText(other)
  expect(page.url(), 'the ticket is removed from the address bar').toBe(`${other}/admin/instance/site`)
  // A client without the new session (page.request now carries it, and a signed-in POST needs the CSRF token).
  const fresh = await playwrightRequest.newContext()
  const used = await fresh.post(`${other}/v1/auth/handoff`, { data: { ticket: decodeURIComponent(href.split('#handoff=')[1]) } })
  expect(used.status(), 'the ticket works once').toBe(401)
  expect((await used.json()).error.code).toBe('handoff_invalid')
  await fresh.dispose()
  const after = await (await page.request.get(`${other}/v1/auth/status`)).json()
  expect(after.needsSetup).toBe(false)
})

test('Server admin › Site address is locked while SEPARE_PUBLIC_URL is set', async ({ page }, info) => {
  expect((await page.request.post(`${seeded.url}/v1/auth/login`, { data: seeded.admin })).ok()).toBe(true)
  await page.goto(`${seeded.url}/admin/instance/site`)
  await expect(page.getByRole('heading', { name: 'Site address', level: 1 })).toBeVisible()
  await expect(page.getByTestId('site-url')).toHaveText(seeded.url)
  await expect(page.getByTestId('site-locked')).toContainText('SEPARE_PUBLIC_URL')
  await expect(page.getByTestId('site-change-zone')).toHaveCount(0)
  await expect(page.getByTestId('site-change-form')).toHaveCount(0)
  await shot(page, info, '12-site-locked')
})
