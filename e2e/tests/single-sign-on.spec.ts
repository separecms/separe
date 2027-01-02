// TES-582: single sign-on against a stand-in provider on this machine (test/oidc-stand-in.ts). An administrator who has
// never done it sets it up from the empty page to On; a new person signs in and joins; an organization that requires it
// is closed to a password until the person connects their account; a refusal says why and gives a reference; an
// instance admin turns it off.
import type { Server } from 'node:http'
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { test, expect, seeded, uid } from '../support/fixtures.ts'
import { StandIn } from '../../test/oidc-stand-in.ts'
import { base32Decode, totp } from '../../src/auth/crypto.ts'

const PASSWORD = 'sso-e2e-password-1'
let server: Server
const idp = new StandIn()
test.beforeAll(async () => { server = await idp.listen() })
test.afterAll(() => { server.closeAllConnections(); server.close() })

const ok = async <T,>(r: { ok(): boolean; text(): Promise<string>; json(): Promise<unknown> }) => { expect(r.ok(), await r.text()).toBeTruthy(); return await r.json() as T }
/** An organization with a domain of its own and an administrator who has a password. */
async function setUp(api: APIRequestContext) {
  const domain = `${uid('sso')}.test`.toLowerCase(), name = `Acme ${domain.slice(3, 9)}`
  const boss = await account(api, `boss@${domain}`, 'Bea Boss')
  const { organization } = await ok<{ organization: { id: string; slug: string } }>(await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name, slug: domain.split('.')[0], administratorEmail: boss.email } }))
  idp.people.push({ sub: `sub-${boss.email}`, email: boss.email, name: boss.name })
  return { domain, name, boss, oid: organization.id }
}
async function account(api: APIRequestContext, email: string, name: string) {
  const { user } = await ok<{ user: { id: string } }>(await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } }))
  return { id: user.id, email, name }
}
async function visitor(browser: Browser): Promise<Page> {
  return (await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 900 } })).newPage()
}
async function signIn(browser: Browser, email: string) {
  const page = await visitor(browser)
  const { csrfToken } = await ok<{ csrfToken: string }>(await page.request.post('/v1/auth/login', { data: { email, password: PASSWORD } }))
  return { page, headers: { 'x-csrf-token': csrfToken } }
}
async function confirm(page: Page) {
  const d = page.getByTestId('reauth-dialog')
  await d.getByLabel('Your password').fill(PASSWORD)
  await d.getByTestId('reauth-confirm').click()
  await expect(d).toBeHidden()
}
/** Choose somebody on the page of the provider. */
const choose = (page: Page, email: string) => page.getByRole('link', { name: new RegExp(email) }).click()

