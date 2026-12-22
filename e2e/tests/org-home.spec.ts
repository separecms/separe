// TES-416 (0.43): the organization home (/organizations/<id>; /projects opens the current organization's) and All
// organizations (/organizations, from the switcher). Switching organization changes the home and its URL; the overview
// shows only the open organization; All organizations lists the seed's two organizations to the superadmin; a member
// sees only what their role allows. Organizations and people are built per test (unique names) through the superadmin
// API, so parallel specs never see each other's state. Desktop and 375 px.
// TES-518: the home is a dashboard of widgets in one order (projects, needs your attention, usage, recent activity);
// each figure is shown once (no stat cards), and every project row carries its setup progress and health.
import { test, expect, uid, seeded, PID } from '../support/fixtures.ts'
import { request, type APIRequestContext, type Browser, type Page } from '@playwright/test'

const PASSWORD = 'org-home-e2e-password-1'

async function ok<T = unknown>(res: Awaited<ReturnType<APIRequestContext['post']>>, status = 0): Promise<T> {
  if (status) expect(res.status(), await res.text()).toBe(status)
  else expect(res.ok(), await res.text()).toBe(true)
  return (res.status() === 204 ? null : await res.json()) as T
}

async function newUser(api: APIRequestContext, name = 'Home Person') {
  const email = `${uid('home-')}@example.com`
  const r = await ok<{ user: { id: string } }>(await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } }), 201)
  return { email, id: r.user.id, name }
}

/** An organization whose own administrator ("owner") creates its projects (the demo admin stays in one organization). */
async function newOrg(api: APIRequestContext, opts: { members?: [string, 'administrator' | 'developer' | 'member'][]; projects?: number } = {}) {
  const name = uid('Home Org ')
  const owner = await newUser(api, 'Home Owner')
  const r = await ok<{ organization: { id: string } }>(await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), administratorEmail: owner.email } }), 201)
  const oid = r.organization.id
  for (const [email, role] of opts.members ?? []) await ok(await api.post(`/v1/organizations/${oid}/members`, { data: { currentPassword: seeded.admin!.password, email, role } }), 201)
  const projects: { id: string; name: string }[] = []
  const ctx = await request.newContext({ baseURL: seeded.url })
  const csrf = (await ok<{ csrfToken: string }>(await ctx.post('/v1/auth/login', { data: { email: owner.email, password: PASSWORD } }))).csrfToken
  for (let i = 0; i < (opts.projects ?? 0); i++) {
    const p = await ok<{ project: { id: string; name: string } }>(await ctx.post(`/v1/organizations/${oid}/projects`, { data: { name: `${name} site ${i + 1}` }, headers: { 'x-csrf-token': csrf } }), 201)
    projects.push(p.project)
  }
  await ctx.dispose()
  return { id: oid, name, projects, owner }
}

async function signIn(browser: Browser, email: string, password = PASSWORD) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  await ok(await ctx.request.post('/v1/auth/login', { data: { email, password } }))
  return ctx.newPage()
}

async function noHorizontalScroll(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])
  expect(sw, 'horizontal overflow').toBeLessThanOrEqual(cw)
}

const title = (page: Page) => page.getByTestId('org-home-title')
const projectCount = (page: Page) => page.getByTestId('org-projects-count')
/** The ids of the widgets the dashboard shows, in their order. */
const widgets = (page: Page) => page.getByTestId('org-dashboard').locator('[data-widget]').filter({ visible: true }).evaluateAll((els) => els.map((e) => e as HTMLElement).sort((a, b) => Number(a.dataset.order) - Number(b.dataset.order)).map((e) => e.dataset.widget))
const box = async (page: Page, id: string) => (await page.getByTestId(id).boundingBox())!

