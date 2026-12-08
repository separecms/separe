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
    await page.getByLabel('Password').fill(admin.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    // 0.17: signed in, the Studio opens the last or only project, else the project list (navigation.spec.ts covers which).
    await expect(page).not.toHaveURL(/\/login/)
    await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible()
  })
})