test('an administrator sets it up from nothing, and a new person joins with it', async ({ api, browser, page: admin }) => {
  test.setTimeout(120_000)
  const { domain, name, boss, oid } = await setUp(api)
  const { page } = await signIn(browser, boss.email)
  await page.goto(`/admin/organizations/${oid}/settings/single-sign-on`)
  const steps = page.getByTestId('sso-steps')
  const step = (id: string) => steps.locator(`[data-step="${id}"]`)
  await expect(step('provider')).toHaveAttribute('aria-current', 'step')

  // The presets say what to do at the provider, and give the address to enter there.
  await expect(page.getByTestId('sso-instructions')).toContainText('Google Cloud console')
  await page.getByTestId('sso-preset-entra').click()
  await expect(page.getByLabel('Directory (tenant) ID')).toBeVisible()
  await page.getByTestId('sso-preset-other').click()
  await expect(page.getByTestId('sso-redirect-uri')).toHaveText(`${seeded.url}/v1/auth/sso/callback/${oid}`)
  // A mistake in the address shows at once.
  await page.getByLabel('Issuer address').fill(`${idp.issuer}/wrong`)
  await page.getByLabel('Client ID').fill(idp.clientId)
  await page.getByLabel('Client secret').fill(idp.clientSecret)
  await page.getByTestId('sso-save-provider').click()
  await confirm(page)
  await expect(page.getByText('Could not save the settings')).toBeVisible()
  await page.getByLabel('Issuer address').fill(idp.issuer)
  await page.getByTestId('sso-save-provider').click()
  await confirm(page)
  await expect(step('provider')).toHaveAttribute('data-done', 'true')

  await expect(step('domain')).toHaveAttribute('data-open', 'true')
  await page.getByLabel('Domain of your email addresses').fill(domain)
  await page.getByTestId('sso-add-domain').click()
  await expect(page.getByTestId('sso-txt-value')).toBeVisible()
  // No public DNS here: an instance admin confirms the domain.
  const { connections } = await ok<{ connections: { id: string; organization: { id: string }; domains: { id: string }[] }[] }>(await api.get('/v1/instance/sso'))
  const mine = connections.find((c) => c.organization.id === oid)!
  await ok(await api.post(`/v1/instance/sso/${mine.id}/domains/${mine.domains[0].id}/confirm`, { data: { currentPassword: seeded.admin!.password } }))
  await page.reload()

  await expect(step('test')).toHaveAttribute('aria-current', 'step')
  await page.getByTestId('sso-test-button').click()
  await choose(page, boss.email)
  await expect(page.getByTestId('sso-test-result')).toContainText('It works')
  await expect(page.getByTestId('sso-test-result')).toContainText('That is your own account here')
  await page.getByTestId('sso-enable').click()
  await confirm(page)
  await expect(page.getByTestId('sso-state')).toHaveText('On')

  await page.getByTestId('sso-joining-open').click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await confirm(page)
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeHidden()
  // Requiring it says what is missing.
  await expect(page.getByTestId('sso-require-checks').locator('[data-check="emergency"]')).toHaveAttribute('data-ok', 'false')
  await expect(page.getByTestId('sso-require-button')).toBeDisabled()

  // A new person: the way is on the sign-in page, and asks for the address only.
  const email = `nina@${domain}`
  idp.people.push({ sub: `sub-${email}`, email, name: 'Nina New' })
  const other = await visitor(browser)
  await other.goto('/admin/login')
  await other.getByTestId('use-sso').click()
  const form = other.getByTestId('sso-form')
  await form.getByRole('textbox').fill('somebody@nowhere.test')
  await form.getByRole('textbox').press('Enter')
  await expect(other.getByTestId('sso-unknown')).toBeVisible()
  await form.getByRole('textbox').fill(email)
  await form.getByRole('textbox').press('Enter')
  await choose(other, email)
  await expect(other.getByTestId('sso-session-notice')).toContainText(name)
  // TES-1008: what is about her whole account is not in such a session; its address says where to sign in for it.
  await other.goto('/admin/account/profile')
  await expect(other.getByTestId('account-email')).toHaveText(email)
  await expect(other.getByTestId('account-section-connections')).toBeVisible()
  for (const id of ['ai', 'chat']) await expect(other.getByTestId(`account-section-${id}`)).toHaveCount(0)
  for (const [path, label] of [['ai', 'AI'], ['chat', 'Chat accounts']]) {
    await other.goto(`/admin/account/${path}`)
    await expect(other.getByTestId('closed-in-session')).toContainText(`Sign in with your own account to open ${label}`)
    await expect(other.getByTestId('closed-in-session')).toContainText(name)
  }
  // Security: she has no password and needs none.
  await other.goto('/admin/account/security')
  await expect(other.getByRole('heading', { name: 'Sign-in' })).toBeVisible()
  await expect(other.getByTestId('account-password-form')).toHaveCount(0)
  await expect(other.getByTestId('account-set-password-form')).toHaveCount(0)
  await other.goto('/admin/account/sessions')
  await expect(other.getByRole('heading', { name: 'Active sessions' })).toBeVisible()
  await expect(other.getByRole('heading', { name: 'Sign-in history' })).toHaveCount(0)
  await other.goto('/admin/account/notifications')
  await expect(other.getByTestId('account-notifications')).toBeVisible()
  await expect(other.getByTestId('error-state')).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId(`sso-person-${email}`)).toBeVisible()
  await other.context().close()
  await page.context().close()

  // Server admin sees the connection, and can turn it off for an organization that is locked out.
  await admin.goto('/admin/instance/sign-in')
  const row = admin.getByTestId('instance-sso').getByRole('listitem').filter({ hasText: name })
  await expect(row).toContainText(domain)
  await row.getByRole('button', { name: `Actions for ${name}` }).click()
  await admin.getByRole('menuitem', { name: 'Turn off' }).click()
  const dialog = admin.getByTestId('reauth-dialog')
  await dialog.getByLabel('Your password').fill(seeded.admin!.password)
  await dialog.getByTestId('reauth-confirm').click()
  await expect(dialog).toBeHidden()
  await expect(row.getByText('Off', { exact: true })).toBeVisible()
})

