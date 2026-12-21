// TES-493: "See as another user". An admin switches to a user from the user's page, a bar on every screen says whose
// eyes they use and that person's role, the Studio shows only what that role sees (the demo's Translator), saving is
// refused until changes are allowed, and Exit returns to the admin's own page. Desktop and 375 px.
//
// Every spec shares the demo admin's session, and the mode belongs to a session: these tests sign in their own admins
// in fresh browser contexts, so no other spec ever runs as someone else.
import { test, expect, uid, seeded, studio, PID } from '../support/fixtures.ts'
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test'

const PASSWORD = 'see-as-password-1'
const LENA = 'lena@example.com'

/** A new person with a session of their own: an instance admin, or a member of the demo project with `role`. */
async function person(api: APIRequestContext, browser: Browser, opts: { instanceAdmin?: boolean; role?: string }): Promise<{ ctx: BrowserContext; name: string; email: string }> {
  const tag = uid('seeas')
  const email = `${tag}@see-as.test`
  const name = `Admin ${tag}`
  const made = await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD, isInstanceAdmin: !!opts.instanceAdmin, ...(opts.instanceAdmin ? { currentPassword: seeded.admin!.password } : {}) } }) // TES-596: a new instance admin asks for step-up
  expect(made.status(), await made.text()).toBe(201)
  if (opts.role) {
    const added = await api.post(`/v1/projects/${PID}/members`, { data: { currentPassword: seeded.admin!.password, email, role: opts.role } })
    expect(added.status(), await added.text()).toBe(201)
  }
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  expect((await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })).ok()).toBeTruthy()
  return { ctx, name, email }
}
const csrf = async (ctx: BrowserContext) => (await (await ctx.request.get('/v1/auth/me')).json()).csrfToken as string
const me = async (ctx: BrowserContext) => (await ctx.request.get('/v1/auth/me')).json()
const lenaId = async (api: APIRequestContext) => {
  const members = (await (await api.get(`/v1/projects/${PID}/members`)).json()).members as { id: string; email: string }[]
  return members.find((m) => m.email === LENA)!.id
}
/** Nothing is wider than the screen: the bar, and the area the screens scroll in below it. */
async function noOverflow(page: Page) {
  const over = await page.evaluate(() => {
    const area = document.querySelector('[data-see-as-scroll]')
    const bar = document.querySelector('[data-testid="see-as-bar"]')
    return [document.documentElement.scrollWidth - document.documentElement.clientWidth, area ? area.scrollWidth - area.clientWidth : 0, bar ? bar.scrollWidth - bar.clientWidth : 0]
  })
  expect(Math.max(...over), `horizontal overflow ${over.join(', ')}`).toBeLessThanOrEqual(1)
}

test('an instance admin sees the Studio as the translator, read-only, and exits', async ({ api, browser }) => {
  const admin = await person(api, browser, { instanceAdmin: true })
  const page = await admin.ctx.newPage()
  const id = await lenaId(api)
  try {
    // Start from the user's page.
    await page.goto(`/admin/instance/users/${id}`)
    await expect(page.getByTestId('see-as-bar')).toHaveCount(0)
    await page.getByTestId('see-as-user').click()
    const dialog = page.getByTestId('see-as-dialog')
    await expect(dialog.getByRole('heading', { name: 'See Separe as Lena Brandt' })).toBeVisible()
    await expect(dialog.getByTestId('see-as-allow')).toHaveAttribute('aria-checked', 'false')
    await dialog.getByTestId('see-as-start').click()

    // The bar: who, and their role in the project on screen.
    const bar = page.getByTestId('see-as-bar')
    await expect(bar).toBeVisible()
    // Lena works in several projects of the demo organization (the use-case projects), so her landing is the
    // organization's home; the bar stays when she opens the Demo site.
    await expect(page).toHaveURL(/\/admin\/(organizations\/|p\/)/)
    await page.goto(`/admin/p/${PID}/`)
    await expect(bar).toBeVisible()
    await expect(bar.getByTestId('see-as-who')).toContainText('Lena Brandt')
    await expect(bar.getByTestId('see-as-role')).toHaveText('Translator')
    await expect(bar.getByTestId('see-as-role')).toBeInViewport() // the name and the role are never cut off, at 375 px too
    await expect(bar).toHaveAttribute('data-read-only', 'true')
    await expect(bar.getByRole('button', { name: 'Exit' })).toBeVisible()
    expect((await me(admin.ctx)).user.email).toBe(LENA)
    await noOverflow(page)

    // The translator's Studio: their content types, nothing of the admin's.
    await page.goto(studio('/content/collections'))
    await expect(bar).toBeVisible()
    const collections = page.getByRole('navigation', { name: 'Content collections' })
    await expect(collections.getByRole('link', { name: 'Blog posts' })).toBeVisible()
    // No Submissions (private types are outside the role's read scope), and Members without the admin's controls.
    await expect(page.getByRole('navigation', { name: 'Content' }).getByRole('link', { name: /^Submissions/ })).toHaveCount(0)
    await page.goto(studio('/settings/members'))
    await expect(bar).toBeVisible()
    await expect(page.getByRole('button', { name: 'Invite member' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Actions for / })).toHaveCount(0)
    await noOverflow(page)
    expect((await admin.ctx.request.get('/v1/instance/users')).status()).toBe(403)
    expect((await admin.ctx.request.get(`/v1/projects/${PID}/tokens`)).status()).toBe(403)
    // The instance screens are not the translator's: the bar stays, and names no project role there.
    await page.goto('/admin/account')
    await expect(bar.getByTestId('see-as-who')).toContainText('Lena Brandt')
    await expect(bar.getByTestId('see-as-role')).toHaveCount(0)
    await noOverflow(page)

    // Read-only: a save is refused by the server, whatever the screen offers.
    const write = await admin.ctx.request.post(`/p/${PID}/v1/data/mutate/production`, { headers: { 'x-csrf-token': await csrf(admin.ctx) },
      data: { mutations: [{ create: { _id: `drafts.${uid('seeas-')}`, _type: 'post', title: 'Not saved' } }] } })
    expect(write.status()).toBe(403)
    expect((await write.json()).error.code).toBe('see_as_read_only')
    // Their account stays theirs.
    expect((await (await admin.ctx.request.get('/v1/auth/sessions')).json()).error.code).toBe('see_as_account_protected')

    // Exit: back on the page it started from, as the admin.
    await bar.getByRole('button', { name: 'Exit' }).click()
    await expect(page).toHaveURL(new RegExp(`/admin/instance/users/${id}$`))
    await expect(page.getByTestId('user-page')).toBeVisible()
    await expect(page.getByTestId('see-as-bar')).toHaveCount(0)
    expect((await me(admin.ctx)).user.email).toBe(admin.email)
    expect((await admin.ctx.request.get('/v1/instance/users')).status()).toBe(200)
  } finally {
    await admin.ctx.request.delete('/v1/see-as', { headers: { 'x-csrf-token': await csrf(admin.ctx) } }).catch(() => null)
    await admin.ctx.close()
  }
})

