// TES-835: two-factor authentication required by policy. A project requires it of its editors; a new editor sees the
// prompt after sign-in (Set up now first and focused, Remind me tomorrow snoozes it for a day) and the days left in the
// top bar. With no grace period the Studio is the setup only: every other screen is gone, Sign out stays, and turning
// two-factor authentication on opens the Studio again. Each test uses its own project, so no other spec is covered.
// TES-846: day one of 30 shows 30 days left; Account › Connections says in place that new agent tokens wait for the
// setup; the members list shows the chip in the Status column; the server's policy reminds the people ticked.
import { createHmac } from 'node:crypto'
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { test, expect, seeded, uid, welcomeOn } from '../support/fixtures.ts'

const PASSWORD = 'two-factor-e2e-password-1'

function base32(s: string) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0, value = 0
  const out: number[] = []
  for (const ch of s.replace(/\s|=+$/g, '').toUpperCase()) {
    value = (value << 5) | A.indexOf(ch); bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8 }
  }
  return Buffer.from(out)
}
function totp(secret: string) {
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const mac = createHmac('sha1', base32(secret)).update(msg).digest()
  const off = mac[mac.length - 1] & 0x0f
  return String((mac.readUInt32BE(off) & 0x7fffffff) % 1e6).padStart(6, '0')
}

/** A project that requires two-factor authentication of its editors, and a new editor in it (without it). */
async function setUp(api: APIRequestContext, graceDays: number) {
  const made = await api.post('/v1/projects', { data: { name: uid('Two-factor ') } })
  expect(made.status(), await made.text()).toBe(201)
  const pid = (await made.json()).project.id as string
  const policy = await api.patch(`/v1/projects/${pid}/two-factor`, { data: { required: true, roles: ['editor'], graceDays } })
  expect(policy.status(), await policy.text()).toBe(200)
  const email = `${uid('tf-')}@two-factor.test`
  const user = await api.post('/v1/instance/users', { data: { email, name: 'Tess Factor', password: PASSWORD } })
  expect(user.status(), await user.text()).toBe(201)
  const added = await api.post(`/v1/projects/${pid}/members`, { data: { currentPassword: seeded.admin!.password, email, role: 'editor' } })
  expect(added.status(), await added.text()).toBe(201)
  return { pid, email, userId: (await user.json()).user.id as string }
}

/** The person's own browser: the prompt switch of the specs is off, the welcome is already done. */
async function signIn(browser: Browser, email: string): Promise<Page> {
  const { viewport } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport })
  await welcomeOn(ctx)
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), `sign in as ${email}`).toBeTruthy()
  const csrf = (await r.json()).csrfToken as string
  // Refused (403) for a person past the deadline: the setup screen comes before any welcome.
  await ctx.request.patch('/v1/auth/onboarding', { data: { welcome: 'skipped', tour: 'skipped' }, headers: { 'x-csrf-token': csrf } })
  return ctx.newPage()
}

async function cleanUp(api: APIRequestContext, page: Page, pid: string, userId: string) {
  await page.context().close()
  await api.delete(`/v1/instance/users/${userId}?force=true`)
  await api.delete(`/v1/projects/${pid}?confirm=${pid}`).catch(() => null)
}

