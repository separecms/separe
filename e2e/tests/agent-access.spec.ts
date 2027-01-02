// TES-446: the account connection for agents. Account is a personal dashboard with sections (/account/<section>);
// Account › Connections lists the connections per organization; Connect an agent (one dialog everywhere, TES-517 B13)
// offers the account connection and points robots to the token dialog; Organization settings › API lists the
// connections that reach the organization, revokes them there and turns personal agent access off (in an organization of
// its own, TES-500). Desktop and 375 px.
import { test, expect, uid, studio, seeded, PID } from '../support/fixtures.ts'
import { createHash, randomBytes } from 'node:crypto'

const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
const phone = () => test.info().project.name.includes('mobile')

test('Account: an overview with links to each section; /account/<section> opens one', async ({ page }) => {
  await page.goto('/admin/account')
  await expect(page.getByTestId('account-page')).toBeVisible()
  await expect(page.getByTestId('account-identity')).toBeVisible()
  await expect(page.getByTestId('account-tile-2fa')).toBeVisible()
  await expect(page.getByTestId('account-projects')).toContainText('Demo site')
  expect(await noHorizontalScroll(page)).toBe(true)
  await page.getByTestId('account-tile-connections').click()
  await expect(page).toHaveURL(/\/admin\/account\/connections$/) // TES-628
  // TES-824: the compact card opens the one Connect an agent dialog, a picker by client.
  await page.getByTestId('account-connect').getByRole('button', { name: 'Connect an agent' }).click()
  const connect = page.getByTestId('connect-agent-dialog')
  await connect.locator('[data-client="other"]').click()
  await expect(connect.getByTestId('connect-clients')).toContainText('npx separe agents mcp --url')
  await page.keyboard.press('Escape')
  // Sessions: the active sessions and the sign-in history table.
  if (phone()) {
    // Below lg the account's sections are in the navigation sheet, like Server admin's.
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await page.getByRole('dialog').getByTestId('account-section-sessions').click()
  } else {
    await page.getByTestId('account-section-sessions').click()
  }
  await expect(page).toHaveURL(/\/admin\/account\/sessions$/)
  await expect(page.getByTestId('session-row').first()).toBeVisible()
  await expect(page.getByTestId('sign-in-list')).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  await page.goto('/admin/account/security')
  await expect(page.getByText('Two-factor authentication').first()).toBeVisible()
  await page.goto('/admin/account/nope')
  await expect(page).toHaveURL(/\/admin\/account$/)
})

test('Account › Connections: a token shows the organizations it reaches; read and drafts by default', async ({ page, api }) => {
  const label = uid('Laptop ')
  await page.goto('/admin/account/connections')
  await page.getByRole('button', { name: 'New agent token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New agent token' })
  await expect(dialog.getByRole('radio', { name: 'At most these' })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: /content:publish/ })).not.toBeChecked()
  // TES-758: the consent screen's choosers: where the token reaches, and each permission in words with its code and risk.
  await expect(dialog.getByTestId('pat-reach').getByRole('radio', { name: /All my projects/ })).toBeChecked()
  await expect(dialog.getByTestId('pat-perm-content:publish')).toContainText('Makes changes live')
  await expect(dialog.getByTestId('pat-perm-content:read')).toContainText('Always included')
  await dialog.getByLabel('Name', { exact: true }).fill(label)
  expect(await noHorizontalScroll(page)).toBe(true)
  await dialog.getByRole('button', { name: 'Create token' }).click()
  // TES-596 (review): an instance admin's token for the whole server asks "Confirm it's you".
  const stepUp = page.getByTestId('reauth-dialog')
  await expect(stepUp).toContainText('Create this instance-wide agent token?')
  expect(await noHorizontalScroll(page)).toBe(true)
  await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
  await stepUp.getByTestId('reauth-confirm').click()
  await expect(page.getByRole('dialog', { name: 'Agent token created' })).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  const access = await (await api.get('/v1/auth/agent-access')).json()
  const token = access.tokens.find((t: { label: string }) => t.label === label)
  expect(token.scope).toBe('instance')
  expect(token.permissions).toEqual(['content:read', 'content:write', 'assets:write'])
  const row = page.getByTestId('personal-tokens').getByRole('listitem').filter({ hasText: label })
  await expect(row.getByTestId('credential-orgs')).toBeVisible()
  await api.delete(`/v1/auth/agent-tokens/${token.id}`)
})

