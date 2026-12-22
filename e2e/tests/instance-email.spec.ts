// 0.19 (WS-Q): Server admin › Email configures the server's transport. The seeded server stores the `log` kind
// (scripts/serve-seeded.ts) (the default on localhost is the dev inbox); other specs (invitations)
// rely on the log transport, so these tests never save another kind. A verify failure comes
// from route interception. Runs at desktop and 375 px. 2026-11-16: an account email opens on its own page
// (/instance/email/<message-id>): reload, the back link, an unknown id says not found. TES-941: the list is the message log.
import type { Page } from '@playwright/test'
import { test, expect, servers } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
}
async function pickKind(page: Page, label: string) {
  await page.getByTestId('instance-email-kind').click()
  await page.getByRole('option', { name: label, exact: true }).click()
}

test('Server admin › Email: kind switch shows each kind\'s fields; Test connection verifies without saving', async ({ page, api }) => {
  await page.goto('/admin/instance/email')
  await expect(page.getByTestId('admin-nav-email')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('instance-email-status')).toContainText('Server log')
  await expect(page.getByTestId('instance-email-source')).toHaveText(/^(Saved|Default)$/) // TES-823: never a link to this page
  await expect(page.getByTestId('instance-email-kind')).toContainText('Server log')

  await pickKind(page, 'SMTP')
  await expect(page.getByTestId('instance-smtp-host')).toBeVisible()
  await page.getByTestId('smtp-preset-relay').click()
  await expect(page.getByTestId('instance-smtp-host')).toHaveValue('localhost')
  await expect(page.getByTestId('instance-smtp-port')).toHaveValue('25')
  await expect(page.getByTestId('instance-smtp-security')).toContainText('None')
  await noHorizontalScroll(page)

  await pickKind(page, 'Dev inbox')
  await expect(page.getByTestId('instance-smtp-host')).toHaveCount(0)
  // Check connection is in the Transport card: it checks the transport in use, not the draft below.
  await page.getByTestId('instance-email-verify').click()
  const result = page.locator('[data-testid="instance-email-result"][data-result="verify"]')
  await expect(result).toContainText('The connection works')
  await expect(result).toContainText('Nothing was sent')
  // TES-692: the steps of the check (the server log: one, nothing to connect to).
  await expect(result.locator('[data-step="local"][data-status="ok"]')).toContainText('Server log')
  const view = await (await api.get('/v1/instance/email')).json()
  expect(view.settings.kind).toBe('log')
})

test('Server admin › Email: a failed check shows where it stopped, the server\'s answer and the hint', async ({ page }) => {
  await page.route('**/v1/instance/email', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    await route.fulfill({ status: 422, json: { error: { code: 'email_transport_invalid', message: 'The SMTP server refused the login: 535 5.7.8 Username and Password not accepted',
      hint: 'Check the username and password. Gmail and Google Workspace need an app password', details: { kind: 'smtp', stage: 'auth', response: '535 5.7.8 Username and Password not accepted', smtpCode: 535, transcript: ['connect smtp.gmail.com:587', 'C: AUTH PLAIN <redacted>'],
        // TES-692: the steps of the check, the failing one marked, the later ones skipped.
        steps: [
          { id: 'connect', title: 'Connection', status: 'ok', message: 'Reached smtp.gmail.com:587.' },
          { id: 'greeting', title: 'Greeting', status: 'ok', message: 'The server answered: smtp.gmail.com ESMTP.' },
          { id: 'tls', title: 'Encryption', status: 'ok', message: 'Encrypted with TLSv1.3 (STARTTLS).' },
          { id: 'auth', title: 'Login', status: 'fail', message: 'The SMTP server refused the login: 535 5.7.8 Username and Password not accepted', hint: 'Check the username and password. Gmail and Google Workspace need an app password' },
          { id: 'sender', title: 'Sender', status: 'skipped', message: 'Not checked: an earlier step failed.' },
        ] } } } })
  })
  await page.goto('/admin/instance/email')
  await pickKind(page, 'SMTP')
  await page.getByTestId('smtp-preset-gmail').click()
  await page.getByTestId('instance-smtp-username').fill('someone@gmail.com')
  await page.getByTestId('instance-email-verify').click()
  const result = page.locator('[data-testid="instance-email-result"][data-result="error"]')
  await expect(result).toContainText('The check stopped at login')
  await expect(result.locator('[data-step="auth"][data-status="fail"]')).toContainText('refused the login')
  await expect(result.locator('[data-step="auth"]')).toContainText('app password')
  await expect(result.locator('[data-step="connect"][data-status="ok"]')).toBeVisible()
  await expect(result.locator('[data-step="sender"][data-status="skipped"]')).toBeVisible()
  await expect(result).toContainText('Server: 535')
  await noHorizontalScroll(page)
})