test('the superadmin: switching organization changes the home and its URL; All organizations lists both seed organizations', async ({ page }) => {
  const acme = seeded.organizations!.acme!
  const demo = seeded.organizations!.demo!
  // Without a last organization, /projects opens the one the superadmin is a member of.
  await page.goto('/admin/projects')
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${demo.id}$`))
  await expect(title(page)).toHaveText('Demo organization')
  await expect(projectCount(page)).toHaveText(/^\d+$/) // other specs create projects in the demo organization
  await expect(page.getByTestId(`project-${PID}`)).toBeVisible()
  await expect(page.getByTestId(`project-${acme.projectId}`)).toHaveCount(0)
  await expect(page.getByTestId('org-activity')).toBeVisible() // the seed records activity; the superadmin reads it all
  // One order of importance: the projects, what needs the person, usage, recent activity. No stat cards repeat them.
  await expect(page.getByTestId('server-getting-started')).toHaveCount(0) // TES-823: on Server admin › Health
  // TES-817 (K3): the demo organization's administrators arranged it: the Intro first, then the same order with the
  // house rules (a Text widget) beside the activity.
  expect(await widgets(page)).toEqual(['intro', 'projects', 'attention', 'usage', 'text', 'activity'])
  // The Intro: what the organization holds, in the brand tone, without an image; its first button opens the Demo site.
  const intro = page.getByTestId('dashboard-intro')
  await expect(intro.getByTestId('dashboard-intro-eyebrow')).toHaveText('Demo organization')
  await expect(intro.getByTestId('dashboard-intro-body')).toHaveAttribute('data-tone', 'brand')
  await expect(intro.getByTestId('dashboard-intro-image')).toHaveCount(0)
  await expect(intro.getByTestId('dashboard-text-body')).toContainText('Company website')
  await expect(intro.getByTestId('dashboard-intro-cta').first()).toHaveAttribute('href', new RegExp(`/admin/p/${PID}/production$`))
  await expect(page.locator('[data-testid^="org-stat-"]')).toHaveCount(0)
  const [projects, attention, usage, activity] = [await box(page, 'org-projects'), await box(page, 'org-attention'), await box(page, 'org-usage-card'), await box(page, 'org-activity-card')]
  expect(projects.y).toBeLessThan(attention.y)
  if ((page.viewportSize()?.width ?? 1440) >= 1024) { // two columns: attention and usage side by side
    expect(Math.abs(attention.y - usage.y)).toBeLessThan(2)
    expect(usage.x).toBeGreaterThan(attention.x + attention.width - 1)
  } else { // one column
    expect(usage.y).toBeGreaterThan(attention.y + attention.height - 1)
    expect(Math.abs(usage.x - attention.x)).toBeLessThan(2)
  }
  expect(activity.y).toBeGreaterThan(usage.y)
  // The demo project's row: its setup progress (a link to its dashboard, or "Set up") and its health.
  const row = page.getByTestId(`project-${PID}`)
  await expect(row.getByTestId('project-setup').filter({ visible: true })).toHaveText(/^(\d+ of \d+|Set up)$/)
  await expect(row.getByTestId('project-health').filter({ visible: true })).toBeVisible()
  // What waits is one widget: its heading, and every row a link into a project's Inbox (TES-879: its Needs you) or Submissions.
  const waits = page.getByTestId('org-attention')
  await expect(waits.getByRole('heading', { name: 'Needs your attention' })).toBeVisible()
  for (const l of await waits.getByRole('link').all()) await expect(l).toHaveAttribute('href', /\/admin\/(p\/[^/]+\/[^/]+\/(inbox|submissions)|inbox)$/) // /inbox: calls on the organization (TES-890)
  await expect(page.getByTestId('org-usage-card').getByRole('link', { name: 'Usage details' })).toHaveAttribute('href', new RegExp(`/admin/organizations/${demo.id}/settings/usage$`))
  await noHorizontalScroll(page)

  // Switch to Acme Agency: its home, only its project, the superadmin marker.
  await page.getByTestId('org-switcher').click()
  await page.getByTestId('org-switcher-menu').getByTestId(`org-option-${acme.id}`).click()
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${acme.id}$`))
  await expect(title(page)).toHaveText('Acme Agency')
  await expect(page.getByTestId('org-switcher')).toContainText('Acme Agency')
  await expect(page.getByTestId('org-superadmin')).toBeVisible()
  await expect(projectCount(page)).toHaveText('1')
  await expect(page.getByTestId(`project-${acme.projectId}`)).toBeVisible()
  await expect(page.getByTestId(`project-${PID}`)).toHaveCount(0)
  await expect(page.getByTestId('org-home-usage')).toContainText('of 3') // the seed's Acme quota: 3 projects
  for (const e of await page.getByTestId('org-activity').getByRole('link').all()) await expect(e).not.toHaveAttribute('href', new RegExp(`/p/${PID}/`))
  await noHorizontalScroll(page)

  // A reload keeps it, and /projects now opens Acme (the last one used).
  await page.reload()
  await expect(title(page)).toHaveText('Acme Agency')
  await page.goto('/admin/projects')
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${acme.id}$`))

  // All organizations, from the switcher.
  await page.getByTestId('org-switcher').click()
  await page.getByTestId('org-switcher-all').click()
  await expect(page).toHaveURL(/\/admin\/organizations$/)
  await expect(page.getByRole('heading', { name: 'All organizations', level: 1 })).toBeVisible()
  const groups = page.getByTestId('project-groups')
  await expect(groups.getByTestId(`org-group-${demo.id}`).getByTestId(`project-${PID}`)).toBeVisible()
  await expect(groups.getByTestId(`org-group-${acme.id}`).getByTestId(`project-${acme.projectId}`)).toBeVisible()
  await expect(groups.getByTestId(`org-group-${acme.id}`).getByTestId('org-superadmin')).toBeVisible()
  await expect(groups.locator('section').first()).toHaveAttribute('data-testid', `org-group-${acme.id}`) // the current one first
  await noHorizontalScroll(page)
  await groups.getByTestId(`open-org-${demo.id}`).click()
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${demo.id}$`))
  await expect(title(page)).toHaveText('Demo organization')
  // TES-881: "Dashboard" in the organization's sidebar is current on the home.
  if ((page.viewportSize()?.width ?? 1440) < 1024) await page.getByRole('button', { name: 'Open navigation' }).click()
  await expect(page.getByTestId('org-nav-dashboard').filter({ visible: true })).toHaveAttribute('aria-current', 'page')
})

