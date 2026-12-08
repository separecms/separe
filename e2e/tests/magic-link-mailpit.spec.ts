// TES-537: the magic link through a real SMTP server. Opt-in: runs only with SEPARE_TEST_MAILPIT=1 (desktop only), and
// needs Docker. Mailpit (axllent/mailpit, the maintained successor of MailHog) takes the mail on SMTP 127.0.0.1:1025
// and shows it on its HTTP API at 127.0.0.1:8025. The spec starts the container `separe-test-mailpit` when nothing
// answers there (and removes it afterwards), points the `mailpit` server's Server admin › Email at it, and reads every message
// through Mailpit's API. How to run it: CONTRIBUTING § Email testing.
//
//   cd e2e && SEPARE_TEST_MAILPIT=1 npx playwright test magic-link-mailpit --project desktop
import { execFileSync } from 'node:child_process'
import { request, type Browser, type Page } from '@playwright/test'
import { test, expect, servers, uid } from '../support/fixtures.ts'

const ENABLED = process.env.SEPARE_TEST_MAILPIT === '1'
const MAILPIT = 'http://127.0.0.1:8025'
const CONTAINER = 'separe-test-mailpit'
const S = servers.mailpit
test.skip(!ENABLED || !S, 'opt-in: SEPARE_TEST_MAILPIT=1 (needs Docker)')
test.use({ baseURL: S?.url, storageState: { cookies: [], origins: [] } })
test.describe.configure({ mode: 'serial' })

interface MailpitSummary { ID: string; Subject: string; To: { Address: string }[]; From: { Address: string; Name: string } }
interface MailpitMessage extends MailpitSummary { Text: string; HTML: string }

const up = async () => { try { return (await fetch(`${MAILPIT}/api/v1/info`)).ok } catch { return false } }
let started = false

test.beforeAll(async () => {
  if (!(await up())) {
    execFileSync('docker', ['run', '-d', '--rm', '--name', CONTAINER, '-p', '127.0.0.1:1025:1025', '-p', '127.0.0.1:8025:8025', 'axllent/mailpit:v1.33.1'], { stdio: 'pipe' })
    started = true
    for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 500))
    if (!(await up())) throw new Error('Mailpit did not start')
  }
  await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE' })
})
test.afterAll(async () => {
  // Password sign-in back on, whatever happened (the server is this spec's own).
  try { const { ctx, headers } = await adminClient(); await ctx.patch('/v1/instance/sign-in-methods', { headers, data: { methods: { password: true } } }); await ctx.dispose() } catch { /* the CLI recovery would do */ }
  if (started) { try { execFileSync('docker', ['rm', '-f', CONTAINER], { stdio: 'pipe' }) } catch { /* gone */ } }
})

