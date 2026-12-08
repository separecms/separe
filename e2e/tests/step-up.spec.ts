// TES-537 (part B): "Confirm it's you", the step-up confirmation, for a person without a password: Server admin › Backups ›
// Restore… asks for a confirmation link, the link (from the dev inbox in the server log) opens in another tab of the same
// browser, and the waiting dialog goes on by itself. On the `signin` server (global-setup.ts), desktop and 375 px.
// The person signed in a moment ago, which on its own confirms an account without a password (a sign-in of the last 10
// minutes): the first answer of GET /v1/auth/step-up is therefore made "not confirmed" here, so the dialog takes the
// link path. Everything after it is the real server: the link, its use, and the session's confirmation (`until` is the
// link's five minutes). The restore itself is answered here: the server must not enter maintenance mode.
import { readFileSync, statSync } from 'node:fs'
import { request, type Page } from '@playwright/test'
import { test, expect, servers, uid, seeded, studio, PID } from '../support/fixtures.ts'

const S = servers.signin
test.use({ baseURL: S.url, storageState: { cookies: [], origins: [] } })

const logSize = () => statSync(S.log).size
/** The newest link to `email` matching `page` (accept, step-up) that the dev inbox printed after `from`. */
async function linkFor(email: string, from: number, path: RegExp): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const blocks = readFileSync(S.log).subarray(from).toString('utf8').split('[separe email] dev inbox: to=').slice(1).reverse()
    for (const b of blocks) {
      if (!b.startsWith(email)) continue
      const m = new RegExp(`(https?://\\S+${path.source}\\S+)`).exec(b)
      if (m) return m[1]
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`No link for ${email} in ${S.log}`)
}
async function adminClient() {
  const ctx = await request.newContext({ baseURL: S.url })
  const r = await ctx.post('/v1/auth/login', { data: S.admin })
  expect(r.ok(), await r.text()).toBe(true)
  return { ctx, headers: { 'x-csrf-token': (await r.json()).csrfToken as string } }
}
/** An archive to restore on the signin server. */
async function anArchive(): Promise<string> {
  const { ctx, headers } = await adminClient()
  try {
    for (let i = 0; i < 120; i++) {
      const list = (await (await ctx.get('/v1/instance/backups/archives')).json()).archives as { id: string }[]
      if (list?.length) return list[0].id
      const view = await (await ctx.get('/v1/instance/backups')).json()
      if (!view.running && i % 20 === 0) await ctx.post('/v1/instance/backups/run', { headers, data: {} })
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error('no server backup was made')
  } finally { await ctx.dispose() }
}
const noHorizontalScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)

