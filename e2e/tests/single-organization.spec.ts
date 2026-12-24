// TES-624: single-organization mode, on the `signin` server (global-setup.ts: no seed, one organization). While the
// server has one organization: no organization switcher, no All organizations, and Account opens on Profile without
// Overview. The superadmin lands on the organization home, whose sidebar stays in the organization (TES-917); Server admin has the
// organization's own sections (General, Projects, Usage, Members, Roles, Two-factor) are the Organization group
// (/instance/organization/<section>). A section the server has too (API, Email, AI, Approvals…) is one page: the server's
// part, then the organization's (#organization). A second organization brings the usual shape back; deleting it returns
// to one. Desktop only (it changes the server's organizations); the 375 px check runs in a context of its own.
import type { Page } from '@playwright/test'
import { test, expect, servers, uid } from '../support/fixtures.ts'

const S = servers.signin
test.use({ baseURL: S.url, storageState: { cookies: [], origins: [] } })
test.describe.configure({ mode: 'serial' })

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

async function signIn(page: Page) {
  const r = await page.request.post('/v1/auth/login', { data: S.admin })
  expect(r.ok(), await r.text()).toBe(true)
  return { 'x-csrf-token': (await r.json()).csrfToken as string }
}

test('one organization: no switcher or All organizations; its sections in Server admin; Account opens on Profile', async ({ page, browser }) => {
  await signIn(page)
  const orgs = (await (await page.request.get('/v1/organizations')).json()).organizations as { id: string }[]
  expect(orgs).toHaveLength(1)
  const oid = orgs[0].id

  await page.goto('/admin/projects')
  await expect(page.getByTestId('org-switcher')).toHaveCount(0)
  await expect(page.getByTestId('home-logo')).toHaveAttribute('href', '/admin/projects')
  // The organization home, where the superadmin lands: TES-823, no server cards (they are on Server admin › Health),
  // only "Server needs attention (n)" while something does.
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${oid}$`))
  await expect(page.getByTestId('org-home-title')).toBeVisible()
  await expect(page.getByTestId('instance-dashboard')).toHaveCount(0)
  await expect(page.getByTestId('server-getting-started')).toHaveCount(0)
  // TES-881, TES-917: the organization's sidebar, whose links stay in the organization for the instance admin too.
  const orgSidebar = page.getByTestId('org-sidebar')
  await expect(orgSidebar.getByTestId('org-nav-dashboard')).toHaveAttribute('aria-current', 'page')
  await expect(orgSidebar.getByTestId('org-nav-settings')).toHaveAttribute('href', `/admin/organizations/${oid}/settings/general`)
  await orgSidebar.getByTestId('org-nav-settings').click()
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${oid}/settings/general$`))
  await expect(page.getByTestId('org-settings-nav').getByTestId('org-section-tokens')).toHaveAttribute('href', `/admin/organizations/${oid}/settings/tokens`)
  // /organizations is not a page of its own.
  await page.goto('/admin/organizations')
  await expect(page).not.toHaveURL(/\/admin\/organizations\/?$/)

  // Server admin: the Organization group, right after People, with the organization's own sections only.
  await page.goto('/admin/instance/users')
  const nav = page.getByTestId('admin-sidebar').getByRole('navigation', { name: 'Server admin' })
  const group = nav.getByTestId('admin-nav-group-organization')
  await expect(group).toBeVisible()
  expect((await group.getByRole('link').allInnerTexts()).map((x) => x.trim())).toEqual(['General', 'Projects', 'Usage', 'Members', 'Roles', 'Two-factor', 'Single sign-on', 'Member sign-ins', 'Project backups'])
  // No label twice: the server's API, Approvals, Email… hold the organization's part.
  for (const s of ['tokens', 'approvals', 'email', 'ai', 'activity', 'modules']) await expect(nav.getByTestId(`admin-nav-organization-${s}`)).toHaveCount(0)
  await expect(nav.getByTestId('admin-nav-tokens')).toHaveText('API')
  // TES-658: the 208 px sidebar keeps its width; a long label wraps to two lines and is never cut off with an ellipsis.
  expect(Math.round((await page.getByTestId('admin-sidebar').boundingBox())!.width)).toBe(208)
  for (const link of await nav.getByRole('link').all()) {
    const cut = await link.locator('span').first().evaluate((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
    expect(cut, `${await link.textContent()} is cut off`).toBe(false)
  }
  await nav.getByTestId('admin-nav-organization-members').click()
  await expect(page).toHaveURL(/\/admin\/instance\/organization\/members$/)
  await expect(page.getByRole('heading', { name: 'Members', level: 1 })).toBeVisible()
  await expect(nav.getByTestId('admin-nav-organization-members')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('org-settings-page')).toHaveAttribute('data-organization', oid)
  await expect(page.getByTestId('page-breadcrumb')).toContainText('Server admin')
  // TES-925: the organization's backup policy keeps its sub-pages here.
  await nav.getByTestId('admin-nav-organization-backups').click()
  await page.getByTestId('org-backups-tab-policy').click()
  await expect(page).toHaveURL(/\/admin\/instance\/organization\/backups\/policy$/)
  await expect(page.getByTestId('org-backups-on')).toBeVisible()
  // TES-881: a page of both is one page: Server admin › API, then the organization's API (#organization).
  await page.goto('/admin/instance/organization/tokens')
  await expect(page).toHaveURL(/\/admin\/instance\/tokens#organization$/)
  await expect(page.getByRole('heading', { name: 'API', level: 1 })).toBeVisible()
  const part = page.getByTestId('admin-part-organization')
  await expect(part.getByRole('heading', { name: 'API', level: 2 })).toBeVisible()
  await expect(part.getByTestId('org-settings-page')).toHaveAttribute('data-section', 'tokens')
  await page.goto('/admin/instance/organization/email')
  await expect(page).toHaveURL(/\/admin\/instance\/email#organization$/)
  await expect(page.getByTestId('admin-part-organization').getByTestId('org-settings-page')).toHaveAttribute('data-section', 'email')
  // AI: the organization's tab is part of the server's page of the same name.
  await page.goto('/admin/instance/organization/ai/personas')
  await expect(page).toHaveURL(/\/admin\/instance\/ai\/personas#organization$/)
  // Activity: the server's log has the organization's events; its settings are part of Activity › Settings.
  await page.goto('/admin/instance/organization/activity/archive')
  await expect(page).toHaveURL(/\/admin\/instance\/activity\/archive$/)
  await expect(page.getByTestId('admin-part-organization')).toHaveCount(0)
  await page.goto('/admin/instance/organization/activity/settings')
  await expect(page).toHaveURL(/\/admin\/instance\/activity\/settings#organization$/)
  await expect(page.getByTestId('admin-part-organization').getByRole('heading', { name: 'Activity settings', level: 2 })).toBeVisible()
  // ⌘K reaches the sections too (once the Studio has loaded after the navigation: the shortcut is the shell's).
  await expect(page.getByRole('button', { name: 'Search or jump to…' })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox').fill('Modules & plugins')
  await expect(palette.getByRole('option', { name: /Modules & plugins/ }).first()).toBeVisible()
  await page.keyboard.press('Escape')

  // Account: Profile first, no Overview.
  await page.goto('/admin/account')
  await expect(page).toHaveURL(/\/admin\/account\/profile$/)
  // The sections are in the sidebar (the navigation sheet below lg), grouped: You, Security, AI and agents.
  const small = (page.viewportSize()?.width ?? 1440) < 1024
  if (small) await page.getByRole('button', { name: 'Open navigation' }).click()
  const account = (small ? page.getByRole('dialog') : page).getByRole('navigation', { name: 'Account' })
  await expect(account.getByRole('link')).toHaveText([/Profile/, /Notifications/, /Security/, /Sessions/, /AI/, /Connections/])
  await expect(page.getByTestId('account-section-overview')).toHaveCount(0)
  if (small) await page.keyboard.press('Escape')

  // 375 px: the Server admin pages of the organization fit.
  const phone = await browser.newContext({ baseURL: S.url, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, storageState: await page.context().storageState() })
  const p = await phone.newPage()
  for (const url of ['/admin/projects', '/admin/instance/organization/members', '/admin/instance/tokens', '/admin/account/profile']) {
    await p.goto(url)
    await expect(p.locator('h1').first()).toBeVisible()
    expect(await overflowX(p), url).toBeLessThanOrEqual(1)
  }
  await p.goto('/admin/instance/organization/general')
  await p.getByRole('button', { name: 'Open navigation' }).click()
  await expect(p.getByRole('dialog').getByTestId('admin-nav-organization-general')).toBeVisible()
  await phone.close()
})

// TES-871: the organization's Notifications follow the module as the rest of Server admin does. TES-881: they are the
// organization's part of the server's Notifications pages (Rules, Channels, Digests, Delivery log), there only while the
// module is on for the server and for the organization.
test('one organization: its Notifications leave Server admin while the module is off', async ({ page }) => {
  const h = await signIn(page)
  const oid = ((await (await page.request.get('/v1/organizations')).json()).organizations as { id: string }[])[0].id
  const instance = (on: boolean) => page.request.patch('/v1/instance/modules', { headers: h, data: { modules: { notifications: on } } })
  const org = (on: boolean | null) => page.request.patch(`/v1/organizations/${oid}/modules`, { headers: h, data: { modules: { notifications: on } } })
  const before = ((await (await page.request.get('/v1/instance/modules')).json()).modules as { name: string; enabled: boolean }[]).find((m) => m.name === 'notifications')!.enabled
  const nav = page.getByTestId('admin-sidebar').getByRole('navigation', { name: 'Server admin' })
  const part = page.getByTestId('admin-part-organization')
  try {
    expect((await instance(true)).ok()).toBe(true)
    expect((await org(true)).ok()).toBe(true)
    for (const sub of ['', '/digests']) {
      await page.goto(`/admin/instance/notifications${sub}`)
      await expect(nav.getByTestId('admin-nav-notifications')).toBeVisible()
      await expect(part.getByTestId('org-settings-page')).toHaveAttribute('data-section', 'notifications')
      await expect(part.getByTestId('notifications-area')).toHaveAttribute('data-page', sub ? 'digests' : 'rules')
      await expect(page.getByTestId('notifications-tab-rules')).toHaveCount(1) // the server's tabs lead both parts
    }
    // Off for the organization only: the server's own page stays, without the organization's part.
    expect((await org(false)).ok()).toBe(true)
    await page.goto('/admin/instance/notifications')
    await expect(page.getByTestId('admin-page')).toHaveAttribute('data-section', 'notifications')
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    await expect(part).toHaveCount(0)
    // Off for the server: the page goes from Services.
    expect((await instance(false)).ok()).toBe(true)
    await page.goto('/admin/instance/users')
    await expect(nav.getByTestId('admin-nav-email')).toBeVisible()
    await expect(nav.getByTestId('admin-nav-notifications')).toHaveCount(0)
  } finally {
    await org(null)
    await instance(before)
  }
})

test('a second organization brings the switcher, All organizations and Organization settings back', async ({ page }) => {
  const headers = await signIn(page)
  const name = uid('Second org ')
  const made = await page.request.post('/v1/organizations', { headers, data: { name, currentPassword: S.admin!.password } })
  expect(made.status(), await made.text()).toBe(201)
  const second = (await made.json()).organization.id as string
  try {
    await page.goto('/admin/instance/users')
    const nav = page.getByTestId('admin-sidebar').getByRole('navigation', { name: 'Server admin' })
    await expect(nav.getByTestId('admin-nav-users')).toBeVisible()
    await expect(nav.getByTestId('admin-nav-group-organization')).toHaveCount(0)
    // TES-881: Server admin is its own level (no switcher there); the organization's pages have it.
    await expect(page.getByTestId('scope-server-admin')).toBeVisible()
    await page.goto('/admin/instance/organization/members')
    await expect(page).toHaveURL(/\/admin\/instance\/organizations$/)
    await page.goto('/admin/organizations')
    await expect(page.getByRole('heading', { name: 'All organizations', level: 1 })).toBeVisible()
    await expect(page.getByTestId('org-switcher')).toBeVisible()
    // TES-823: neither home has the server cards; Server admin › Health has them.
    await expect(page.getByTestId('instance-dashboard')).toHaveCount(0)
    await page.goto(`/admin/organizations/${second}`)
    await expect(page.getByTestId('org-home-title')).toBeVisible()
    await expect(page.getByTestId('instance-dashboard')).toHaveCount(0)
    await page.goto(`/admin/organizations/${second}/settings/general`)
    await expect(page).toHaveURL(new RegExp(`/admin/organizations/${second}/settings/general$`))
    await page.goto('/admin/account')
    await expect(page).toHaveURL(/\/admin\/account$/)
    if ((page.viewportSize()?.width ?? 1440) < 1024) await page.getByRole('button', { name: 'Open navigation' }).click()
    await expect(page.getByTestId('account-section-overview').last()).toBeVisible()
  } finally {
    const del = await page.request.delete(`/v1/organizations/${second}`, { headers, data: { currentPassword: S.admin!.password } })
    expect(del.ok(), await del.text()).toBe(true)
  }
  // One again.
  expect((await (await page.request.get('/v1/auth/me')).json()).singleOrganization).toBe(true)
})