test('the grace period: the prompt after sign-in, Remind me tomorrow, and the days left in the top bar', async ({ api, browser }) => {
  const { pid, email, userId } = await setUp(api, 30)
  const page = await signIn(browser, email)
  try {
    await page.goto(`/admin/p/${pid}/production/dashboard`)
    const prompt = page.getByTestId('two-factor-prompt')
    await expect(prompt).toBeVisible()
    await expect(prompt.getByRole('heading', { name: 'Set up two-factor authentication' })).toBeVisible()
    await expect(prompt.getByTestId('two-factor-lead')).toContainText('requires two-factor authentication for your account')
    await expect(prompt.getByTestId('two-factor-deadline')).toContainText(/Set it up by .+ — 30 days left/)
    await expect(prompt.getByTestId('two-factor-steps').getByRole('listitem')).toHaveCount(3)
    // Set up now is the main action and has the focus; Remind me tomorrow comes before it.
    await expect(prompt.getByRole('button', { name: 'Set up now' })).toBeFocused()
    const notice = page.getByTestId('two-factor-notice')
    await expect(notice).toContainText('30 days left')

    const snooze = page.waitForResponse((r) => r.url().endsWith('/v1/auth/two-factor/remind-later'))
    await prompt.getByRole('button', { name: 'Remind me tomorrow' }).click()
    expect((await snooze).status()).toBe(200)
    await expect(prompt).toHaveCount(0)
    // A day's quiet: the prompt stays away after a reload, the top bar still counts down and links to Account › Security.
    await page.reload()
    await expect(notice).toBeVisible()
    await expect(page.getByTestId('two-factor-prompt')).toHaveCount(0)
    await notice.getByRole('link').click()
    await expect(page).toHaveURL(/\/admin\/account\/security$/)
    // Hidden for the session.
    await page.getByRole('button', { name: 'Hide this notice for this session' }).click()
    await expect(notice).toHaveCount(0)

    // TES-846: agent credentials wait for the setup, said in place (not only as a refusal after a click).
    await page.goto('/admin/account/connections')
    const waits = page.getByTestId('agent-credentials-two-factor')
    await expect(waits).toContainText('wait for two-factor authentication')
    await expect(waits).toContainText('requires two-factor authentication for your account')
    await expect(page.getByTestId('agent-token-new')).toBeDisabled()
    await waits.getByRole('button', { name: 'Set up now' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
  } finally { await cleanUp(api, page, pid, userId) }
})

test('the compliance view: the chip in the Status column, and reminders for the people ticked', async ({ page, api }) => {
  const { pid, email, userId } = await setUp(api, 30)
  const people: string[] = []
  let oid = ''
  try {
    await page.goto(`/admin/p/${pid}/production/settings/members?twoFactor=off`)
    const row = page.getByRole('row').filter({ hasText: email })
    await expect(row.getByTestId('member-status')).toContainText('30 days left')
    // TES-881: the project's policy is the Two-factor tab next to Roles, as in Organization settings.
    await page.getByTestId('settings-tab-two-factor').click()
    await expect(page).toHaveURL(/\/settings\/members\/two-factor$/)
    await expect(page.getByTestId('two-factor-required-switch')).toBeChecked()

    // An organization that requires it of its members: tick two people and remind them in one go.
    const mails: string[] = []
    for (const n of [1, 2, 3]) {
      const e = `${uid('tf-org-')}@two-factor.test`
      const u = await api.post('/v1/instance/users', { data: { email: e, name: `Orla ${n}`, password: PASSWORD } })
      expect(u.status(), await u.text()).toBe(201)
      people.push((await u.json()).user.id); mails.push(e)
    }
    // The first one administers the organization (the demo admin stays in one organization).
    const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: uid('Two-factor org '), administratorEmail: mails[0] } })
    expect(org.status(), await org.text()).toBe(201)
    oid = (await org.json()).organization.id
    for (const e of mails.slice(1)) expect((await api.post(`/v1/organizations/${oid}/members`, { data: { currentPassword: seeded.admin!.password, email: e, role: 'member' } })).status()).toBe(201)
    expect((await api.patch(`/v1/organizations/${oid}/two-factor`, { data: { required: true, roles: ['member'], graceDays: 30 } })).status()).toBe(200)
    await page.goto(`/admin/organizations/${oid}/settings/two-factor`)
    const list = page.getByTestId('two-factor-people')
    // Everyone here without it: the administrator (not covered: no chip) and the two members (covered).
    await expect(list.getByTestId('two-factor-person')).toHaveCount(3)
    await expect(list.getByTestId('two-factor-chip')).toHaveCount(2)
    await expect(list.getByTestId('two-factor-remind-one')).toHaveCount(0) // one person's reminder is in the row's menu
    for (const e of mails.slice(1)) await list.getByRole('checkbox', { name: `Select Orla ${mails.indexOf(e) + 1}` }).check()
    const sent = page.waitForResponse((r) => r.url().endsWith(`/v1/organizations/${oid}/two-factor/reminders`) && r.request().method() === 'POST')
    await page.getByTestId('two-factor-remind-selected').click()
    const r = await sent
    expect(r.status()).toBe(200)
    expect(new Set(r.request().postDataJSON().userIds)).toEqual(new Set(people.slice(1)))
    await expect(page.getByTestId('two-factor-remind-selected')).toHaveCount(0) // the people reminded leave the selection
    await expect(list.getByText(/^Reminded /)).toHaveCount(2)
    // One person again, from the row's menu: at most one reminder a day.
    await list.getByTestId('two-factor-person').filter({ hasText: mails[1] }).getByTestId('two-factor-person-menu').click()
    const again = page.waitForResponse((x) => x.url().endsWith('/two-factor/reminders') && x.request().method() === 'POST')
    await page.getByTestId('two-factor-remind-one').click()
    expect((await (await again).json()).skipped[0].reason).toBe('reminded_recently')
  } finally {
    if (oid) await api.delete(`/v1/organizations/${oid}`).catch(() => null)
    for (const id of [userId, ...people]) await api.delete(`/v1/instance/users/${id}?force=true`)
    await api.delete(`/v1/projects/${pid}?confirm=${pid}`).catch(() => null)
  }
})