test('Revoking a token names the project tokens it created and revokes them when asked', async ({ page, api }) => {
  const label = uid('Robot '), automation = uid('derived-')
  const org = (await (await api.get(`/v1/projects/${PID}`)).json()).project.organizationId
  const made = await (await api.post(`/v1/organizations/${org}/tokens`, { data: { label, role: 'administrator', currentPassword: seeded.admin!.password } })).json()
  // An agent with the token enables an automation: Separe creates the automation's own project token.
  const definition = { id: automation, title: 'Derived weekly', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] }
  for (const [method, body] of [['PUT', { definition }], ['PATCH', { enabled: true }]] as const) {
    const r = await fetch(`${seeded.url}/v1/projects/${PID}/automations/${automation}`, { method, headers: { authorization: `Bearer ${made.secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect(r.status, await r.text()).toBe(200)
  }
  await page.goto(`/admin/organizations/${org}/settings/tokens`)
  await page.getByRole('button', { name: `Revoke ${label}` }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('It created 1 project token that keeps working')
  await expect(dialog.getByTestId('derived-tokens')).toContainText('Automation: Derived weekly in Demo site')
  const also = dialog.getByRole('checkbox', { name: /Also revoke this project token/ })
  await expect(also).not.toBeChecked()
  await expect(dialog).toContainText('The automation “Derived weekly” stops until someone enables it again.')
  await also.click()
  await dialog.getByRole('button', { name: 'Revoke token' }).click()
  await expect(page.getByText('Tokens revoked')).toBeVisible()
  await expect(page.getByRole('button', { name: `Revoke ${label}` })).toHaveCount(0)
  const left = (await (await api.get(`/v1/projects/${PID}/tokens?pageSize=200`)).json()).tokens
  expect(left.some((t: { label: string }) => t.label === 'Automation: Derived weekly')).toBe(false)
  await api.delete(`/v1/projects/${PID}/automations/${automation}`)
})

test('Connect an agent: the account connection (this project as the default); a robot gets a token from the one token dialog', async ({ page }) => {
  await page.goto(studio('/settings/api/connections'))
  await page.getByRole('button', { name: 'Connect an agent' }).first().click()
  const dialog = page.getByRole('dialog')
  // TES-824: one picker by client; Claude first, Other has the command that sets up any client.
  const account = dialog.getByTestId('connect-clients')
  await expect(account).toContainText(`claude mcp add --transport http --scope project separe ${seeded.url}/mcp?project=${PID}`)
  await account.locator('[data-client="other"]').click()
  await expect(account).toContainText(`npx separe agents mcp --url ${seeded.url} --scope project --project ${PID}`)
  await expect(account).not.toContainText('Bearer')
  expect(await noHorizontalScroll(page)).toBe(true)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the long commands scroll inside their blocks, not the dialog').toBe(true)
  // A robot: the link opens Settings › API › Tokens with the kind "Agent or robot" chosen.
  const robot = dialog.getByTestId('connect-robot')
  await expect(robot).toContainText('CI, builds, servers and shared bots')
  await robot.getByRole('link', { name: 'New agent token' }).click()
  const token = page.getByRole('dialog', { name: 'New API token' })
  await expect(token.getByRole('radio', { name: /Agent or robot/ })).toBeChecked()
  await expect(token.getByTestId('token-agent-note')).toContainText('120 requests a minute')
  await expect(token.getByTestId('token-role')).toHaveCount(0)
  expect(await noHorizontalScroll(page)).toBe(true)
  const label = uid('e2e robot ')
  await token.getByLabel('Name', { exact: true }).fill(label)
  await token.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByRole('heading', { name: 'Token created' })).toBeVisible()
  await expect(page.getByRole('dialog')).toContainText('claude mcp add')
  await page.getByRole('button', { name: 'Done' }).click()
  const row = page.getByRole('row').filter({ hasText: label })
  await expect(row).toContainText('Contributor')
  await row.getByRole('button', { name: `Revoke ${label}` }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click()
  await expect(page.getByRole('row').filter({ hasText: label })).toHaveCount(0)
})

test('Connect an agent is the same dialog outside a project (Organization › API)', async ({ page }) => {
  await page.goto('/admin/projects')
  await expect(page.getByTestId('org-home-title')).toBeVisible()
  const oid = await page.evaluate(async () => (await (await fetch('/v1/organizations')).json()).organizations[0].id as string)
  await page.goto(`/admin/organizations/${oid}/settings/tokens`)
  await expect(page.getByRole('heading', { name: 'API', level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Organization tokens', level: 2 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Connections', level: 2 })).toBeVisible()
  await page.getByRole('button', { name: 'Connect an agent' }).click()
  const dialog = page.getByTestId('connect-agent-dialog')
  await dialog.locator('[data-client="other"]').click()
  await expect(dialog.getByTestId('connect-clients')).toContainText(`npx separe agents mcp --url ${seeded.url}`)
  await expect(dialog.getByTestId('connect-clients')).not.toContainText(`--project ${PID}`)
  await expect(dialog.getByTestId('connect-robot').getByRole('link', { name: 'New personal agent token' })).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
})

/**
 * TES-500: an organization of the test's own, administered by a new person, signed in in a browser context of their own.
 * Turning personal agent access off in the Demo organization disabled it for specs running at the same time (the agent
 * token dialog in agents-tokens.spec), and stayed off when the test failed half way.
 */
async function ownOrganization(api: import('@playwright/test').APIRequestContext, browser: import('@playwright/test').Browser) {
  const email = `${uid('agents-owner-')}@example.com`
  const password = 'agent-access-e2e-password-1'
  const user = await api.post('/v1/instance/users', { data: { email, name: 'Agents Owner', password } })
  expect(user.status(), await user.text()).toBe(201)
  const name = uid('Agents Org ')
  const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), administratorEmail: email } })
  expect(org.status(), await org.text()).toBe(201)
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const login = await context.request.post('/v1/auth/login', { data: { email, password } })
  expect(login.ok(), await login.text()).toBe(true)
  return { oid: (await org.json()).organization.id as string, context, page: await context.newPage(), csrf: (await login.json()).csrfToken as string }
}

test('Organization settings › API: list the agent connections, revoke here, turn personal agent access off and on', async ({ api, browser }) => {
  const { oid, context, page, csrf } = await ownOrganization(api, browser)
  try {
    const label = uid('Reaches org ')
    const res = await context.request.post('/v1/auth/agent-tokens', { data: { label, organizations: [{ id: oid }], currentPassword: 'agent-access-e2e-password-1' }, headers: { 'x-csrf-token': csrf } }) // TES-596: an administrator's token asks for step-up
    expect(res.status(), await res.text()).toBe(201)
    const created = await res.json()
    await page.goto(`/admin/organizations/${oid}/settings/tokens`)
    const row = page.getByTestId('org-agent-connection').filter({ hasText: label })
    await expect(row).toContainText('Personal agent token')
    await expect(row).not.toContainText('Revoked here') // TES-824: no chip while active
    expect(await noHorizontalScroll(page)).toBe(true)
    await row.getByRole('button', { name: /^Revoke/ }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke here' }).click()
    await expect(row).toContainText('Revoked here')
    // Off for the whole organization, then on again.
    const sw = page.getByRole('switch', { name: /Allow personal agent access/ })
    await expect(sw).toBeChecked()
    await sw.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByText('Personal agent access is off', { exact: true })).toBeVisible()
    await expect(sw).not.toBeChecked()
    await sw.click()
    await expect(sw).toBeChecked()
    expect((await (await api.get(`/v1/organizations/${oid}`)).json()).organization.settings.personalAgentAccess).toBe(true)
    await context.request.delete(`/v1/auth/agent-tokens/${created.token.id}`, { headers: { 'x-csrf-token': csrf } })
  } finally {
    await context.close()
  }
})

/** A consent request of a new client (TES-804: shared by the consent tests). */
async function consentRequest(api: import('@playwright/test').APIRequestContext, name: string, scope = 'content:read content:write content:publish assets:write') {
  const reg = await (await api.post('/oauth/register', { data: { client_name: name, redirect_uris: ['http://127.0.0.1:9/callback'], token_endpoint_auth_method: 'none' } })).json()
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', scope })
  const res = await api.get(`/oauth/authorize?${q}`, { maxRedirects: 0 })
  expect(res.status()).toBe(302)
  return res.headers().location!
}

test('consent screen: all my projects by default, organizations to choose from, read and drafts preselected', async ({ page, api }) => {
  const location = await consentRequest(api, uid('E2E client '))
  await page.goto(location)
  // TES-804: the permissions in plain words first; the recommended preset is the server's default (read and drafts).
  const presets = page.getByTestId('consent-presets')
  await expect(presets.getByRole('radio', { name: /Drafts, reviewed by a person/ })).toBeChecked()
  await expect(presets.getByTestId('consent-preset-publish')).toContainText('Makes changes live')
  await expect(presets.getByTestId('consent-preset-drafts')).not.toContainText('Makes changes live')
  await expect(page.getByRole('checkbox', { name: /content:write/ })).toHaveCount(0) // the scope codes wait under Custom
  // Custom: the scope checkboxes. TES-755: each permission says what it allows first, the scope code second, and a
  // risky one says so in words.
  await presets.getByText('Custom', { exact: true }).click()
  await expect(page.getByRole('checkbox', { name: /content:write/ })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: /content:publish/ })).not.toBeChecked()
  const permissions = page.getByTestId('consent-permissions')
  const publish = permissions.getByTestId('consent-perm-content:publish')
  await expect(publish.getByTestId('consent-perm-label')).toHaveText('Publish, unpublish and delete documents')
  expect(await publish.evaluate((row) => {
    const label = row.querySelector('[data-testid="consent-perm-label"]')!, code = row.querySelector('code')!
    return code.textContent === 'content:publish' && !!(label.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)
  await expect(publish).toContainText('Makes changes live')
  await expect(permissions.getByTestId('consent-perm-content:write')).not.toContainText('Makes changes live')
  // Ticking publish by hand stays under Custom; choosing the preset closes the checkboxes.
  await page.getByRole('checkbox', { name: /content:publish/ }).click()
  await expect(page.getByTestId('consent-custom')).toBeVisible()
  await presets.getByText('Drafts and publishing', { exact: true }).click()
  await expect(presets.getByRole('radio', { name: /Drafts and publishing/ })).toBeChecked()
  await expect(page.getByTestId('consent-custom')).toHaveCount(0)
  // Where: a one-line summary that opens with Change; the projects chooser and the datasets are in it.
  const where = page.getByTestId('consent-where')
  await expect(where.getByTestId('consent-where-summary')).toHaveText(/^All (my projects|projects on this server) · Every dataset my role can use$/)
  await expect(page.getByTestId('consent-reach')).toHaveCount(0)
  await where.getByRole('button', { name: 'Change' }).click()
  await expect(where.getByRole('button', { name: 'Done' })).toHaveAttribute('aria-expanded', 'true')
  const reach = page.getByTestId('consent-reach')
  await expect(reach.getByRole('radio', { name: /All my projects/ })).toBeChecked()
  await expect(page.getByRole('group', { name: /^(Organizations and projects|Projects)$/ })).toBeVisible()
  await reach.getByText(/^(Choose organizations and projects|Only some projects)$/).click()
  // Nothing chosen yet: the error sits in the group and the summary, Allow waits, and the permissions stay where they were.
  await expect(reach.getByText(/^Pick at least one (organization|project)$/)).toBeVisible()
  await expect(where.getByTestId('consent-where-summary')).toContainText('No projects chosen yet')
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeDisabled()
  await expect(permissions).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  // Deny sends an empty answer, and the client gets access_denied.
  const denied = page.waitForRequest((r) => r.method() === 'POST' && /\/v1\/oauth\/requests\/[^/]+\/deny$/.test(r.url()))
  await Promise.all([page.waitForRequest(/127\.0\.0\.1:9\/callback\?error=access_denied/), page.getByRole('button', { name: 'Deny' }).click()])
  expect((await denied).postDataJSON()).toEqual({})
  // TES-730: an answered request says so once, with the next step.
  // A page of its own: the first one goes on to the (unreachable) callback and its error page.
  const again = await page.context().newPage()
  await again.goto(location)
  await expect(again.getByRole('heading', { level: 1 })).toHaveText('This authorization request was answered already or has expired.')
  await expect(again.getByText('Start connecting again from your MCP client.')).toHaveCount(1)
  await again.close()
})

test('consent screen at 1280 × 800: who asks and the answer in view; Allow sends what it always sent (TES-804)', async ({ page, api }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const location = await consentRequest(api, uid('E2E layout '))
  // The approve call is answered here, so the request stays open and the page can be loaded twice.
  const sent: unknown[] = []
  await page.route('**/v1/oauth/requests/*/approve', async (route) => { sent.push(route.request().postDataJSON()); await route.fulfill({ json: { redirectTo: 'about:blank' } }) })
  await page.goto(location)
  const allow = page.getByRole('button', { name: 'Allow access' })
  await expect(allow).toBeEnabled()
  const inView = (l: import('@playwright/test').Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight })
  // Without scrolling: the answer, the line next to it, the unverified notice and the return address.
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  for (const id of ['consent-reassurance', 'consent-unverified', 'consent-return']) expect(await inView(page.getByTestId(id)), id).toBe(true)
  expect(await inView(allow)).toBe(true)
  expect(await inView(page.getByRole('button', { name: 'Deny' }))).toBe(true)
  await expect(page.getByTestId('consent-reassurance')).toHaveText('You can disconnect it any time under Account › Connections.')
  await expect(page.getByTestId('consent-return')).toHaveText('127.0.0.1:9')
  await expect(page.getByTestId('consent-unverified')).toContainText('Continue only if you started connecting it just now.')
  // Two columns: who asks on the left, what it may do on the right.
  const app = (await page.getByTestId('consent-app').boundingBox())!, perms = (await page.getByTestId('consent-permissions').boundingBox())!
  expect(app.x + app.width).toBeLessThanOrEqual(perms.x)
  // Custom and Where open: the column grows, the answer stays at the bottom of the window.
  await page.getByTestId('consent-presets').getByText('Custom', { exact: true }).click()
  await page.getByTestId('consent-where-change').click()
  await expect(page.getByTestId('consent-reach')).toBeVisible()
  expect(await inView(allow)).toBe(true)
  await page.mouse.wheel(0, 400)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  expect(await inView(allow)).toBe(true)
  expect(await inView(page.getByTestId('consent-unverified')), 'who asks stays in view beside the long column').toBe(true)
  expect(await noHorizontalScroll(page)).toBe(true)
  // Allow without a change in the permissions: read and drafts in all my projects, every dataset (the server's default).
  await allow.click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toEqual({ organizations: '*', permissions: ['content:read', 'content:write', 'assets:write'], datasets: null })
  // Drafts and publishing: the same answer with content:publish, as ticking its checkbox sent it.
  await page.waitForURL('about:blank') // the answer goes on to the client first (a goto during it is aborted)
  await page.goto(location)
  await page.getByTestId('consent-presets').getByText('Drafts and publishing', { exact: true }).click()
  await allow.click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toEqual({ organizations: '*', permissions: ['content:read', 'content:write', 'assets:write', 'content:publish'], datasets: null })
  // TES-805: the same app again: its last choice is preselected, nothing is sent without Allow, and Allow sends what the
  // click on the preset sent. The choice is stored with the answer, before the screen goes on to the client.
  await page.waitForURL('about:blank')
  await page.goto(location)
  await expect(page.getByTestId('consent-presets').getByRole('radio', { name: /Drafts and publishing/ })).toBeChecked()
  await expect(allow).toBeEnabled()
  expect(sent.length).toBe(2)
  await allow.click()
  await expect.poll(() => sent.length).toBe(3)
  expect(sent[2]).toEqual(sent[1])
  // Another app starts with the recommended choice.
  await page.waitForURL('about:blank')
  await page.goto(await consentRequest(api, uid('E2E other app ')))
  await expect(page.getByTestId('consent-presets').getByRole('radio', { name: /Drafts, reviewed by a person/ })).toBeChecked()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

/**
 * TES-805: the wrong account on the consent screen. A person of the test's own (signing the seeded admin out would sign
 * out the specs running at the same time) opens the request signed out, signs in, sees when the app registered itself,
 * signs out with "Not you? Sign out" and comes back to the same request after signing in again.
 */
test('consent screen: "Not you? Sign out" keeps the request; an unverified app says when it registered itself', async ({ api, browser }) => {
  const email = `${uid('consent-')}@example.com`
  const password = 'consent-e2e-password-1'
  const user = await api.post('/v1/instance/users', { data: { email, name: 'Consent Person', password } })
  expect(user.status(), await user.text()).toBe(201)
  expect((await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'editor' } })).ok()).toBe(true)
  const location = await consentRequest(api, uid('E2E wrong account '))
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  try {
    const page = await context.newPage()
    const signIn = async () => {
      await expect(page).toHaveURL(/\/admin\/login$/)
      await page.getByLabel('Email').fill(email)
      await page.getByLabel('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('heading', { name: /wants access$/, level: 1 })).toBeVisible()
      expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe((({ pathname, search }) => pathname + search)(new URL(location, seeded.url)))
    }
    await page.goto(location)
    await signIn()
    await expect(page.getByTestId('consent-app')).toContainText(`It acts as ${email}.`)
    await expect(page.getByTestId('consent-registered')).toHaveText(/^Registered itself (just now|\d+ seconds? ago|1 minute ago)$/)
    expect(Date.parse((await page.getByTestId('consent-registered').locator('time').getAttribute('datetime'))!)).toBeLessThanOrEqual(Date.now())
    expect(await noHorizontalScroll(page)).toBe(true)
    await page.getByRole('button', { name: 'Not you? Sign out' }).click()
    await signIn()
    await expect(page.getByRole('button', { name: 'Allow access' })).toBeEnabled()
  } finally {
    await context.close()
  }
})

test('consent screen: a long client name leaves the icon its size (TES-730)', async ({ page, api }) => {
  const name = `${uid('E2E client ')} with a very long name that a client registered for itself`
  await page.goto(await consentRequest(api, name, 'content:read content:write'))
  const heading = page.getByRole('heading', { name: `${name} wants access` })
  await expect(heading).toBeVisible()
  expect(await page.getByTestId('consent-client-icon').evaluate((e) => e.getBoundingClientRect().width)).toBe(48)
  // A client that asked only for reading and drafts: no publishing preset.
  await expect(page.getByTestId('consent-preset-publish')).toHaveCount(0)
  await expect(page.getByTestId('consent-presets').getByRole('radio', { name: /Drafts, reviewed by a person/ })).toBeChecked()
  expect(await noHorizontalScroll(page)).toBe(true)
})

test('consent screen of a step-up: Custom with what the connection has and what it needs ticked, the new request marked (TES-899)', async ({ page, api }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const redirect = 'http://127.0.0.1:9/callback'
  const name = uid('E2E step-up ')
  const reg = await (await api.post('/oauth/register', { data: { client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none' } })).json()
  const authorize = async (scope: string) => {
    const verifier = randomBytes(32).toString('base64url')
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', scope })
    const res = await api.get(`/oauth/authorize?${q}`, { maxRedirects: 0 })
    expect(res.status()).toBe(302)
    return { verifier, location: res.headers().location!, request: new URL(res.headers().location!, 'http://x').searchParams.get('request')! }
  }
  // The first connection: drafts in this project, exchanged for a token.
  const first = await authorize('content:read content:write content:publish assets:write schema:write admin')
  const ok = await api.post(`/v1/oauth/requests/${encodeURIComponent(first.request)}/approve`, { data: { projectId: PID, permissions: ['content:read', 'content:write', 'assets:write'] } })
  expect(ok.status(), await ok.text()).toBe(200)
  const code = new URL((await ok.json()).redirectTo).searchParams.get('code')!
  const token = await api.post('/oauth/token', { form: { grant_type: 'authorization_code', code, code_verifier: first.verifier, redirect_uri: redirect, client_id: reg.client_id } })
  expect(token.status()).toBe(200)
  // The step-up asks for what the grant holds and the scope a call needed (the insufficient_scope challenge).
  const step = await authorize('content:read content:write assets:write schema:write')
  const sent: unknown[] = []
  await page.route('**/v1/oauth/requests/*/approve', async (route) => { sent.push(route.request().postDataJSON()); await route.fulfill({ json: { redirectTo: 'about:blank' } }) })
  await page.goto(step.location)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${name} asks for more access`)
  await expect(page.getByTestId('consent-existing')).toContainText('Replaces your connection')
  await expect(page.getByTestId('consent-presets').getByRole('radio', { name: /Custom/ })).toBeChecked()
  const permissions = page.getByTestId('consent-permissions')
  for (const s of ['content:write', 'assets:write', 'schema:write']) await expect(page.getByRole('checkbox', { name: new RegExp(s) })).toBeChecked()
  await expect(permissions.getByTestId('consent-perm-schema:write').getByTestId('consent-perm-marked')).toHaveText('Newly requested')
  await expect(permissions.getByTestId('consent-perm-content:write').getByTestId('consent-perm-marked')).toHaveCount(0)
  await expect(permissions.getByTestId('consent-perm-admin')).toHaveCount(0) // not asked for, not held
  await expect(page.getByTestId('consent-where-summary')).not.toContainText('All my projects') // the connection's one project
  expect(await noHorizontalScroll(page)).toBe(true)
  // Unticking the new request: Allow sends exactly what is ticked, in the connection's project.
  await page.getByRole('checkbox', { name: /schema:write/ }).click()
  await page.getByRole('button', { name: 'Allow access' }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ projectId: PID, permissions: ['content:read', 'content:write', 'assets:write'] })

  // A limit of its own on the app, set in Account › Connections; connecting again keeps it and says so (TES-583).
  await page.waitForURL('about:blank')
  await page.goto('/admin/account/connections')
  const app = page.getByTestId('connected-app').filter({ hasText: name })
  await app.getByTestId('connected-app-limit-edit').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Only these languages').click()
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await dialog.getByLabel('Add a language by its id').fill('de')
  await dialog.getByRole('button', { name: 'Add' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(app.getByTestId('connected-app-limit')).toHaveText('Changes only the language de')
  await page.goto(step.location)
  await expect(page.getByTestId('consent-limit')).toContainText('Changes only the language de')
})

/**
 * TES-597: account recovery ends agent credentials. A person of the test's own (signing the seeded admin out everywhere
 * would sign out the specs running at the same time): a password change revokes their agent tokens (the checkbox is on
 * by default), and Sign out everywhere says it revokes them too.
 */
test('Account › Security: a password change revokes my agent tokens; Sign out everywhere does too', async ({ api, browser }) => {
  const email = `${uid('recovery-')}@example.com`
  const password = 'recovery-e2e-password-1'
  const user = await api.post('/v1/instance/users', { data: { email, name: 'Recovery Person', password } })
  expect(user.status(), await user.text()).toBe(201)
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  try {
    const login = await context.request.post('/v1/auth/login', { data: { email, password } })
    expect(login.ok(), await login.text()).toBe(true)
    const csrf = (await login.json()).csrfToken as string
    const token = (label: string) => context.request.post('/v1/auth/agent-tokens', { data: { label }, headers: { 'x-csrf-token': csrf } })
    for (const label of ['First agent', 'Second agent']) expect((await token(label)).status()).toBe(201)
    const page = await context.newPage()
    await page.goto('/admin/account/security')
    const revoke = page.getByRole('checkbox', { name: /Also revoke my agent tokens and connected apps \(2\)/ })
    await expect(revoke).toBeChecked()
    expect(await noHorizontalScroll(page)).toBe(true)
    await page.getByLabel('New password', { exact: true }).fill('recovery-e2e-password-2')
    await page.getByLabel('Repeat new password').fill('recovery-e2e-password-2')
    await page.getByRole('button', { name: 'Change password' }).click()
    const stepUp = page.getByTestId('reauth-dialog')
    await expect(stepUp).toContainText('your agent tokens and connected apps are revoked')
    // The dialog asks for the password, or accepts the recent sign-in: wait until it shows which.
    const pw = stepUp.getByLabel('Your password')
    await expect(pw.or(stepUp.getByText(/a few minutes ago/))).toBeVisible()
    if (await pw.count()) await pw.fill(password)
    await stepUp.getByTestId('reauth-confirm').click()
    await expect(page.getByText(/2 agent tokens revoked/)).toBeVisible()
    await page.goto('/admin/account/connections')
    await expect(page.getByText('No agent tokens')).toBeVisible()
    await expect(page.getByTestId('agent-access-recovery')).toContainText('Sign out everywhere')
    // Sign out everywhere: the confirmation names what goes, the toast what went.
    expect((await token('Third agent')).status()).toBe(201)
    await page.goto('/admin/account/sessions')
    await page.getByTestId('account-sign-out-everywhere').click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('agent tokens and connected apps (1)')
    expect(await noHorizontalScroll(page)).toBe(true)
    await confirm.getByRole('button', { name: 'Sign out everywhere' }).click()
    await expect(page.getByText(/1 agent token revoked/i)).toBeVisible()
    expect((await (await context.request.get('/v1/auth/agent-access')).json()).tokens).toEqual([])
  } finally {
    await context.close()
  }
})

test('Revoking a connection in the organization names the project tokens it created there', async ({ page, api }) => {
  const label = uid('My agent '), automation = uid('derived-')
  const org = (await (await api.get(`/v1/projects/${PID}`)).json()).project.organizationId
  const made = await (await api.post('/v1/auth/agent-tokens', { data: { label, currentPassword: seeded.admin!.password } })).json()
  const definition = { id: automation, title: 'Connection weekly', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] }
  for (const [name, args] of [['upsert_automation', { definition }], ['set_automation_enabled', { id: automation, enabled: true }]] as const) {
    const r = await fetch(`${seeded.url}/mcp?toolsets=all`, { method: 'POST', headers: { authorization: `Bearer ${made.secret}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: PID, ...args } } }) })
    expect(r.status, await r.text()).toBe(200)
  }
  await page.goto(`/admin/organizations/${org}/settings/tokens`)
  await page.getByTestId('org-agent-connection').filter({ hasText: label }).getByRole('button', { name: /^Revoke / }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('In ')
  await expect(dialog.getByTestId('derived-tokens')).toContainText('Automation: Connection weekly in Demo site')
  await dialog.getByRole('checkbox', { name: /Also revoke this project token/ }).click()
  await dialog.getByRole('button', { name: 'Revoke here' }).click()
  await expect(page.getByText('Connection revoked, its project tokens revoked')).toBeVisible()
  const left = (await (await api.get(`/v1/projects/${PID}/tokens?pageSize=200`)).json()).tokens
  expect(left.some((t: { label: string }) => t.label === 'Automation: Connection weekly')).toBe(false)
  await api.delete(`/v1/projects/${PID}/automations/${automation}`)
  await api.delete(`/v1/auth/agent-tokens/${made.token.id}`)
})
