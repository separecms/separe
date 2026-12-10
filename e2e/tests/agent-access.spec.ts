// TES-446: the account connection for agents. Account is a personal dashboard with sections (/account/<section>);
// Account › Connections lists the connections per organization; Connect an agent (one dialog everywhere, TES-517 B13)
// offers the account connection and points robots to the token dialog; Organization settings › Tokens & connections lists the
// connections that reach the organization, revokes them there and turns personal agent access off (in an organization of
// its own, TES-500). Desktop and 375 px.
import { test, expect, uid, studio, seeded, PID } from '../support/fixtures.ts'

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
  await expect(page.getByTestId('account-connect')).toContainText('npx separe mcp configure --url')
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

test('Connect an agent: the account connection (this project as the default); a robot gets a token from the one token dialog', async ({ page }) => {
  await page.goto(studio('/settings/api/connections'))
  await page.getByRole('button', { name: 'Connect an agent' }).first().click()
  const dialog = page.getByRole('dialog')
  const account = dialog.getByTestId('connect-account')
  await expect(account).toContainText(`npx separe mcp configure --url ${seeded.url} --scope project --project ${PID}`)
  await expect(account).not.toContainText('Bearer')
  expect(await noHorizontalScroll(page)).toBe(true)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the long commands scroll inside their blocks, not the dialog').toBe(true)
  // The other clients are tabs of the same steps.
  await dialog.getByRole('tab', { name: 'Claude Code' }).click()
  await expect(account).toContainText(`claude mcp add --transport http --scope project separe ${seeded.url}/mcp?project=${PID}`)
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
  await expect(page.getByRole('dialog')).toContainText('MCP JSON config')
  await page.getByRole('button', { name: 'Done' }).click()
  const row = page.getByRole('row').filter({ hasText: label })
  await expect(row).toContainText('Contributor')
  await row.getByRole('button', { name: `Revoke ${label}` }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click()
  await expect(page.getByRole('row').filter({ hasText: label })).toHaveCount(0)
})

test('Connect an agent is the same dialog outside a project (Organization › Tokens & connections)', async ({ page }) => {
  await page.goto('/admin/projects')
  await expect(page.getByTestId('org-home-title')).toBeVisible()
  const oid = await page.evaluate(async () => (await (await fetch('/v1/organizations')).json()).organizations[0].id as string)
  await page.goto(`/admin/organizations/${oid}/settings/tokens`)
  await expect(page.getByRole('heading', { name: 'Tokens & connections', level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Organization tokens', level: 2 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Connections', level: 2 })).toBeVisible()
  await page.getByRole('button', { name: 'Connect an agent' }).click()
  const dialog = page.getByTestId('connect-agent-dialog')
  await expect(dialog.getByTestId('connect-account')).toContainText(`npx separe mcp configure --url ${seeded.url}`)
  await expect(dialog.getByTestId('connect-account')).not.toContainText(`--project ${PID}`)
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

test('Organization settings › Tokens & connections: list the agent connections, revoke here, turn personal agent access off and on', async ({ api, browser }) => {
  const { oid, context, page, csrf } = await ownOrganization(api, browser)
  try {
    const label = uid('Reaches org ')
    const res = await context.request.post('/v1/auth/agent-tokens', { data: { label, organizations: [{ id: oid }], currentPassword: 'agent-access-e2e-password-1' }, headers: { 'x-csrf-token': csrf } }) // TES-596: an administrator's token asks for step-up
    expect(res.status(), await res.text()).toBe(201)
    const created = await res.json()
    await page.goto(`/admin/organizations/${oid}/settings/tokens`)
    const row = page.getByTestId('org-agent-connection').filter({ hasText: label })
    await expect(row).toContainText('Personal agent token')
    await expect(row).toContainText('Active')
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

test('consent screen: all my projects by default, organizations to choose from, read and drafts preselected', async ({ page, api }) => {
  const reg = await (await api.post('/oauth/register', { data: { client_name: uid('E2E client '), redirect_uris: ['http://127.0.0.1:9/callback'], token_endpoint_auth_method: 'none' } })).json()
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', scope: 'content:read content:write content:publish assets:write' })
  const res = await api.get(`/oauth/authorize?${q}`, { maxRedirects: 0 })
  expect(res.status()).toBe(302)
  await page.goto(res.headers().location!)
  const reach = page.getByTestId('consent-reach')
  await expect(reach.getByRole('radio', { name: /All my projects/ })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: /content:write/ })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: /content:publish/ })).not.toBeChecked()
  // TES-755: labelled groups; each permission says what it allows first, the scope code second, and a risky one says so in words.
  const permissions = page.getByRole('group', { name: 'Permissions' })
  await expect(page.getByRole('group', { name: /^(Organizations and projects|Projects)$/ })).toBeVisible()
  const publish = permissions.getByTestId('consent-perm-content:publish')
  await expect(publish.getByTestId('consent-perm-label')).toHaveText('Publish, unpublish and delete documents')
  expect(await publish.evaluate((row) => {
    const label = row.querySelector('[data-testid="consent-perm-label"]')!, code = row.querySelector('code')!
    return code.textContent === 'content:publish' && !!(label.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)
  await expect(publish).toContainText('Makes changes live')
  await expect(permissions.getByTestId('consent-perm-content:write')).not.toContainText('Makes changes live')
  await reach.getByText(/^(Choose organizations and projects|Only some projects)$/).click()
  // Nothing chosen yet: the error sits in the group, Allow waits, and the permissions stay where they were.
  await expect(reach.getByText(/^Pick at least one (organization|project)$/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Allow access' })).toBeDisabled()
  await expect(permissions).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  // TES-730: an answered request says so once, with the next step.
  await Promise.all([page.waitForRequest(/127\.0\.0\.1:9\/callback\?error=access_denied/), page.getByRole('button', { name: 'Deny' }).click()])
  // A page of its own: the first one goes on to the (unreachable) callback and its error page.
  const again = await page.context().newPage()
  await again.goto(res.headers().location!)
  await expect(again.getByRole('heading', { level: 1 })).toHaveText('This authorization request was answered already or has expired.')
  await expect(again.getByText('Start connecting again from your MCP client.')).toHaveCount(1)
  await again.close()
})

test('consent screen: a long client name leaves the icon its size (TES-730)', async ({ page, api }) => {
  const name = `${uid('E2E client ')} with a very long name that a client registered for itself`
  const reg = await (await api.post('/oauth/register', { data: { client_name: name, redirect_uris: ['http://127.0.0.1:9/callback'], token_endpoint_auth_method: 'none' } })).json()
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', scope: 'content:read content:write' })
  const res = await api.get(`/oauth/authorize?${q}`, { maxRedirects: 0 })
  await page.goto(res.headers().location!)
  const heading = page.getByRole('heading', { name: `${name} wants access` })
  await expect(heading).toBeVisible()
  const icon = heading.locator('xpath=../..').locator(':scope > div').first()
  expect(await icon.evaluate((e) => e.getBoundingClientRect().width)).toBe(40)
  expect(await noHorizontalScroll(page)).toBe(true)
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