test('after the deadline: the setup is the only screen, Sign out stays, and setting it up opens the Studio', async ({ api, browser }) => {
  const { pid, email, userId } = await setUp(api, 0)
  const page = await signIn(browser, email)
  try {
    await page.goto(`/admin/p/${pid}/production/dashboard`)
    const screen = page.getByTestId('two-factor-required')
    await expect(screen).toBeVisible()
    await expect(screen.getByTestId('two-factor-deadline')).toContainText('The deadline was')
    // No Studio around it: no top bar, no navigation; another address shows the same screen.
    await expect(page.locator('[data-app-topbar]')).toHaveCount(0)
    await page.goto('/admin/projects')
    await expect(screen).toBeVisible()
    // The API refuses the session everything else.
    const refused = await page.request.get(`/v1/projects/${pid}`)
    expect(refused.status()).toBe(403)
    expect((await refused.json()).error.code).toBe('two_factor_setup_required')
    // Escape does not dismiss a required setup.
    await page.keyboard.press('Escape')
    await expect(screen).toBeVisible()
    await expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible()

    await screen.getByLabel('Your password').fill(PASSWORD)
    await screen.getByRole('button', { name: 'Continue' }).click()
    const key = screen.getByTestId('two-factor-key')
    await expect(key).toBeVisible()
    await screen.getByLabel('Code from the app').fill(totp((await key.textContent())!))
    await screen.getByRole('button', { name: 'Verify and turn on' }).click()
    await expect(screen.getByTestId('recovery-codes')).toBeVisible()
    await expect(screen.getByRole('button', { name: 'Print' })).toBeVisible()
    await expect(screen.getByRole('button', { name: 'Download .txt' })).toBeVisible()
    await screen.getByRole('button', { name: 'I saved my codes' }).click()
    await expect(screen).toHaveCount(0)
    await expect(page.locator('[data-app-topbar]')).toBeVisible()
    expect((await page.request.get(`/v1/projects/${pid}`)).status()).toBe(200)
  } finally { await cleanUp(api, page, pid, userId) }
})

test('after the deadline, Sign out works', async ({ api, browser }) => {
  const { pid, email, userId } = await setUp(api, 0)
  const page = await signIn(browser, email)
  try {
    await page.goto('/admin/')
    await page.getByTestId('two-factor-required').getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/admin\/login/)
  } finally { await cleanUp(api, page, pid, userId) }
})