async function adminClient() {
  const ctx = await request.newContext({ baseURL: S!.url })
  // A session from before password sign-in went off still works; signing in again uses the password while it is on.
  const r = await ctx.post('/v1/auth/login', { data: S!.admin })
  expect(r.ok(), await r.text()).toBe(true)
  return { ctx, headers: { 'x-csrf-token': (await r.json()).csrfToken as string } }
}
/** The newest message to `to` (waits for it). */
async function mailTo(to: string, subject?: string): Promise<{ msg: MailpitMessage; headers: Record<string, string[]> }> {
  for (let i = 0; i < 60; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/messages?limit=50`)).json()) as { messages: MailpitSummary[] }
    const hit = list.messages.find((m) => m.To.some((x) => x.Address.toLowerCase() === to.toLowerCase()) && (!subject || m.Subject === subject))
    if (hit) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}`)).json()) as MailpitMessage
      const headers = (await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}/headers`)).json()) as Record<string, string[]>
      return { msg, headers }
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`No email to ${to} in Mailpit`)
}
const linkIn = (text: string) => /(https?:\/\/\S+\/admin\/sign-in\/link#ticket=[A-Za-z0-9_-]{43})/.exec(text)?.[1] ?? null

async function askForLink(page: Page, email: string) {
  await page.goto('/admin/login')
  // Password and link: the link form is one click away; links only: it is the form.
  await expect(page.getByTestId('magic-link-form').or(page.getByTestId('use-magic-link'))).toBeVisible()
  if (await page.getByTestId('use-magic-link').isVisible()) await page.getByTestId('use-magic-link').click()
  await expect(page.getByTestId('magic-link-form')).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click()
  await expect(page.getByTestId('magic-link-sent')).toBeVisible()
}

test('SMTP to Mailpit: the stored transport, a delivered test email', async () => {
  // The server started with SMTP to Mailpit stored (global-setup.ts, serve-seeded --email): changing the transport here
  // would pause step-up confirmation links for a day (the last test uses one).
  const { ctx, headers } = await adminClient()
  const view = await (await ctx.get('/v1/instance/email')).json()
  expect(view.settings.kind).toBe('smtp')
  expect(view.settings.smtp).toMatchObject({ host: '127.0.0.1', port: 1025 })
  const sent = await ctx.post('/v1/instance/email/test', { headers, data: { to: S!.admin!.email } })
  expect(sent.ok(), await sent.text()).toBe(true)
  const { msg } = await mailTo(S!.admin!.email)
  expect(msg.From.Address).toBe('separe@mailpit.e2e.test')
  await ctx.dispose()
})

test('a sign-in link by SMTP: account-email headers, no unsubscribe; one use, only in the browser that asked', async ({ page, browser }) => {
  const email = `${uid('mp-')}@mailpit.e2e.test`
  const { ctx, headers } = await adminClient()
  expect((await ctx.post('/v1/instance/users', { headers, data: { email, password: 'person-password-1' } })).ok()).toBe(true)
  await ctx.dispose()
  await askForLink(page, email)
  const { msg, headers: h } = await mailTo(email, 'Sign in to Separe')
  expect(msg.From).toMatchObject({ Address: 'separe@mailpit.e2e.test', Name: 'Separe e2e' })
  expect(h['Auto-Submitted']?.[0]).toBe('auto-generated')
  expect(h['Message-Id'] ?? h['Message-ID']).toBeTruthy()
  expect(Object.keys(h).some((k) => /^list-unsubscribe/i.test(k)), 'an account email has no unsubscribe header').toBe(false)
  expect(msg.Text).not.toMatch(/unsubscribe/i)
  expect(msg.HTML).not.toMatch(/unsubscribe/i)
  const link = linkIn(msg.Text)!
  expect(link).toBeTruthy()
  expect(msg.HTML).toContain(link)

  const other = await (browser as Browser).newContext()
  const op = await other.newPage()
  await op.goto(link)
  await op.getByTestId('magic-link-sign-in').click()
  await expect(op.getByTestId('magic-link-other-browser')).toBeVisible()
  await other.close()

  await page.goto(link)
  await page.getByTestId('magic-link-sign-in').click()
  await expect(page).not.toHaveURL(/\/(login|sign-in)/)
  expect((await (await page.request.get('/v1/auth/me')).json()).user.email).toBe(email)
  await page.goto(link)
  await page.getByTestId('magic-link-sign-in').click()
  await expect(page.getByTestId('magic-link-invalid')).toBeVisible()
})

test('links only: the admin verifies their address, turns password sign-in off, and everyone signs in by link', async ({ page, browser }) => {
  const admin = S!.admin!
  // The admin's own sign-in by link verifies their address (the last check of the guard).
  await askForLink(page, admin.email)
  await page.goto(linkIn((await mailTo(admin.email, 'Sign in to Separe')).msg.Text)!)
  await page.getByTestId('magic-link-sign-in').click()
  await expect(page).not.toHaveURL(/\/(login|sign-in)/)
  await page.goto('/admin/instance/sign-in')
  const checks = page.getByTestId('password-off-checks')
  for (const id of ['magic_link', 'transport', 'test_email', 'verified_address']) await expect(checks.locator(`[data-check="${id}"]`)).toHaveAttribute('data-ok', 'true')
  await page.getByRole('switch', { name: 'Email and password sign-in' }).click()
  await page.getByTestId('reauth-dialog').getByLabel('Your password').fill(admin.password) // "Confirm it's you"
  await page.getByTestId('reauth-confirm').click()
  await expect(page.getByTestId('password-off-notice')).toBeVisible()

  // A new browser: only the link form, no password field; password sign-in is refused.
  const ctx = await (browser as Browser).newContext()
  const p2 = await ctx.newPage()
  await p2.goto('/admin/login')
  await expect(p2.getByTestId('magic-link-form')).toBeVisible()
  await expect(p2.getByLabel('Password')).toHaveCount(0)
  const pw = await p2.request.post('/v1/auth/login', { data: admin })
  expect(pw.status()).toBe(403)
  expect((await pw.json()).error.code).toBe('password_sign_in_disabled')
  await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE' })
  await askForLink(p2, admin.email)
  await p2.goto(linkIn((await mailTo(admin.email, 'Sign in to Separe')).msg.Text)!)
  await p2.getByTestId('magic-link-sign-in').click()
  await expect(p2).not.toHaveURL(/\/(login|sign-in)/)
  // Back on from the page (afterAll does it too).
  await p2.goto('/admin/instance/sign-in')
  await p2.getByRole('switch', { name: 'Email and password sign-in' }).click()
  await expect(p2.getByTestId('password-off-checks')).toBeVisible()
  await ctx.close()
})

test('"Confirm it\'s you" by email through SMTP: the confirmation link continues two-factor setup in the waiting dialog', async ({ page, context }) => {
  const admin = S!.admin!
  const r = await page.request.post('/v1/auth/login', { data: admin })
  expect(r.ok(), await r.text()).toBe(true)
  await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE' })
  await page.goto('/admin/account/security')
  await page.getByRole('button', { name: 'Set up' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Your password')).toBeVisible()
  await dialog.getByTestId('step-up-send-link').click()
  await expect(dialog.getByTestId('step-up-link-sent')).toBeVisible()
  const { msg, headers: h } = await mailTo(admin.email, 'Confirm it\'s you on Separe')
  expect(Object.keys(h).some((k) => /^list-unsubscribe/i.test(k))).toBe(false)
  expect(msg.Text).toMatch(/change two-factor authentication/)
  const link = /(https?:\/\/\S+\/admin\/step-up#ticket=[A-Za-z0-9_-]{43})/.exec(msg.Text)![1]
  const tab = await context.newPage()
  await tab.goto(link)
  await tab.getByTestId('step-up-confirm').click()
  await expect(tab.getByTestId('step-up-done')).toBeVisible()
  await tab.close()
  // The waiting dialog went on by itself: the authenticator step.
  await expect(dialog.getByText('Scan with your authenticator')).toBeVisible({ timeout: 15_000 })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
})