test('Server admin › Email: save and send a test email lands in the account-email log', async ({ page }) => {
  await page.goto('/admin/instance/email')
  await expect(page.getByTestId('instance-email-kind')).toContainText('Server log')
  await expect(page.getByTestId('instance-email-test-to')).toHaveValue('demo@example.com')
  // An unchanged saved setting has nothing to save: change the sender name.
  await page.getByTestId('instance-email-from-name').fill(`Separe E2E ${Date.now()}`)
  await page.getByTestId('instance-email-save').click()
  // TES-537: saving the server's email asks "Confirm it's you" with the password (never a link).
  const stepUp = page.getByTestId('reauth-dialog')
  await expect(stepUp.getByTestId('step-up-send-link')).toHaveCount(0)
  await stepUp.getByLabel('Your password').fill(servers.seeded.admin!.password)
  await page.getByTestId('reauth-confirm').click()
  await expect(page.locator('[data-testid="instance-email-result"][data-result="saved"]')).toContainText('Saved')
  // The test email is its own step, in the Transport card: it goes through the saved transport and saves nothing.
  await page.getByTestId('instance-email-send-test').click()
  await expect(page.locator('[data-testid="instance-email-result"][data-result="test"]')).toBeVisible()
  await noHorizontalScroll(page)
  // TES-941: the server's own mail is in the message log; the link there filters it. The search is in the address.
  await page.getByTestId('instance-email-log').click()
  await expect(page).toHaveURL(/\/instance\/messages\?level=server(,|%2C)organization&type=email&range=30d$/)
  await page.getByRole('textbox', { name: 'Search messages' }).fill('Test email')
  await expect(page).toHaveURL(/[?&]q=Test\+email/)
  const row = page.getByTestId('message-list').locator('tr[data-message]').filter({ hasText: 'Test email from Separe' }).first()
  await expect(row).toBeVisible()
  const id = await row.getAttribute('data-message')
  expect(id).toMatch(/^eml_/)
  await row.getByRole('link').first().click()
  await expect(page).toHaveURL(new RegExp(`/instance/messages/${id}\\?.*q=Test`))
  const email = page.getByTestId('email-message')
  await expect(email).toHaveAttribute('data-state', 'ready')
  await email.getByTestId('email-back').click()
  await expect(page.getByRole('textbox', { name: 'Search messages' })).toHaveValue('Test email')
  await expect(row).toBeVisible()
  // The email's own address in Server admin › Email still opens.
  await page.goto(`/admin/instance/email/${id}`)
  await expect(email).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(email.getByTestId('email-headers')).toContainText('demo@example.com')
  await expect(email.getByTestId('email-level')).toContainText(/Server log|Server transport/)
  await expect(email.getByTestId('email-timeline-entry').first()).toContainText('Logged')
  await noHorizontalScroll(page)
  await page.reload()
  await expect(email).toHaveAttribute('data-id', id!)
  await email.getByTestId('email-back').click()
  await expect(page).toHaveURL(/\/instance\/email$/)
  await page.goto('/admin/instance/email/eml_no_such_email')
  await expect(page.getByTestId('email-message')).toHaveAttribute('data-state', 'not-found')
  await page.getByRole('link', { name: 'Back to Email' }).click()
  await expect(page).toHaveURL(/\/instance\/email$/)
})

test('Server admin › Email: the settings are always editable (no environment lock) and say where they come from', async ({ page }) => {
  await page.goto('/admin/instance/email')
  await expect(page.getByTestId('instance-email-locked')).toHaveCount(0)
  await expect(page.getByTestId('instance-email-form')).toBeVisible()
  await expect(page.getByTestId('instance-email-source')).toHaveText(/^(Saved|Default)$/)
  await expect(page.getByTestId('instance-email-log')).toBeVisible()
  await noHorizontalScroll(page)
})

