// TES-429: Remember me, the idle warning with "Stay signed in", the explained redirect to the sign-in page (with the
// way back), sign-out in one tab signing out the others, and edits kept on the device when a session ends.
// Every test signs in fresh (its own session), so signing out never touches the shared signed-in state of other specs.
// The server's 12-hour idle timeout is too long to wait for: the tests shorten the session the Studio sees (routes on
// /v1/auth/me and /v1/auth/session) and move the browser clock (page.clock).
import type { Page, Route } from '@playwright/test'
import { test, expect, servers, studio, createDoc, groq, openDoc } from '../support/fixtures.ts'

const admin = servers.seeded.admin!
test.use({ storageState: { cookies: [], origins: [] } })

async function signInWithForm(page: Page, o: { remember?: boolean } = {}) {
  await expect(page).toHaveURL(/\/admin\/login/)
  await page.getByLabel('Email').fill(admin.email)
  await page.getByLabel('Password').fill(admin.password)
  if (o.remember) await page.getByTestId('remember-me').click()
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}
/** A fresh session of the seeded admin for this page's context (no Remember me). */
async function signInWithApi(page: Page) {
  const r = await page.request.post('/v1/auth/login', { data: { email: admin.email, password: admin.password } })
  expect(r.ok(), await r.text()).toBe(true)
}
const sessionCookie = async (page: Page) => (await page.context().cookies()).find((c) => /^separe_session(_\d+)?$/.test(c.name)) // TES-746: separe_session_<port> on localhost
const expiredError = { error: { code: 'session_expired', message: 'Your session ended after 12 hours without activity', details: { reason: 'idle', idleTimeoutMinutes: 720, remember: false }, hint: 'Sign in again' } }

/**
 * The session the Studio sees ends `left()` from now (GET /v1/auth/me and GET /v1/auth/session are answered by the
 * server, then shortened); while `expired()`, both answer 401 session_expired as an ended session would.
 */
async function shortenSession(page: Page, left: () => number, expired: () => boolean) {
  const patch = async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    if (expired()) return route.fulfill({ status: 401, json: expiredError })
    const res = await route.fetch()
    const json = await res.json()
    if (json.session) json.session = { ...json.session, expiresAt: new Date(Date.parse(json.session.serverTime) + left()).toISOString(), endsBy: 'idle' }
    return route.fulfill({ response: res, json })
  }
  await page.route('**/v1/auth/me', patch)
  await page.route('**/v1/auth/session', patch)
}

/** Session behaviour, the same at every width: the mobile project runs only the Server admin › Sign-in methods › Sessions screen below. */
const desktopOnly = () => test.skip(test.info().project.name !== 'desktop', 'session behaviour, not layout: the desktop run covers it')

test('Remember me: unchecked a browser-session cookie, checked a persistent one; the sessions list says which', async ({ page }) => {
  desktopOnly()
  await page.goto('/admin/')
  await expect(page.getByTestId('remember-me')).not.toBeChecked()
  await expect(page.getByText('Signed out when you close the browser or after 12 hours of inactivity.')).toBeVisible()
  await signInWithForm(page)
  const plain = await sessionCookie(page)
  expect(plain?.expires, 'no expiry: the cookie ends with the browser session').toBe(-1)
  expect(plain?.httpOnly).toBe(true)
  expect((await (await page.request.get('/v1/auth/session')).json()).session.remember).toBe(false)

  await page.getByRole('button', { name: /^Account menu for/ }).click()
  await page.getByRole('menuitem', { name: 'Log out' }).click()
  await page.getByTestId('remember-me').click()
  await expect(page.getByText('Stay signed in on this device for 30 days.')).toBeVisible()
  await page.getByTestId('remember-me').click()
  await signInWithForm(page, { remember: true })
  const kept = await sessionCookie(page)
  expect(kept!.expires * 1000 - Date.now()).toBeGreaterThan(29 * 864e5)
  expect(kept!.httpOnly).toBe(true)

  await page.goto('/admin/account/sessions') // TES-446: Account › Sessions
  const row = page.getByTestId('session-row').filter({ hasText: 'This device' })
  await expect(row.getByTestId('session-kind')).toHaveText('Remembered')
  await expect(row).toContainText(/Ends without activity in (29|30) days/)
})

test('idle: a warning two minutes before the timeout; Stay signed in keeps the session', async ({ page }) => {
  desktopOnly()
  await page.clock.install()
  await signInWithApi(page)
  let left = 10 * 60_000
  await shortenSession(page, () => left, () => false)
  await page.goto(studio())
  await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible()
  await expect(page.getByTestId('session-warning')).toHaveCount(0)

  // Eight minutes without input: two minutes are left.
  left = 2 * 60_000 - 1000
  await page.clock.fastForward(8 * 60_000 + 1000)
  const warning = page.getByTestId('session-warning')
  await expect(warning).toBeVisible()
  await expect(warning.getByRole('heading')).toHaveText('Are you still there?')
  await expect(warning.getByTestId('session-countdown')).toHaveText(/^[12]:\d\d$/)

  // Stay signed in: the server counts it as activity and the deadline moves 12 hours on.
  left = 12 * 3600e3
  const extended = page.waitForResponse((r) => r.url().endsWith('/v1/auth/session') && r.request().method() === 'POST')
  await warning.getByTestId('session-stay').click()
  expect((await extended).status()).toBe(200)
  await expect(warning).toBeHidden()
  await expect(page).not.toHaveURL(/\/login/)
})