test('a project admin starts it from Members; changes are allowed only with the switch, and both are in the activity log', async ({ api, browser }) => {
  const admin = await person(api, browser, { role: 'admin' })
  const page = await admin.ctx.newPage()
  try {
    await page.goto(studio('/settings/members'))
    const row = page.locator(`[data-testid="member-row"][data-email="${LENA}"]`)
    await expect(row).toBeVisible()
    await noOverflow(page)
    await row.getByRole('button', { name: `Actions for ${LENA}` }).click()
    await page.getByRole('menuitem', { name: 'See as this user' }).click()
    await page.getByTestId('see-as-dialog').getByTestId('see-as-start').click()

    const bar = page.getByTestId('see-as-bar')
    await expect(bar.getByTestId('see-as-who')).toContainText('Lena Brandt')
    await expect(bar.getByTestId('see-as-role')).toHaveText('Translator')
    await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/`))

    // The switch asks first, then turns the bar to "Changes allowed".
    await bar.getByTestId('see-as-changes').click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('Allow changes as Lena Brandt?')
    await confirm.getByRole('button', { name: 'Allow changes' }).click()
    await expect(bar).toHaveAttribute('data-read-only', 'false')
    await expect(bar).toContainText('Changes allowed')
    const docId = `drafts.${uid('seeas-')}`
    const write = await admin.ctx.request.post(`/p/${PID}/v1/data/mutate/production`, { headers: { 'x-csrf-token': await csrf(admin.ctx) },
      data: { mutations: [{ create: { _id: docId, _type: 'post', title: 'Written as Lena', _lang: 'de' } }] } })
    expect(write.status(), await write.text()).toBe(200)
    await bar.getByTestId('see-as-changes').click()
    await expect(bar).toHaveAttribute('data-read-only', 'true')
    await noOverflow(page)

    await bar.getByRole('button', { name: 'Exit' }).click()
    await expect(page).toHaveURL(/\/settings\/members$/)
    await expect(page.getByTestId('see-as-bar')).toHaveCount(0)
    await expect(page.locator(`[data-testid="member-row"][data-email="${LENA}"]`)).toBeVisible()

    // Activity: the start, the switch and the write, each as "<admin> as Lena Brandt" or by the admin.
    const log = (await (await api.get(`/v1/projects/${PID}/activity?pageSize=100&q=${encodeURIComponent(admin.name)}`)).json()) as { events: { action: string; actor: { label: string } }[] }
    const actions = log.events.map((e) => e.action)
    for (const a of ['see_as.started', 'see_as.changes_allowed', 'see_as.changes_disallowed', 'see_as.ended']) expect(actions, a).toContain(a)
    expect(log.events.some((e) => e.actor.label === `${admin.name} as Lena Brandt`), JSON.stringify(log.events.map((e) => [e.action, e.actor.label]))).toBeTruthy()
    await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ delete: { id: docId } }] } })
  } finally {
    await admin.ctx.request.delete('/v1/see-as', { headers: { 'x-csrf-token': await csrf(admin.ctx) } }).catch(() => null)
    await admin.ctx.close()
  }
})

test('people who may not: an editor has no button, and the owner cannot be seen as by a project admin', async ({ api, browser }) => {
  const editor = await person(api, browser, { role: 'editor' })
  const admin = await person(api, browser, { role: 'admin' })
  try {
    const page = await editor.ctx.newPage()
    await page.goto(studio('/settings/members'))
    await expect(page.locator('[data-testid="member-row"]').first()).toBeVisible()
    await expect(page.getByRole('button', { name: /^Actions for / })).toHaveCount(0)
    const refused = await editor.ctx.request.post('/v1/see-as', { headers: { 'x-csrf-token': await csrf(editor.ctx) }, data: { userId: await lenaId(api), projectId: PID } })
    expect(refused.status()).toBe(403)
    // An instance admin (the demo admin) is out of a project admin's reach.
    const demo = (await (await api.get('/v1/auth/me')).json()).user.id as string
    const higher = await admin.ctx.request.post('/v1/see-as', { headers: { 'x-csrf-token': await csrf(admin.ctx) }, data: { userId: demo, projectId: PID } })
    expect([403, 404]).toContain(higher.status())
    expect((await me(admin.ctx)).seeAs).toBeUndefined()
  } finally {
    await editor.ctx.close()
    await admin.ctx.close()
  }
})