test('a person in two organizations: each home shows only its own projects and overview', async ({ api, browser }) => {
  const u = await newUser(api)
  const a = await newOrg(api, { members: [[u.email, 'administrator']], projects: 2 })
  const b = await newOrg(api, { members: [[u.email, 'developer']], projects: 1 })
  // The developer of B is in B's project too.
  await ok(await api.post(`/v1/projects/${b.projects[0].id}/members`, { data: { email: u.email, role: 'editor' } }), 201)
  const page = await signIn(browser, u.email)
  await page.goto(`/admin/organizations/${a.id}`)
  await expect(title(page)).toHaveText(a.name)
  await expect(page.getByTestId('org-role')).toHaveText('Administrator')
  await expect(projectCount(page)).toHaveText('2')
  await expect(page.getByTestId('org-members')).toContainText('2 members')
  await expect(page.getByTestId('org-members').getByRole('link', { name: '2 members' })).toHaveAttribute('href', `/admin/organizations/${a.id}/settings/members`) // administrators manage them
  for (const p of a.projects) await expect(page.getByTestId(`project-${p.id}`)).toBeVisible()
  await expect(page.getByTestId(`project-${b.projects[0].id}`)).toHaveCount(0)
  await expect(page.getByTestId('org-home-new-project')).toHaveAttribute('href', `/admin/new?org=${a.id}`)
  await expect(page.getByTestId('org-home-invite')).toBeVisible()

  await page.getByTestId('org-switcher').click()
  await page.getByTestId('org-switcher-menu').getByTestId(`org-option-${b.id}`).click()
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${b.id}$`))
  await expect(title(page)).toHaveText(b.name)
  await expect(page.getByTestId('org-role')).toHaveText('Developer')
  await expect(projectCount(page)).toHaveText('1')
  await expect(page.getByTestId(`project-${b.projects[0].id}`)).toBeVisible()
  for (const p of a.projects) await expect(page.getByTestId(`project-${p.id}`)).toHaveCount(0)
  await expect(page.getByTestId('org-home-new-project')).toBeVisible() // developers create projects
  await expect(page.getByTestId('org-home-invite')).toHaveCount(0) // only administrators invite
  await noHorizontalScroll(page)
  // Several organizations: the logo leads one level up, to All organizations.
  await expect(page.getByTestId('home-logo')).toHaveAttribute('href', '/admin/organizations')
  await page.getByTestId('home-logo').click()
  await expect(page).toHaveURL(/\/admin\/organizations$/)

  // Invite people (administrators): the members page opens with the invitation dialog.
  await page.goto(`/admin/organizations/${a.id}`)
  await page.getByTestId('org-home-invite').click()
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${a.id}/settings/members`))
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${a.id}/settings/members$`))
  await page.context().close()
})

test('a member sees only the projects they can open and no administrator actions or activity', async ({ api, browser }) => {
  const u = await newUser(api)
  const a = await newOrg(api, { members: [[u.email, 'member']], projects: 2 })
  await ok(await api.post(`/v1/projects/${a.projects[0].id}/members`, { data: { email: u.email, role: 'editor' } }), 201)
  await ok(await api.post(`/v1/organizations/${a.id}/members`, { data: { currentPassword: seeded.admin!.password, email: `${uid('pending-')}@example.com`, role: 'member' } }), 201)
  const page = await signIn(browser, u.email)
  await page.goto('/admin/projects')
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${a.id}$`)) // their only organization
  await expect(title(page)).toHaveText(a.name)
  await expect(page.getByTestId('org-switcher')).toHaveCount(0) // one organization: no switcher
  await expect(page.getByTestId('org-role')).toHaveText('Member')
  await expect(projectCount(page)).toHaveText('1')
  await expect(page.getByTestId('org-members')).toContainText('members')
  await expect(page.getByTestId('org-members')).not.toContainText('pending') // invitations are for administrators
  await expect(page.getByTestId('org-members').getByRole('link')).toHaveCount(0) // and so is the members page
  await expect(page.getByTestId(`project-${a.projects[0].id}`)).toBeVisible()
  await expect(page.getByTestId(`project-${a.projects[1].id}`)).toHaveCount(0)
  await expect(page.getByTestId('project-members')).toHaveCount(0) // TES-820: only a project's admins see its members, so no empty column
  await expect(page.getByTestId('org-home-new-project')).toHaveCount(0)
  await expect(page.getByTestId('org-home-invite')).toHaveCount(0)
  await expect(page.getByTestId('org-activity')).toHaveCount(0)
  await expect(page.getByTestId('org-nav-settings')).toBeAttached() // the sidebar's Settings (in the sheet on phones)
  // One organization: the logo is its home, and on the home it only scrolls back to the top.
  await expect(page.getByTestId('home-logo')).toHaveAttribute('href', '/admin/projects')
  await page.getByTestId('home-logo').click()
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${a.id}$`))
  await expect(page.getByTestId('org-attention-empty')).toBeVisible()
  expect(await widgets(page)).toEqual(['projects', 'attention']) // no activity without the permission; usage is the administrators' (TES-820)
  await noHorizontalScroll(page)
  // Another organization's home is not found.
  await page.goto(`/admin/organizations/${seeded.organizations!.acme!.id}`)
  await expect(page.getByText('Organization not found')).toBeVisible()
  await page.context().close()
})