test('expiry: the tab goes to the sign-in page, says why, and returns to the same page after signing in', async ({ page }) => {
  desktopOnly()
  await page.clock.install()
  await signInWithApi(page)
  let expired = false
  await shortenSession(page, () => 10 * 60_000, () => expired)
  const here = studio('/settings')
  await page.goto(here)
  await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible()

  expired = true // the server ended the session (12 hours without activity)
  await page.clock.fastForward(8 * 60_000 + 1000)
  await expect(page).toHaveURL(/\/admin\/login$/)
  const notice = page.getByTestId('signed-out-notice')
  await expect(notice).toContainText('You were signed out')
  await expect(notice).toContainText('You were signed out after 12 hours of inactivity. Sign in to continue.')

  expired = false
  await signInWithForm(page)
  await expect(page).toHaveURL((u) => u.pathname.startsWith(here))
  await expect(page.getByTestId('signed-out-notice')).toHaveCount(0)
})

test('signing out in one tab signs out the other tabs, which say so', async ({ page, context }) => {
  desktopOnly()
  await signInWithApi(page)
  await page.goto(studio())
  const other = await context.newPage()
  await other.goto('/admin/account')
  await expect(other.getByRole('button', { name: /^Account menu for/ })).toBeVisible()

  await page.getByRole('button', { name: /^Account menu for/ }).click()
  await page.getByRole('menuitem', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/admin\/login$/)
  await expect(page.getByTestId('signed-out-notice')).toHaveCount(0)

  await expect(other).toHaveURL(/\/admin\/login$/)
  await expect(other.getByTestId('signed-out-notice')).toContainText('You signed out in another tab.')
  // Signing in again in one tab brings the other back to where it was.
  await signInWithForm(page)
  await expect(other).toHaveURL(/\/admin\/account$/)
})

test('no lost edits: a save refused because the session ended is kept on the device and restored after signing in', async ({ page, api }) => {
  desktopOnly()
  const id = await createDoc(api, 'author', { name: 'Before sign-out' })
  try {
    await signInWithApi(page)
    let expired = false
    await shortenSession(page, () => 12 * 3600e3, () => expired)
    // The session ends just as the autosave goes out: the save is refused with 401.
    await page.route('**/data/actions/production', (route) => {
      if (!expired) { expired = true }
      return route.fulfill({ status: 401, json: expiredError })
    })
    await openDoc(page, 'author', id)
    const name = page.locator('[data-path="name"] input').first()
    await name.fill('Typed before the session ended')

    await expect(page).toHaveURL(/\/admin\/login$/)
    await expect(page.getByTestId('signed-out-notice')).toContainText('Your unsaved changes in one document are kept on this device')

    await page.unroute('**/data/actions/production')
    expired = false
    await signInWithForm(page)
    const kept = page.getByTestId('kept-edits')
    await expect(kept).toContainText('Unsaved changes from before you were signed out')
    await kept.getByTestId('kept-edits-restore').click()
    await expect(kept).toHaveCount(0)
    await expect(page.locator('[data-path="name"] input').first()).toHaveValue('Typed before the session ended')
    await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
    await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].name`, 'raw')).toBe('Typed before the session ended')
  } finally {
    await api.post(`/p/${servers.seeded.projectId}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
  }
})

test('Server admin › Sign-in methods › Sessions: the limits with their source; a change is saved and reset', async ({ page }) => {
  await signInWithApi(page)
  const csrf = (await (await page.request.get('/v1/auth/me')).json()).csrfToken as string
  try {
    // TES-825: a part of Sign-in methods; the old address takes you there.
    await page.goto('/admin/instance/sessions')
    await expect(page).toHaveURL(/\/instance\/sign-in#sessions$/)
    await expect(page.getByRole('heading', { name: 'Sessions', level: 2 })).toBeVisible()
    const max = page.locator('#session-maxDays')
    // TES-820: 720 minutes are asked as 12 hours.
    await expect(page.locator('#session-idleMinutes')).toHaveValue('12')
    await expect(page.getByTestId('session-idle-unit')).toHaveText('hours')
    await expect(page.locator('#session-rememberDays')).toHaveValue('30')
    await expect(max).toHaveValue('90')
    // TES-693: "Don't ask again" is offered for 60 minutes by default.
    await expect(page.getByTestId('session-step-up-on')).toBeChecked()
    await expect(page.locator('#session-stepUpMinutes')).toHaveValue('60')
    await expect(page.getByTestId('session-settings-save')).toBeDisabled()
    // A longer maximum changes nothing that other specs see.
    await max.fill('91')
    await expect(page.getByText('Every session ends 91 days after signing in, even when it is in use.')).toBeVisible()
    await page.getByTestId('session-settings-save').click()
    await expect(page.getByText('Session settings saved')).toBeVisible()
    expect((await (await page.request.get('/v1/instance/sessions')).json()).settings.maxDays).toBe(91)
    // From the keyboard: the "saved" toast at the bottom right can lie over the form's last row.
    await page.getByRole('button', { name: 'Reset to defaults' }).press('Enter')
    await expect(max).toHaveValue('90')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
  } finally {
    await page.request.delete('/v1/instance/sessions', { headers: { 'x-csrf-token': csrf } })
  }
})