test('required: a password opens it after the account is connected; a refusal has a reason and a reference', async ({ api, browser }) => {
  test.setTimeout(180_000)
  const { domain, name, boss, oid } = await setUp(api)
  const mila = await account(api, `mila@${domain}`, 'Mila Member')
  await ok(await api.post(`/v1/organizations/${oid}/members`, { data: { currentPassword: seeded.admin!.password, email: mila.email, role: 'member' } }))
  // She also works somewhere else, so the provider of this organization alone may not open her account.
  await ok(await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: `Other ${name}`, slug: `other-${domain.split('.')[0]}`, administratorEmail: mila.email } }))
  idp.people.push({ sub: `sub-${mila.email}`, email: mila.email, name: mila.name }, { sub: 'sub-stranger', email: `stranger@${domain}`, name: 'Sam Stranger' })
  const { page, headers } = await signIn(browser, boss.email)
  const send = async (method: 'POST' | 'PATCH' | 'PUT', path: string, data: object = {}) => ok<Record<string, any>>(await page.request.fetch(path, { method, headers, data: { currentPassword: PASSWORD, ...data } }))
  const at = `/v1/organizations/${oid}/sso`
  await send('PUT', `${at}/provider`, { provider: 'other', issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret })
  await send('POST', `${at}/domains`, { domain })
  const { connections } = await ok<{ connections: { id: string; organization: { id: string }; domains: { id: string }[] }[] }>(await api.get('/v1/instance/sso'))
  const mine = connections.find((c) => c.organization.id === oid)!
  await ok(await api.post(`/v1/instance/sso/${mine.id}/domains/${mine.domains[0].id}/confirm`, { data: { currentPassword: seeded.admin!.password } }))
  await page.goto(`/admin/organizations/${oid}/settings/single-sign-on`)
  await page.getByTestId('sso-test-button').click()
  await choose(page, boss.email)
  await expect(page.getByTestId('sso-test-result')).toContainText('It works')
  await send('POST', `${at}/enable`)
  const { secret } = await send('POST', '/v1/auth/2fa/setup')
  await ok(await page.request.post('/v1/auth/2fa/enable', { headers, data: { code: totp(base32Decode(secret)) } }))
  const code = async () => { // each code counts once: wait for a new one
    await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 500)
    return totp(base32Decode(secret))
  }
  // The Query screen is open while the organization closes: GROQ and GraphQL both show the way to the provider.
  const { project } = await ok<{ project: { id: string } }>(await page.request.post(`/v1/organizations/${oid}/projects`, { headers, data: { name: `Site ${name}` } }))
  await page.goto(`/admin/p/${project.id}/production/query?perspective=drafts&query=${encodeURIComponent('*[0...1]')}`) // drafts: what is published is public
  await expect(page.getByRole('list', { name: 'Run statistics' })).toBeVisible()
  await send('PATCH', at, { emergency: [boss.id], required: true, code: await code() })
  const result = page.getByRole('region', { name: 'Result' })
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(result.getByTestId('sso-continue')).toBeVisible()
  await expect(result).toContainText(`${name} opens with single sign-on`)
  await expect(result).not.toContainText('content:read')
  await page.getByRole('tab', { name: 'GraphQL' }).click()
  await expect(page.getByTestId('sso-continue')).toHaveCount(2) // the result of the run before, and the schema
  await page.getByLabel('GraphQL query').fill('{ __typename }')
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(result).toContainText('"code": "sso_required"')
  await expect(result.getByTestId('sso-continue')).toBeVisible()
  // The administrator's own session came from a password alone: it is closed too. With the second factor it opens.
  await page.goto(`/admin/organizations/${oid}/settings/single-sign-on`)
  await expect(page.getByTestId('sso-continue')).toBeVisible()
  await page.context().clearCookies()
  const again = await ok<{ challenge: string }>(await page.request.post('/v1/auth/login', { data: { email: boss.email, password: PASSWORD } }))
  await ok(await page.request.post('/v1/auth/login/2fa', { data: { challenge: again.challenge, code: await code() } }))
  await page.goto(`/admin/organizations/${oid}/settings/single-sign-on`)
  await expect(page.getByTestId('sso-state')).toHaveText('Required')

  // A member with a password: signed in, but the organization is closed until they connect their account.
  const member = await signIn(browser, mila.email)
  await member.page.goto(`/admin/organizations/${oid}`)
  await member.page.getByRole('button', { name: 'Continue with single sign-on' }).first().click()
  await choose(member.page, mila.email)
  await expect(member.page.getByTestId('sso-connect')).toBeVisible()
  await expect(member.page.getByText(mila.email).first()).toBeVisible()
  await member.page.getByTestId('sso-connect-confirm').click()
  await confirm(member.page)
  await expect(member.page).toHaveURL(new RegExp(`/organizations/${oid}`))
  await expect(member.page.getByRole('heading', { name }).first()).toBeVisible()
  await expect(member.page.getByRole('button', { name: 'Continue with single sign-on' })).toHaveCount(0)

  // Somebody the organization did not invite: a plain reason and a reference, nothing about accounts.
  const stranger = await visitor(browser)
  await stranger.goto('/admin/login?sso=1')
  await stranger.getByTestId('sso-form').getByRole('textbox').fill(`stranger@${domain}`)
  await stranger.keyboard.press('Enter')
  await choose(stranger, `stranger@${domain}`)
  await expect(stranger.getByTestId('sso-error')).toHaveAttribute('data-code', 'not_allowed')
  await expect(stranger.getByTestId('sso-reference')).not.toBeEmpty()

  // The member signs in with the provider alone: her password and the second factor of her whole account are not changed there.
  const limited = await visitor(browser)
  await limited.goto('/admin/login?sso=1')
  await limited.getByTestId('sso-form').getByRole('textbox').fill(mila.email)
  await limited.keyboard.press('Enter')
  await choose(limited, mila.email)
  await expect(limited.getByTestId('sso-session-notice')).toContainText(name)
  await limited.goto('/admin/account/security')
  await expect(limited.getByTestId('account-password-closed')).toHaveText('Your account has a password.')
  await expect(limited.getByTestId('account-password-form')).toHaveCount(0)
  await expect(limited.getByTestId('account-2fa-off')).toContainText('after a sign-in of your own')
  await expect(limited.getByRole('button', { name: 'Set up', exact: true })).toHaveCount(0)
  await limited.getByTestId('account-page').getByRole('button', { name: 'Sign in another way' }).first().click()
  await expect(limited.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await Promise.all([page, member.page, stranger, limited].map((p) => p.context().close()))
})

