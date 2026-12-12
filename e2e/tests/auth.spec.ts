// Password sign-in (seeded instance). First-run setup: setup-wizard.spec.ts.
import { createHmac } from 'node:crypto'
import { test, expect, servers, seeded, uid } from '../support/fixtures.ts'

/** RFC 4648 base32 (the secret of POST /v1/auth/2fa/setup) → bytes. */
function base32(s: string) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0, value = 0
  const out: number[] = []
  for (const ch of s.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | A.indexOf(ch); bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8 }
  }
  return Buffer.from(out)
}
/** TES-806: an authenticator app's code (RFC 6238: HOTP with HMAC-SHA1 over 30-second steps, 6 digits). */
function totp(secret: string, step: number) {
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', base32(secret)).update(msg).digest()
  const off = mac[mac.length - 1] & 0x0f
  return String((mac.readUInt32BE(off) & 0x7fffffff) % 1e6).padStart(6, '0')
}
const stepNow = () => Math.floor(Date.now() / 30_000)

test.describe('auth', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  // The first-run setup wizard has its own spec: setup-wizard.spec.ts (WS-O).

  test('sign in with email and password, wrong password is rejected', async ({ page }) => {
    const admin = servers.seeded.admin!
    await page.goto('/admin/')
    await expect(page).toHaveURL(/\/admin\/login$/)
    await page.getByLabel('Email').fill(admin.email)
    await page.getByLabel('Password').fill('not-the-password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    // TES-804: a wrong password keeps the address, empties the password and puts the cursor back in it.
    await expect(page.getByLabel('Email')).toHaveValue(admin.email)
    await expect(page.getByLabel('Password')).toHaveValue('')
    await expect(page.getByLabel('Password')).toBeFocused()
    await expect(page.getByLabel('Password')).toHaveAttribute('aria-invalid', 'true')
    await page.getByLabel('Password').fill(admin.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    // 0.17: signed in, the Studio opens the last or only project, else the project list (navigation.spec.ts covers which).
    await expect(page).not.toHaveURL(/\/login/)
    await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible()
  })

  // TES-804: one frame for the sign-in family: the lockup in a top bar, one card, the main action last.
  test('the sign-in page: the frame, password managers and the keyboard order', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/admin/login')
    await expect(page.getByRole('heading', { name: 'Sign in to Separe', level: 1 })).toBeVisible()
    const frame = page.locator('[data-auth-frame]')
    await expect(frame.locator('header').getByRole('img', { name: 'Separe' })).toBeVisible()
    await expect(frame.locator('header').getByRole('button', { name: 'Theme' })).toBeVisible()
    await expect(page.getByLabel('Email')).toHaveAttribute('autocomplete', 'username')
    await expect(page.getByLabel('Password')).toHaveAttribute('autocomplete', 'current-password')
    // Email, password, Forgot password?, Remember me, Sign in: the order they are read and tabbed in.
    await expect(page.getByLabel('Email')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Password')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeFocused() // TES-810: Tab skips the show-password button
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('remember-me')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused()
    // The whole form fits a 1280 × 800 window: no scrolling for a sign-in.
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
    // Forgot password: the same frame, and the way back under the card.
    await page.getByRole('link', { name: 'Forgot password?' }).click()
    await expect(page.getByRole('heading', { name: 'Reset your password', level: 1 })).toBeVisible()
    await expect(page.getByTestId('auth-below').getByRole('link', { name: 'Back to sign in' })).toBeVisible()
    await page.getByLabel('Email').fill('nobody@example.com')
    await page.getByRole('button', { name: 'Send reset link' }).click()
    await expect(page.getByRole('heading', { name: 'Check your email', level: 1 })).toBeVisible()
    await expect(page.getByText('nobody@example.com')).toBeVisible()
  })

  // TES-805: an eye button in every password field of the sign-in family. It is a toggle with a name of its own, so the
  // field keeps its accessible name and getByLabel('Password') still finds the field alone.
  test('show password: a toggle inside the password fields of sign-in, reset password and accept invite', async ({ page }) => {
    await page.goto('/admin/login')
    const field = page.getByLabel('Password')
    await expect(field).toHaveCount(1)
    await expect(field).toHaveAttribute('type', 'password')
    const show = page.getByRole('button', { name: 'Show password' })
    await expect(show).toHaveAttribute('aria-pressed', 'false')
    await field.fill('secret-words-1')
    await show.click()
    await expect(field).toHaveAttribute('type', 'text')
    const hide = page.getByRole('button', { name: 'Hide password' })
    await expect(hide).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('textbox', { name: 'Password', exact: true })).toHaveValue('secret-words-1')
    await expect(page.getByLabel('Password')).toHaveCount(1)
    await expect(hide).toHaveAttribute('tabindex', '-1') // TES-810: out of the Tab order, still a named toggle
    await hide.press('Enter') // a screen reader presses it from its virtual cursor
    await expect(field).toHaveAttribute('type', 'password')
    // Reset password and accept invite (their tickets are answered here): one toggle per field, each on its own.
    await page.route('**/v1/auth/reset-password/check', (route) => route.fulfill({ json: { valid: true } }))
    await page.goto('/admin/reset#ticket=e2e-reset')
    await expect(page.getByRole('heading', { name: 'Choose a new password', level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Show password' })).toHaveCount(2)
    await page.getByRole('button', { name: 'Show password' }).first().click()
    await expect(page.getByLabel('New password')).toHaveAttribute('type', 'text')
    await expect(page.getByLabel('Repeat password')).toHaveAttribute('type', 'password')
    await page.route('**/v1/auth/accept-invite/check', (route) => route.fulfill({ json: { invitation: { status: 'pending', email: 'new-person@example.com', expiresAt: new Date(Date.now() + 864e5).toISOString(), role: 'editor', project: null, invitedBy: 'Ada', accountExists: false } } }))
    await page.goto('/admin/accept#ticket=e2e-invite')
    await expect(page.getByRole('heading', { name: 'Create your account', level: 1 })).toBeVisible()
    const first = page.locator('input[name="password"]'), second = page.locator('input[name="password2"]')
    await expect(first).toHaveAttribute('type', 'password')
    await expect(page.getByRole('button', { name: 'Show password' })).toHaveCount(2)
    await page.getByRole('button', { name: 'Show password' }).first().click()
    await expect(first).toHaveAttribute('type', 'text')
    await expect(second).toHaveAttribute('type', 'password')
    await expect(page.getByRole('button', { name: 'Hide password' })).toHaveCount(1)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  // TES-806: two-factor sign-in for real. A person of the test's own turns it on through the API with a code computed
  // here, then signs in through the sign-in page: a wrong code, the right one, and later a recovery code.
  test('two-factor sign-in with an authenticator code, a wrong code and a recovery code', async ({ page, api, playwright }) => {
    const email = `${uid('totp-')}@example.com`
    const password = 'totp-e2e-password-1'
    const created = await api.post('/v1/instance/users', { data: { email, name: 'Totp Person', password } })
    expect(created.status(), await created.text()).toBe(201)
    const own = await playwright.request.newContext({ baseURL: seeded.url })
    const login = await own.post('/v1/auth/login', { data: { email, password } })
    expect(login.ok(), await login.text()).toBe(true)
    const headers = { 'x-csrf-token': (await login.json()).csrfToken as string }
    const setup = await own.post('/v1/auth/2fa/setup', { data: { currentPassword: password }, headers })
    expect(setup.ok(), await setup.text()).toBe(true)
    const { secret } = await setup.json() as { secret: string }
    const enrolled = stepNow()
    const enable = await own.post('/v1/auth/2fa/enable', { data: { code: totp(secret, enrolled) }, headers })
    expect(enable.ok(), await enable.text()).toBe(true)
    const { recoveryCodes } = await enable.json() as { recoveryCodes: string[] }
    await own.dispose()

    const signIn = async () => {
      await page.goto('/admin/login')
      await page.getByLabel('Email').fill(email)
      await page.getByLabel('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('heading', { name: 'Two-factor authentication', level: 1 })).toBeVisible()
      await expect(page.getByText(`Signing in as ${email}.`, { exact: false })).toBeVisible()
    }
    await signIn()
    const code = page.getByLabel('Authentication code')
    // A wrong code: the server's message, and the step stays.
    await code.fill(totp(secret, enrolled + 20))
    await page.getByRole('button', { name: 'Verify' }).click()
    await expect(page.getByRole('alert')).toContainText('That code is not valid')
    await expect(page.getByRole('heading', { name: 'Two-factor authentication', level: 1 })).toBeVisible()
    // TES-810: the field is emptied and keeps the cursor, ready for the next code.
    await expect(code).toHaveValue('')
    await expect(code).toBeFocused()
    await expect(code).toHaveAttribute('aria-invalid', 'true')
    // The next code (a code works once: the one used to turn it on is spent).
    await code.fill(totp(secret, Math.max(enrolled + 1, stepNow())))
    await page.getByRole('button', { name: 'Verify' }).click()
    await expect(page).not.toHaveURL(/\/login/)
    const menu = page.getByRole('button', { name: /^Account menu for/ })
    await expect(menu).toBeVisible()
    await menu.click()
    await page.getByRole('menuitem', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/admin\/login$/)
    // A lost device: a recovery code instead, once.
    await signIn()
    await page.getByRole('button', { name: 'Lost your device? Use a recovery code' }).click()
    await page.getByLabel('Recovery code').fill(recoveryCodes[0])
    await page.getByRole('button', { name: 'Verify' }).click()
    await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible()
  })

  // The two-factor step's look and keyboard; the login answer is stubbed (the real flow: the test above and test/login.test.ts).
  test('the two-factor step: the account it signs in, a one-time code field, and the way back', async ({ page }) => {
    await page.route('**/v1/auth/login', (route) => route.fulfill({ json: { twoFactorRequired: true, challenge: 'e2e-challenge' } }))
    await page.goto('/admin/login')
    await page.getByLabel('Email').fill('two-factor@example.com')
    await page.getByLabel('Password').fill('any-password-1')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Two-factor authentication', level: 1 })).toBeVisible()
    await expect(page.getByText('Signing in as two-factor@example.com.', { exact: false })).toBeVisible()
    const code = page.getByLabel('Authentication code')
    await expect(code).toBeFocused()
    await expect(code).toHaveAttribute('autocomplete', 'one-time-code')
    await expect(code).toHaveAttribute('inputmode', 'numeric')
    await page.getByRole('button', { name: 'Lost your device? Use a recovery code' }).click()
    await expect(page.getByLabel('Recovery code')).toBeFocused()
    await page.getByRole('button', { name: 'Use a different account' }).click()
    await expect(page.getByRole('heading', { name: 'Sign in to Separe', level: 1 })).toBeVisible()
    await expect(page.getByLabel('Email')).toHaveValue('two-factor@example.com')
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })
})
