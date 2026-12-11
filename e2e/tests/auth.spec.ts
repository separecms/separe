// Password sign-in (seeded instance). First-run setup: setup-wizard.spec.ts.
import { test, expect, servers } from '../support/fixtures.ts'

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
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeFocused()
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

  // The two-factor step's look and keyboard; the login answer is stubbed (the 2FA flow itself: test/login.test.ts).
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