test('a person without a password confirms a restore with a link sent by email', async ({ page, context }) => {
  // An instance admin without a password: invited, and joined without choosing one (the magic link is on).
  const email = `${uid('nopw-')}@signin.e2e.test`
  const { ctx, headers } = await adminClient()
  const from = logSize()
  const inv = await ctx.post('/v1/instance/users', { headers, data: { email, isInstanceAdmin: true, currentPassword: S.admin!.password } }) // TES-596
  expect(inv.ok(), await inv.text()).toBe(true)
  await ctx.dispose()
  await page.goto(await linkFor(email, from, /\/admin\/accept#ticket=/))
  await expect(page.getByTestId('invite-password-optional')).toBeVisible()
  await page.getByRole('button', { name: 'Create account and continue' }).click()
  await expect(page).not.toHaveURL(/\/accept/)
  const id = await anArchive()

  // The first look at the confirmation says "not confirmed" (see the header); every later one is the server's.
  let first = true
  // (A restore always asks, TES-693: the Studio reads GET /v1/auth/step-up?always=1.)
  await page.route((url) => url.pathname === '/v1/auth/step-up', async (route) => {
    if (route.request().method() !== 'GET' || !first) return route.fallback()
    first = false
    await route.fulfill({ json: { confirmed: false, until: null, recent: false, methods: { password: false, code: false, link: true }, remembered: null, remember: null } })
  })
  // The restore is answered here once confirmed (the server must not restore).
  let sent: Record<string, unknown> | null = null
  await page.route(`**/v1/instance/backups/archives/${id}/restore`, (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 400, json: { error: { code: 'e2e_stop', message: 'Stopped by the test after the confirmation' } } }) })

  await page.goto('/admin/instance/backups')
  await page.locator(`[data-archive="${id}"]`).getByRole('button', { name: /Actions for backup/ }).click()
  await page.getByRole('menuitem', { name: 'Restore…' }).click()
  const dialog = page.getByTestId('restore-dialog')
  await dialog.getByTestId('restore-next').click({ timeout: 30_000 })
  const confirm = dialog.getByTestId('restore-confirm')
  await expect(confirm.getByLabel('Your password')).toHaveCount(0)
  const host = (await confirm.locator('label[for="restore-confirm-text"] .font-mono').textContent())!.trim()
  await page.getByLabel(/^Type .* to confirm$/).fill(host)
  const start = dialog.getByTestId('restore-start')
  await expect(start).toBeDisabled()
  await noHorizontalScroll(page)

  const before = logSize()
  await dialog.getByTestId('step-up-send-link').click()
  await expect(dialog.getByTestId('step-up-link-sent')).toBeVisible()
  const link = await linkFor(email, before, /\/admin\/step-up#ticket=/)

  // Another tab of the same browser opens the link and confirms.
  const tab = await context.newPage()
  await tab.goto(link)
  await tab.getByTestId('step-up-confirm').click()
  await expect(tab.getByTestId('step-up-done')).toBeVisible()
  const state = await (await tab.request.get('/v1/auth/step-up')).json()
  expect(state.confirmed).toBe(true)
  expect(Date.parse(state.until) - Date.now()).toBeLessThanOrEqual(5 * 60e3 + 5000) // the link's five minutes
  await tab.close()

  // The dialog notices by itself; the restore goes out with no password.
  await expect(dialog.getByTestId('step-up-confirmed')).toBeVisible({ timeout: 15_000 })
  await expect(start).toBeEnabled()
  await start.click()
  await expect(confirm).toContainText('Stopped by the test after the confirmation')
  expect(sent).toMatchObject({ confirm: host })
  expect(sent).not.toHaveProperty('currentPassword')

  // The same link again: used up.
  const again = await context.newPage()
  await again.goto(link)
  await again.getByTestId('step-up-confirm').click()
  await expect(again.getByTestId('step-up-invalid')).toBeVisible()
  await again.close()
})

// TES-693: "Don't ask again for 1 hour". On the seeded server, in a session of its own (the shared signed-in session of
// the other specs must keep asking): the first admin token asks for the password with the box ticked, the second one
// does not ask at all; Account › Sessions shows it, and "Ask me again" ends it. Desktop and 375 px.
test.describe('remembered confirmation', () => {
  test.use({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })

  test('tick "Don\'t ask again", then a second sensitive change does not ask', async ({ page }) => {
    const login = await page.request.post('/v1/auth/login', { data: seeded.admin })
    expect(login.ok(), await login.text()).toBe(true)
    const csrf = { 'x-csrf-token': (await login.json()).csrfToken as string }
    const made: string[] = []
    const createAdminToken = async () => {
      const label = uid('e2e remembered ')
      made.push(label)
      await page.goto(studio('/settings/api'))
      await page.getByRole('button', { name: 'New token' }).click()
      const dialog = page.getByRole('dialog', { name: 'New API token' })
      await dialog.getByLabel('Name', { exact: true }).fill(label)
      await dialog.getByTestId('token-role').click()
      await page.getByRole('option', { name: 'Admin', exact: true }).click()
      await dialog.getByRole('button', { name: 'Create token' }).click()
    }
    try {
      // First change: the password, with "Don't ask again" ticked.
      await createAdminToken()
      const stepUp = page.getByTestId('reauth-dialog')
      await expect(stepUp).toContainText('Create an API token with admin?')
      const box = stepUp.getByRole('checkbox', { name: /Don't ask again for 1 hour/ })
      await expect(box).not.toBeChecked()
      await noHorizontalScroll(page)
      await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
      await box.check()
      await stepUp.getByTestId('reauth-confirm').click()
      await expect(page.getByRole('heading', { name: 'Token created' })).toBeVisible()
      await page.getByRole('button', { name: 'Done' }).click()

      // Second change: no dialog.
      await createAdminToken()
      await expect(page.getByRole('heading', { name: 'Token created' })).toBeVisible()
      await expect(page.getByTestId('reauth-dialog')).toHaveCount(0)
      await page.getByRole('button', { name: 'Done' }).click()

      // Account › Sessions shows it on this session; "Ask me again" ends it.
      await page.goto('/admin/account/sessions')
      const row = page.getByTestId('session-step-up')
      await expect(row).toContainText('Not asked to confirm changes until')
      await noHorizontalScroll(page)
      await row.getByTestId('session-ask-again').click()
      await expect(page.getByTestId('session-step-up')).toHaveCount(0)
      expect((await (await page.request.get('/v1/auth/step-up')).json()).remembered).toBeNull()
    } finally {
      const tokens = (await (await page.request.get(`/v1/projects/${PID}/tokens?pageSize=500`)).json()).tokens as { id: string; label: string }[]
      for (const t of tokens.filter((x) => made.includes(x.label))) await page.request.delete(`/v1/projects/${PID}/tokens/${t.id}`, { headers: csrf })
      await page.request.delete('/v1/auth/step-up/remember', { headers: csrf })
      await page.request.post('/v1/auth/logout', { headers: csrf })
    }
  })
})