// The provider that does not vouch for an address. The server's side, the mail included, is test/sso-addresses.test.ts;
// here the pages: what the person reads while the link is on its way, a link that does not work, and one that does.
test('an address the provider does not vouch for: check your email, then confirm', async ({ api, browser }) => {
  const p = await account(api, `${uid('mail')}@example.test`.toLowerCase(), 'Mo Mail')
  const page = await visitor(browser)
  await page.goto(`/admin/sign-in/sso#${new URLSearchParams({ mail: p.email })}`)
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
  await expect(page.getByText(p.email)).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/sign-in\/sso$/)
  // The link opened in the same tab changes only the fragment. Nothing is used up before the button.
  await page.evaluate(() => { window.location.hash = 'confirm=not-a-ticket' })
  await page.getByTestId('sso-confirm-button').click()
  await expect(page.getByRole('heading', { name: 'This link does not work' })).toBeVisible()
  await page.getByRole('button', { name: 'Start again' }).click()
  await expect(page.getByTestId('sso-form')).toBeVisible()

  await page.route('**/v1/auth/sso/confirm', async (route) => {
    const signedIn = await ok<object>(await page.request.post('/v1/auth/login', { data: { email: p.email, password: PASSWORD } }))
    await route.fulfill({ json: { ...signedIn, returnTo: '/admin/account/security' } })
  })
  await page.goto('/admin/sign-in/sso#confirm=ticket')
  await page.getByTestId('sso-confirm-button').press('Enter')
  await expect(page).toHaveURL(/\/admin\/account\/security/)
  await page.context().close()
})
