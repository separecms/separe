// TES-537: sign-in methods and the magic link, at desktop and 375 px. The `signin` server (global-setup.ts) has the dev
// inbox as its email transport and the magic link on; the dev inbox prints account emails to the server log, which is
// where these tests read the links (the email log never keeps them). A real SMTP server: magic-link-mailpit.spec.ts.
import { readFileSync, statSync } from 'node:fs'
import { request, type Browser, type Page } from '@playwright/test'
import { test, expect, servers, uid } from '../support/fixtures.ts'

const S = servers.signin
const admin = S.admin!
test.use({ baseURL: S.url, storageState: { cookies: [], origins: [] } })

/** The newest sign-in link the server's dev inbox printed for `email` after log offset `from`. */
async function linkFor(email: string, from: number): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const log = readFileSync(S.log).subarray(from).toString('utf8') // a byte offset (the log has non-ASCII text)
    const blocks = log.split('[separe email] dev inbox: to=').slice(1).reverse()
    for (const b of blocks) {
      if (!b.startsWith(email)) continue
      const m = /(https?:\/\/\S+\/admin\/sign-in\/link#ticket=[A-Za-z0-9_-]{43})/.exec(b)
      if (m) return m[1]
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`No sign-in link for ${email} in ${S.log}`)
}
const logSize = () => statSync(S.log).size

/** An admin API client of the signin server. */
async function adminClient() {
  const ctx = await request.newContext({ baseURL: S.url })
  const r = await ctx.post('/v1/auth/login', { data: admin })
  expect(r.ok(), await r.text()).toBe(true)
  return { ctx, headers: { 'x-csrf-token': (await r.json()).csrfToken as string } }
}
/** A person with an account (and a password) on the signin server. */
async function person() {
  const email = `${uid('person-')}@signin.e2e.test`
  const { ctx, headers } = await adminClient()
  const r = await ctx.post('/v1/instance/users', { headers, data: { email, password: 'person-password-1', name: 'Person' } })
  expect(r.ok(), await r.text()).toBe(true)
  await ctx.dispose()
  return email
}
async function signInAsAdmin(page: Page) {
  const r = await page.request.post('/v1/auth/login', { data: admin })
  expect(r.ok(), await r.text()).toBe(true)
}
const noHorizontalScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

test('Server admin › Sign-in methods: both methods, what links-only needs, the recovery command; the guard refuses a lock-out', async ({ page }) => {
  await signInAsAdmin(page)
  await page.goto('/admin/instance/sign-in')
  await expect(page.getByRole('heading', { name: 'Sign-in methods', level: 1 })).toBeVisible()
  const list = page.getByTestId('sign-in-methods')
  await expect(list.locator('[data-method="password"]')).toContainText('Email and password')
  await expect(list.locator('[data-method="magic_link"]')).toContainText('Magic link')
  await expect(page.getByRole('switch', { name: 'Email and password sign-in' })).toBeChecked()
  await expect(page.getByRole('switch', { name: 'Magic link sign-in' })).toBeChecked()
  // Links only: the dev inbox keeps mail on the server, so password sign-in cannot go off here.
  const checks = page.getByTestId('password-off-checks')
  await expect(checks.locator('[data-check="magic_link"]')).toHaveAttribute('data-ok', 'true')
  await expect(checks.locator('[data-check="transport"]')).toHaveAttribute('data-ok', 'false')
  await expect(page.getByTestId('sign-in-recovery-command')).toHaveText('separe-server instance on password')
  await noHorizontalScroll(page)
  await page.getByRole('switch', { name: 'Email and password sign-in' }).click()
  // TES-537 (part B): "Confirm it's you" first; the lock-out checks answer before anything changes.
  const dialog = page.getByTestId('reauth-dialog')
  await expect(page.getByTestId('reauth-confirm')).toBeDisabled()
  await dialog.getByLabel('Your password').fill(admin.password)
  await page.getByTestId('reauth-confirm').click()
  await expect(dialog.getByText(/Password sign-in cannot be turned off yet/).first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('switch', { name: 'Email and password sign-in' })).toBeChecked()
  // The Server admin sidebar (or the navigation sheet on phones) has the page under Security.
  expect((await (await page.request.get('/v1/auth/status')).json()).signIn).toEqual({ password: true, magicLink: true })
})

test('sign in with a link: one use, in the browser that asked; another browser is refused', async ({ page, browser }) => {
  const email = await person()
  await page.goto('/admin/login')
  await page.getByTestId('use-magic-link').click()
  await page.getByLabel('Email').fill(email)
  const from = logSize()
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click()
  await expect(page.getByTestId('magic-link-sent')).toContainText(email)
  await noHorizontalScroll(page)
  const link = await linkFor(email, from)
  expect(new URL(link).hash).toMatch(/^#ticket=/) // the token is in the fragment: never in a request line or a log

  // Another browser (a forwarded link, a mail scanner that runs scripts): nothing happens on open, and Sign in is refused.
  const other = await (browser as Browser).newContext({ viewport: page.viewportSize() ?? undefined })
  const op = await other.newPage()
  await op.goto(link)
  await expect(op.getByTestId('magic-link-sign-in')).toBeVisible()
  expect((await op.context().cookies()).some((c) => /^separe_session(_\d+)?$/.test(c.name))).toBe(false)
  await op.getByTestId('magic-link-sign-in').click()
  await expect(op.getByTestId('magic-link-other-browser')).toBeVisible()
  await other.close()

  // The browser that asked: the link page, then Sign in.
  await page.goto(link)
  await expect(page).toHaveURL(/\/admin\/sign-in\/link$/) // the Studio drops the token from the address bar
  await page.getByTestId('magic-link-sign-in').click()
  await expect(page).not.toHaveURL(/\/(login|sign-in)/)
  const me = await (await page.request.get('/v1/auth/me')).json()
  expect(me.user.email).toBe(email)

  // The same link again: used up.
  await page.goto(link)
  await page.getByTestId('magic-link-sign-in').click()
  await expect(page.getByTestId('magic-link-invalid')).toBeVisible()
})

test('a server that cannot send email offers no link; Modules & plugins points to Sign-in methods instead of a second switch', async ({ browser }) => {
  // The main e2e server stores the server-log transport: the magic link module is on (the seed), but no link can be sent.
  const ctx = await (browser as Browser).newContext({ baseURL: servers.seeded.url })
  const page = await ctx.newPage()
  await page.goto('/admin/login')
  await expect(page.getByLabel('Password')).toBeVisible()
  await expect(page.getByTestId('use-magic-link')).toHaveCount(0)
  const r = await page.request.post('/v1/auth/login', { data: servers.seeded.admin })
  expect(r.ok()).toBe(true)
  await page.goto('/admin/instance/modules')
  // TES-629: the magic link is not a row of Modules & plugins; a line under the list links to its page.
  await expect(page.getByTestId('modules-list').locator('[data-module="magic_link"]')).toHaveCount(0)
  await page.getByTestId('modules-elsewhere').getByRole('link', { name: 'Sign-in methods' }).click()
  await expect(page).toHaveURL(/\/admin\/instance\/sign-in$/)
  await expect(page.getByTestId('sign-in-method-problem')).toContainText('no email transport')
  await ctx.close()
})