test('TES-655: Server admin › Email › Organizations turns organization transports off and on (Confirm it\'s you)', async ({ page, api }) => {
  test.skip(test.info().project.name === 'mobile', 'a server-wide setting: one project changes it (layout.spec checks the page at 375 px)')
  await page.goto('/admin/instance/email')
  const toggle = page.getByTestId('instance-email-organizations')
  await expect(toggle).toBeChecked()
  const confirm = async () => {
    const stepUp = page.getByTestId('reauth-dialog')
    await stepUp.getByLabel('Your password').fill(servers.seeded.admin!.password)
    await page.getByTestId('reauth-confirm').click()
  }
  await toggle.click()
  await confirm()
  await expect(toggle).not.toBeChecked()
  expect((await (await api.get('/v1/instance/email')).json()).organizations).toBe(false)
  await toggle.click()
  await confirm()
  await expect(toggle).toBeChecked()
  expect((await (await api.get('/v1/instance/email')).json()).organizations).toBe(true)
  await noHorizontalScroll(page)
})

test('TES-655: Server admin › Site address › Address search picks the geocoder', async ({ page, api }) => {
  test.skip(test.info().project.name === 'mobile', 'a server-wide setting: one project changes it (layout.spec checks the page at 375 px)')
  await page.goto('/admin/instance/site#address-search')
  await expect(page.getByRole('heading', { name: 'Address search', level: 2 })).toBeVisible()
  await expect(page.getByTestId('geocode-public')).toBeChecked()
  await page.getByTestId('geocode-custom').click()
  await page.getByTestId('geocode-url').fill('https://geo.example.com/search')
  await page.getByTestId('geocode-save').click()
  await expect.poll(async () => (await (await api.get('/v1/instance/geocode')).json()).settings.url).toBe('https://geo.example.com/search')
  await page.getByTestId('geocode-off').click()
  await page.getByTestId('geocode-save').click()
  await expect.poll(async () => (await (await api.get('/v1/instance/geocode')).json()).settings.enabled).toBe(false)
  await page.getByTestId('geocode-public').click()
  await page.getByTestId('geocode-save').click()
  await expect.poll(async () => (await (await api.get('/v1/instance/geocode')).json()).source).toBe('default')
  await noHorizontalScroll(page)
})

test('TES-765: Server admin › Site address › Search engines: the administration is never indexed; media may be hidden and stays crawlable', async ({ page, api }) => {
  test.skip(test.info().project.name === 'mobile', 'a server-wide setting: one project changes it')
  const robots = await page.request.get('/robots.txt')
  expect(robots.headers()['content-type']).toMatch(/^text\/plain/)
  // Link preview crawlers may fetch the media and the share cards; the administration is disallowed. Never "Disallow: /".
  const txt = await robots.text()
  for (const line of ['Allow: /images/', 'Allow: /plugins/', 'Disallow: /admin', 'Disallow: /v1/', 'Disallow: /mcp']) expect(txt).toContain(line)
  expect(txt).not.toMatch(/^Disallow: \/$/m)
  expect((await page.request.get('/admin/')).headers()['x-robots-tag']).toBe('noindex, nofollow')
  // TES-825: a part of Site address.
  await page.goto('/admin/instance/site#search-engines')
  await expect(page.getByRole('heading', { name: 'Search engines', level: 2, exact: true })).toBeVisible()
  await expect(page.getByTestId('search-engines-administration')).toContainText('Not indexed')
  await expect(page.getByTestId('search-engines-files')).toContainText('Not indexed')
  await expect(page.getByTestId('search-engines-media')).toContainText('May be indexed')
  await expect(page.getByTestId('search-engines-hide-media')).not.toBeChecked()
  await expect(page.getByTestId('search-engines-robots')).toContainText('Disallow: /admin')
  await page.getByTestId('search-engines-hide-media').click()
  await expect(page.getByTestId('search-engines-media')).toContainText('Not indexed')
  await page.getByTestId('search-engines-save').click()
  await expect.poll(async () => (await (await api.get('/v1/instance/search-engines')).json()).settings.hideMedia).toBe(true)
  await page.getByTestId('search-engines-hide-media').click()
  await page.getByTestId('search-engines-save').click()
  await expect.poll(async () => (await (await api.get('/v1/instance/search-engines')).json()).source).toBe('default')
  await noHorizontalScroll(page)
})
