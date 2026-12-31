// 0.18 (WS-O2): organizations in the Studio, against the real organizations API (WS-O1): the switcher, projects
// grouped by organization, organization settings (members, the last-administrator error, a transfer dry run, quotas,
// tokens, developers renaming, leaving), the suspended banner, Server admin › Organizations and what a member sees.
// Every test builds its own organizations and users through the superadmin API (unique names), so the specs that run
// at the same time on the shared seeded server never see each other's state. Desktop and 375 px.
import { test, expect, uid, seeded, PID } from '../support/fixtures.ts'
import { request, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test'

type Role = 'administrator' | 'developer' | 'member'
const PASSWORD = 'org-e2e-password-1'
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768
const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

async function ok<T = unknown>(res: Awaited<ReturnType<APIRequestContext['post']>>, status = 0): Promise<T> {
  if (status) expect(res.status(), await res.text()).toBe(status)
  else expect(res.ok(), await res.text()).toBe(true)
  return (res.status() === 204 ? null : await res.json()) as T
}

/** A new user with a password (superadmin API). */
async function newUser(api: APIRequestContext, name = 'Org Person') {
  const email = `${uid('org-')}@example.com`
  const r = await ok<{ user: { id: string } }>(await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } }), 201)
  return { email, id: r.user.id, name }
}

/**
 * A new organization with members (existing users join right away) and projects. Projects are created by the
 * organization's own administrator ("owner"), never by the demo admin: a project's creator joins its organization, and
 * other specs rely on the demo admin being in exactly one organization (POST /v1/projects without organizationId).
 */
async function newOrg(api: APIRequestContext, opts: { members?: [string, Role][]; projects?: number; name?: string } = {}) {
  const name = opts.name ?? uid('E2E Org ')
  const owner = opts.projects ? await newUser(api, 'Org Owner') : null
  const r = await ok<{ organization: { id: string; slug: string } }>(await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name, slug: slugOf(name), ...(owner ? { administratorEmail: owner.email } : {}) } }), 201)
  const oid = r.organization.id
  for (const [email, role] of opts.members ?? []) await ok(await api.post(`/v1/organizations/${oid}/members`, { data: { currentPassword: seeded.admin!.password, email, role } }), 201)
  const projects: { id: string; name: string }[] = []
  if (owner) {
    const ctx = await request.newContext({ baseURL: seeded.url })
    const csrf = (await ok<{ csrfToken: string }>(await ctx.post('/v1/auth/login', { data: { email: owner.email, password: PASSWORD } }))).csrfToken
    for (let i = 0; i < opts.projects!; i++) {
      const p = await ok<{ project: { id: string; name: string } }>(await ctx.post(`/v1/organizations/${oid}/projects`, { data: { name: `${name} site ${i + 1}` }, headers: { 'x-csrf-token': csrf } }), 201)
      projects.push(p.project)
    }
    await ctx.dispose()
  }
  return { id: oid, name, slug: r.organization.slug, projects }
}

/** A signed-in page for `email` in a fresh context with this project's viewport. */
async function signIn(browser: Browser, email: string, password = PASSWORD) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  await ok(await ctx.request.post('/v1/auth/login', { data: { email, password } }))
  return ctx.newPage()
}

/** No horizontal scrolling at the current width. */
async function noHorizontalScroll(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])
  expect(sw, 'horizontal overflow').toBeLessThanOrEqual(cw)
}

/**
 * TES-881: an organization's sidebar (from 1024 px; below, the navigation sheet) has its tools (Dashboard, Projects,
 * Usage, Activity) and Settings at the bottom; its Settings list the other sections beside the page.
 */
const hasSidebar = (page: Page) => (page.viewportSize()?.width ?? 1440) >= 1024
const TOOLS = ['Dashboard', 'Projects', 'Usage', 'Activity']

/** The organization's settings list: beside a settings page, or the navigation sheet (opened here) below 1024 px. */
async function settingsNav(page: Page) {
  if (hasSidebar(page)) return page.getByRole('navigation', { name: 'Organization settings' })
  await page.getByRole('button', { name: 'Open navigation' }).click()
  return page.getByRole('dialog').getByRole('navigation', { name: 'Organization settings' })
}

/** Opens a section: a tool from the organization's sidebar, a settings section from Settings (the sheet on phones). */
async function openSection(page: Page, label: string) {
  if (TOOLS.includes(label) && hasSidebar(page)) {
    await page.getByTestId('org-sidebar').getByRole('link', { name: label, exact: true }).click()
    return
  }
  if (hasSidebar(page) && !(await page.getByRole('navigation', { name: 'Organization settings' }).isVisible())) await page.getByTestId('org-nav-settings').click()
  await (await settingsNav(page)).getByRole('link', { name: label, exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0) // the sheet closes on navigation
}

/** What this person sees on a settings page: the organization's tools (without Dashboard) and its settings sections. */
async function sections(page: Page): Promise<{ tools: string[]; settings: string[] }> {
  const texts = async (l: Locator) => (await l.allInnerTexts()).map((s) => s.trim())
  const nav = await settingsNav(page)
  await expect(nav.getByRole('link').first()).toBeVisible()
  const settings = await texts(nav.getByRole('link'))
  const tools = (await texts((hasSidebar(page) ? page.getByTestId('org-sidebar') : page.getByRole('dialog')).getByRole('navigation', { name: 'Organization' }).getByRole('link')))
    .filter((t) => t !== 'Dashboard' && t !== 'Settings')
  if (!hasSidebar(page)) {
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  return { tools, settings }
}

test.describe('organization switcher', () => {
  test('appears with several organizations, lists them with roles, and switching opens the organization\'s home', async ({ api, browser }) => {
    const u = await newUser(api)
    const a = await newOrg(api, { members: [[u.email, 'administrator']], projects: 1 })
    const b = await newOrg(api, { members: [[u.email, 'developer']], projects: 1 })
    const page = await signIn(browser, u.email)
    await page.goto('/admin/projects')
    const sw = page.getByTestId('org-switcher')
    await expect(sw).toBeVisible()
    await sw.click()
    const menu = page.getByTestId('org-switcher-menu')
    await expect(menu.getByTestId(`org-option-${a.id}`)).toContainText('Administrator')
    await expect(menu.getByTestId(`org-option-${b.id}`)).toContainText('Developer')
    await expect(menu.getByRole('combobox')).toHaveCount(0) // two organizations: no search field
    await menu.getByTestId(`org-option-${b.id}`).click()
    await expect(sw).toContainText(b.name)
    // TES-416: the switcher opens the organization's home; All organizations lists the current one first.
    await expect(page).toHaveURL(new RegExp(`/admin/organizations/${b.id}$`))
    await expect(page.getByTestId('org-home-title')).toHaveText(b.name)
    await expect(page.getByTestId('org-projects')).toContainText('No projects you can open here yet') // a developer outside B's project
    await expect(page.getByTestId(`project-${a.projects[0].id}`)).toHaveCount(0)
    await page.goto('/admin/organizations')
    await expect(page.getByTestId('project-groups').locator('section').first()).toHaveAttribute('data-testid', `org-group-${b.id}`)
    await noHorizontalScroll(page)
    await page.context().close()
  })

  test('is hidden for a person in one organization, and the projects are not grouped', async ({ api, browser }) => {
    const u = await newUser(api)
    const a = await newOrg(api, { members: [[u.email, 'administrator']], projects: 1 })
    const page = await signIn(browser, u.email)
    await page.goto('/admin/projects')
    await expect(page.getByTestId(`project-${a.projects[0].id}`)).toBeVisible()
    await expect(page.getByTestId('org-switcher')).toHaveCount(0)
    await expect(page.getByTestId('project-groups')).toHaveCount(0)
    await page.context().close()
  })

  test('searches when there are many organizations', async ({ api, browser }) => {
    const u = await newUser(api)
    const orgs = []
    for (let i = 0; i < 6; i++) orgs.push(await newOrg(api, { members: [[u.email, 'member']] }))
    const page = await signIn(browser, u.email)
    await page.goto('/admin/projects')
    await page.getByTestId('org-switcher').click()
    const menu = page.getByTestId('org-switcher-menu')
    await menu.getByRole('combobox').fill(orgs[4].name)
    await expect(menu.getByTestId(`org-option-${orgs[4].id}`)).toBeVisible()
    await expect(menu.getByTestId(`org-option-${orgs[0].id}`)).toHaveCount(0)
    await page.context().close()
  })

  test('the project header shows the organization', async ({ page, api }) => {
    const project = await ok<{ organization: { name: string } }>(await api.get(`/v1/projects/${PID}`))
    await page.goto(`/admin/p/${PID}/production/dashboard`)
    if ((page.viewportSize()?.width ?? 1440) < 1024) { // the switcher is in the navigation sheet below 1024 px
      await page.getByRole('button', { name: 'Open navigation' }).click()
      await expect(page.getByRole('dialog').getByTestId('org-switcher')).toContainText(project.organization.name)
    } else {
      await expect(page.getByTestId('org-switcher')).toContainText(project.organization.name)
    }
  })
})

test('All organizations groups the projects by organization, with New project where you may create', async ({ api, browser }) => {
  const u = await newUser(api)
  // Administrators open every project of their organization; a developer or member only the ones they are in.
  const a = await newOrg(api, { members: [[u.email, 'administrator']], projects: 1 })
  const b = await newOrg(api, { members: [[u.email, 'member']], projects: 1 })
  const c = await newOrg(api, { members: [[u.email, 'administrator']] })
  await ok(await api.patch(`/v1/organizations/${c.id}`, { data: { suspended: true } }))
  const page = await signIn(browser, u.email)
  await page.goto('/admin/organizations') // TES-416: the grouped list moved here
  const ga = page.getByTestId(`org-group-${a.id}`)
  await expect(ga.getByRole('heading', { name: a.name })).toBeVisible()
  await expect(ga.getByTestId(`project-${a.projects[0].id}`)).toBeVisible()
  await expect(ga.getByRole('link', { name: `New project in ${a.name}` })).toHaveAttribute('href', `/admin/new?org=${a.id}`)
  const gb = page.getByTestId(`org-group-${b.id}`)
  await expect(gb).toContainText('No projects you can open') // a member who is in none of its projects
  await expect(gb.getByRole('link', { name: 'New project' })).toHaveCount(0)
  const gc = page.getByTestId(`org-group-${c.id}`)
  await expect(gc).toContainText('Suspended')
  await expect(gc.getByRole('link', { name: 'New project' })).toHaveCount(0) // suspended
  await noHorizontalScroll(page)
  await page.context().close()
})

test.describe('organization settings', () => {
  test('the project\'s shell: the organization\'s sidebar collapses to icons and remembers it; Settings list their sections; phones use the sheet', async ({ page, api }) => {
    const a = await newOrg(api)
    await page.goto(`/admin/organizations/${a.id}/settings/general`)
    // TES-881: the breadcrumb (the organization › Settings) above the section's <h1>.
    const crumbs = page.getByTestId('page-breadcrumb')
    await expect(crumbs).toContainText(a.name)
    await expect(crumbs).toContainText('Settings')
    await expect(page.getByTestId('crumb-organization')).toHaveAttribute('href', `/admin/organizations/${a.id}`)
    if (hasSidebar(page)) {
      const sidebar = page.getByTestId('org-sidebar')
      await expect(sidebar.getByTestId('org-sidebar-heading-name')).toHaveText(a.name)
      expect((await sidebar.getByRole('navigation', { name: 'Organization' }).getByRole('link').allInnerTexts()).map((s) => s.trim())).toEqual(['Dashboard', 'Projects', 'Usage', 'Activity'])
      await expect(sidebar.getByTestId('org-nav-settings')).toHaveAttribute('aria-current', 'true')
      await expect(page.getByRole('navigation', { name: 'Organization settings' }).getByRole('heading', { name: 'Access' })).toBeVisible()
      await sidebar.getByRole('button', { name: 'Collapse sidebar' }).click()
      await expect(sidebar).toHaveAttribute('data-collapsed', 'true')
      await page.reload()
      await expect(page.getByTestId('org-sidebar')).toHaveAttribute('data-collapsed', 'true')
      await page.getByTestId('org-section-members').focus()
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(new RegExp(`/organizations/${a.id}/settings/members$`))
      await page.getByRole('button', { name: 'Expand sidebar' }).click()
      await expect(page.getByTestId('org-sidebar')).not.toHaveAttribute('data-collapsed', 'true')
      // A tool is a page of its own: no settings list, and the tool is current.
      await page.getByTestId('org-nav-usage').click()
      await expect(page).toHaveURL(new RegExp(`/organizations/${a.id}/settings/usage$`))
      await expect(page.getByTestId('org-nav-usage')).toHaveAttribute('aria-current', 'page')
      await expect(page.getByRole('navigation', { name: 'Organization settings' })).toHaveCount(0)
      await expect(page.getByTestId('admin-sidebar')).toHaveCount(0)
    } else {
      await expect(page.getByTestId('org-sidebar')).toBeHidden()
      await openSection(page, 'Members')
      await expect(page).toHaveURL(new RegExp(`/organizations/${a.id}/settings/members$`))
      await expect(page.getByRole('heading', { name: 'Members', level: 1 })).toBeVisible()
      await noHorizontalScroll(page)
    }
  })

  test('invite a member and change a role', async ({ page, api }) => {
    const v = await newUser(api, 'Vera Member')
    const a = await newOrg(api, { members: [[v.email, 'member']] })
    await page.goto(`/admin/organizations/${a.id}/settings/members`)
    // TES-881: the breadcrumb names the organization (a link to its dashboard) and Settings; the section's title is the
    // page's one <h1>.
    await expect(page.getByTestId('crumb-organization')).toHaveAttribute('href', `/admin/organizations/${a.id}`)
    await expect(page.getByTestId('crumb-settings')).toHaveText('Settings')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(['Members'])
    const invitee = `${uid('invitee-')}@example.com`
    await page.getByTestId('org-invite').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Email').fill(invitee)
    await dialog.getByText('Developer', { exact: true }).click()
    await dialog.getByTestId('org-invite-submit').click()
    // The log transport sends no email, so the dialog shows the invitation link.
    await expect(dialog).toContainText('Invitation link')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByTestId('org-invitations')).toContainText(invitee)
    // TES-952: an open invitation is revoked in the list, after a question.
    const revoke = page.getByRole('button', { name: `Revoke the invitation for ${invitee}` })
    await revoke.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(revoke).toBeVisible()
    await revoke.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke invitation' }).click()
    await expect(page.getByText('Invitation revoked')).toBeVisible()
    await expect(page.getByTestId('org-invitations')).toHaveCount(0)

    await page.getByRole('combobox', { name: `Role of ${v.name}` }).click()
    await page.getByRole('option', { name: 'Developer' }).click()
    await expect(page.getByRole('combobox', { name: `Role of ${v.name}` })).toContainText('Developer')
    const members = await ok<{ members: { email: string; role: string }[] }>(await api.get(`/v1/organizations/${a.id}/members`))
    expect(members.members.find((m) => m.email === v.email)?.role).toBe('developer')
    await noHorizontalScroll(page)
  })

  test('demoting the last administrator explains why it is refused', async ({ page, api }) => {
    const u = await newUser(api, 'Only Admin')
    const a = await newOrg(api, { members: [[u.email, 'administrator']] })
    await page.goto(`/admin/organizations/${a.id}/settings/members`)
    await expect(page.getByTestId(`org-member-${u.email}`)).toContainText('Last administrator')
    await page.getByRole('combobox', { name: `Role of ${u.name}` }).click()
    await page.getByRole('option', { name: 'Member' }).click()
    const alert = page.getByTestId('last-admin-alert')
    await expect(alert.getByText('An organization needs at least one administrator')).toHaveCount(1)
    await expect(alert).toContainText('Make another member an administrator first')
    await expect(page.getByRole('combobox', { name: `Role of ${u.name}` })).toContainText('Administrator')
  })

  test('transfer a project: dry run preview, then confirm', async ({ page, api }) => {
    const a = await newOrg(api, { projects: 1 })
    const b = await newOrg(api)
    const pid = a.projects[0].id
    await page.goto(`/admin/organizations/${a.id}/settings/projects`)
    await page.getByTestId(`transfer-${pid}`).click()
    const dialog = page.getByTestId('transfer-dialog')
    await dialog.getByTestId('transfer-target').click()
    await page.getByRole('option', { name: b.name }).click()
    await dialog.getByTestId('transfer-preview-button').click()
    const preview = dialog.getByTestId('transfer-preview')
    await expect(preview).toContainText('Preview (nothing changed yet)')
    await expect(preview).toContainText(b.name)
    await expect(preview).toContainText('move with the project') // the server's effects
    const orgOf = async () => (await ok<{ project: { organizationId: string } }>(await api.get(`/v1/projects/${pid}`))).project.organizationId
    expect(await orgOf()).toBe(a.id) // the dry run changed nothing
    await dialog.getByTestId('transfer-confirm').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Transfer project' }).click()
    await expect(page.getByText(`moved to ${b.name}`)).toBeVisible()
    expect(await orgOf()).toBe(b.id)
  })

  test('transfer a project from its own Settings › General', async ({ page, api }) => {
    const a = await newOrg(api, { projects: 1 })
    const b = await newOrg(api)
    const pid = a.projects[0].id
    await page.goto(`/admin/p/${pid}/production/settings/general`)
    const section = page.getByTestId('transfer-section')
    await expect(section).toContainText(a.name)
    await section.getByTestId('transfer-open').click()
    const dialog = page.getByTestId('transfer-dialog')
    await dialog.getByTestId('transfer-target').click()
    await page.getByRole('option', { name: b.name }).click()
    await dialog.getByTestId('transfer-preview-button').click()
    await expect(dialog.getByTestId('transfer-preview')).toContainText(b.name)
    await dialog.getByTestId('transfer-confirm').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Transfer project' }).click()
    await expect(page.getByText(`moved to ${b.name}`)).toBeVisible()
    const org = (await ok<{ project: { organizationId: string } }>(await api.get(`/v1/projects/${pid}`))).project.organizationId
    expect(org).toBe(b.id)
    await expect(section).toContainText(b.name) // the section follows the project's new organization
  })

  test('a project over the quota shows the limit and the usage', async ({ page, api }) => {
    const a = await newOrg(api, { projects: 1 })
    await ok(await api.patch(`/v1/organizations/${a.id}`, { data: { quotas: { projects: 1 } } }))
    await page.goto(`/admin/organizations/${a.id}/settings/projects`)
    await page.getByTestId('org-new-project').click()
    await page.getByRole('dialog').getByLabel('Project name').fill('One too many')
    await page.getByTestId('org-create-project').click()
    const alert = page.getByTestId('quota-alert')
    await expect(alert).toContainText('limit of 1 projects')
    await expect(alert).toContainText('It uses 1 now.')
  })

  test('usage shows quotas and bars; tokens show the secret once', async ({ page, api }) => {
    const a = await newOrg(api, { projects: 1 })
    await ok(await api.patch(`/v1/organizations/${a.id}`, { data: { quotas: { projects: 3 } } }))
    await page.goto(`/admin/organizations/${a.id}/settings/usage`)
    // TES-831: a tile per quota (a bar where one is set), the request history, storage by kind and the projects table.
    await expect(page.getByTestId('usage-tile-projects')).toContainText('33% of 3')
    await expect(page.getByRole('progressbar', { name: 'Projects used' })).toBeVisible()
    await expect(page.getByTestId('usage-tile-members')).toContainText('No limit')
    await expect(page.getByTestId('org-usage-requests')).toBeVisible()
    await expect(page.getByTestId('org-usage-storage-sources')).toContainText('Media library')
    await expect(page.getByTestId('org-usage-projects').getByRole('row')).toHaveCount(2)
    await page.getByTestId('usage-tile-projects').click()
    await expect(page).toHaveURL(/\/settings\/projects$/)
    await page.goBack()
    await noHorizontalScroll(page)
    await openSection(page, 'API')
    await page.getByTestId('org-new-token').click()
    await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('CI agent')
    await page.getByTestId('org-create-token').click()
    await expect(page.getByRole('dialog')).toContainText('tsg_')
    await expect(page.getByRole('dialog')).toContainText('it is not shown again')
  })

  test('an organization token can require approval and have a rate limit, set when created and changed later', async ({ page, api }) => {
    const a = await newOrg(api, { projects: 1 })
    await page.goto(`/admin/organizations/${a.id}/settings/tokens`)
    await page.getByTestId('org-new-token').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name', { exact: true }).fill('Careful agent')
    // TES-532: a rate limit like project and instance tokens.
    const rate = dialog.getByTestId('org-token-rate-limit')
    await rate.getByRole('switch', { name: /Rate limit/ }).click()
    await rate.getByRole('spinbutton', { name: 'Requests per minute' }).fill('0')
    await expect(rate).toContainText('Enter a whole number from 1 to 100,000.')
    await expect(page.getByTestId('org-create-token')).toBeDisabled()
    await rate.getByRole('spinbutton', { name: 'Requests per minute' }).fill('60')
    const approval = dialog.getByTestId('org-token-approval')
    await expect(approval).toContainText('Require approval')
    await approval.getByRole('switch', { name: /Ask before every change/ }).click()
    await expect(approval.getByRole('switch', { name: /Ask before every change/ })).toBeChecked()
    await noHorizontalScroll(page)
    await page.getByTestId('org-create-token').click()
    await expect(dialog).toContainText('tsg_')
    await dialog.getByRole('button', { name: 'Done' }).click()
    type Tokens = { tokens: { id: string; label: string; agentPolicy: { requireApproval: string[] } | null; rateLimit: number | null }[] }
    const token = async () => (await ok<Tokens>(await api.get(`/v1/organizations/${a.id}/tokens`))).tokens.find((t) => t.label === 'Careful agent')!
    expect((await token()).agentPolicy).toEqual({ requireApproval: ['writes'] })
    expect((await token()).rateLimit).toBe(60)
    await expect(page.getByTestId('org-token-rate').first()).toHaveText('60/min')

    // Changed later: ask before publishing only, and no rate limit.
    await page.getByRole('button', { name: 'Limits and approval for Careful agent' }).click()
    const edit = page.getByRole('dialog')
    await expect(edit.getByRole('spinbutton', { name: 'Requests per minute' })).toHaveValue('60')
    await edit.getByTestId('org-token-rate-limit').getByRole('switch', { name: /Rate limit/ }).click()
    await edit.getByRole('button', { name: /Ask before publishing/ }).click()
    await noHorizontalScroll(page)
    await page.getByTestId('org-save-policy').click()
    await expect(page.getByText('Token settings saved')).toBeVisible()
    expect((await token()).agentPolicy).toEqual({ requireApproval: ['content.publish'] })
    expect((await token()).rateLimit).toBeNull()
  })

  test('a developer renames the organization; the slug and the settings stay with others', async ({ api, browser }) => {
    const u = await newUser(api)
    const a = await newOrg(api, { members: [[u.email, 'developer']] })
    const page = await signIn(browser, u.email)
    await page.goto(`/admin/organizations/${a.id}/settings`)
    await expect(page).toHaveURL(new RegExp(`/organizations/${a.id}/settings/general$`))
    // TES-551: every member reads the organization's AI instructions; feat/org-roles: and its roles (read-only)
    expect(await sections(page)).toEqual({ tools: ['Projects', 'Usage'], settings: ['General', 'Roles', 'AI'] })
    await expect(page.getByRole('combobox', { name: 'Default role for new users' })).toBeDisabled()
    // TES-743: slugs are unique on the server, so only the instance admin changes them (a taken one would name another organization).
    await expect(page.getByTestId('org-slug')).toHaveAttribute('data-state', 'locked')
    await expect(page.getByTestId('org-slug-edit')).toHaveCount(0)
    const renamed = `${a.name} renamed`
    await page.getByLabel('Name', { exact: true }).fill(renamed) // TES-830: the Brand card below has a Display name
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Organization saved')).toBeVisible()
    expect((await ok<{ organization: { name: string } }>(await api.get(`/v1/organizations/${a.id}`))).organization.name).toBe(renamed)
    await page.context().close()
  })

  test('the instance admin changes a slug; a taken slug is explained', async ({ page, api }) => {
    const a = await newOrg(api)
    await page.goto(`/admin/organizations/${a.id}/settings/general`)
    // The slug is locked: Edit asks first (links and the organization's address use it), then it is editable.
    await expect(page.getByTestId('org-slug')).toHaveAttribute('data-state', 'locked')
    await page.getByTestId('org-slug-edit').click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toContainText('Change the slug?')
    await ask.getByRole('button', { name: 'Edit slug' }).click()
    await page.getByLabel('Slug').fill('acme') // the seed's Acme Agency
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByTestId('org-slug-hint')).toContainText('Another organization uses "acme"')
    await expect(page.getByTestId('org-slug-hint').getByRole('button', { name: /^Use acme-/ })).toBeVisible() // a free one to use
    await page.getByLabel('Slug').fill(`${a.slug}-2`)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Organization saved')).toBeVisible()
    await expect(page.getByTestId('org-slug')).toHaveAttribute('data-state', 'locked') // saved: locked again
    expect((await ok<{ organization: { slug: string } }>(await api.get(`/v1/organizations/${a.id}`))).organization.slug).toBe(`${a.slug}-2`)
  })
})

test('a suspended organization shows a read-only banner and disables writes', async ({ api, browser }) => {
  const u = await newUser(api)
  const a = await newOrg(api, { members: [[u.email, 'administrator']], projects: 1 })
  await ok(await api.patch(`/v1/organizations/${a.id}`, { data: { suspended: true } }))
  const page = await signIn(browser, u.email)
  await page.goto(`/admin/p/${a.projects[0].id}/production/settings/general`)
  const banner = page.getByTestId('suspended-banner')
  await expect(banner).toContainText('This organization is suspended')
  await expect(banner.getByRole('button', { name: 'Lift suspension' })).toHaveCount(0) // only the superadmin lifts it
  await expect(page.getByText('Read-only: this organization is suspended')).toBeVisible()
  await expect(page.getByLabel('Project name')).toBeDisabled()
  await noHorizontalScroll(page)
  await page.context().close()
})

test('the superadmin manages organizations in Server admin › Organizations', async ({ page, api }) => {
  const full = await newOrg(api, { projects: 1 })
  const empty = await newOrg(api)
  await page.goto('/admin/instance/organizations?pageSize=500') // TES-364: the list pages (50 by default); every organization of this run on one page
  await expect(page.getByTestId('admin-nav-organizations')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('admin-nav-modules')).toBeAttached()
  const table = page.getByTestId('admin-organizations')
  await expect(table.getByTestId(`admin-org-${full.id}`)).not.toContainText('Suspended') // TES-824: no chip while active
  await noHorizontalScroll(page)

  // Create.
  const name = uid('Northwind ')
  await page.getByTestId('new-organization').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name').fill(name)
  // A fresh user as its administrator: the demo admin stays in exactly one organization (other specs create projects
  // with POST /v1/projects and no organizationId).
  const owner = await newUser(api, 'Northwind Owner')
  await dialog.getByLabel('First administrator').fill(owner.email)
  await dialog.getByTestId('create-organization').click()
  // TES-596 (third review): naming its administrator asks "Confirm it's you".
  const stepUp = page.getByTestId('reauth-dialog')
  await expect(stepUp).toContainText('Give a role that administers?')
  await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
  await stepUp.getByTestId('reauth-confirm').click()
  await expect(table.getByText(name)).toBeVisible()

  const actions = async (o: { id: string; name: string }) => table.getByTestId(`admin-org-${o.id}`).getByRole('button', { name: `Actions for ${o.name}` }).click()
  // Suspend (confirmed).
  await actions(full)
  await page.getByRole('menuitem', { name: 'Suspend…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Suspend organization' }).click()
  await expect(table.getByTestId(`admin-org-${full.id}`)).toContainText('Suspended')
  // Quotas.
  await actions(full)
  await page.getByRole('menuitem', { name: 'Quotas…' }).click()
  const quotas = page.getByTestId('quota-dialog')
  await expect(quotas.getByLabel('Projects')).toHaveValue('')
  await quotas.getByLabel('Projects').fill('5')
  await quotas.getByTestId('save-quotas').click()
  await expect(quotas).toHaveCount(0)
  expect((await ok<{ organization: { quotas: { projects?: number } } }>(await api.get(`/v1/organizations/${full.id}`))).organization.quotas.projects).toBe(5)
  // An organization with projects cannot be deleted; an empty one can.
  await actions(full)
  await expect(page.getByRole('menuitem', { name: /Delete/ })).toBeDisabled()
  await page.keyboard.press('Escape')
  await actions(empty)
  await page.getByRole('menuitem', { name: /Delete/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete organization' }).click()
  await expect(table.getByTestId(`admin-org-${empty.id}`)).toHaveCount(0)
})

test('a member sees only their organizations, Projects and Usage, and can leave', async ({ api, browser }) => {
  // The seed's Acme administrator belongs to Acme Agency only.
  const acme = seeded.organizations!.acme!
  const demoOrg = seeded.organizations!.demo!
  const acmePage = await signIn(browser, acme.admin.email, acme.admin.password)
  await acmePage.goto('/admin/projects')
  await expect(acmePage.getByTestId(`project-${acme.projectId}`)).toBeVisible()
  await expect(acmePage.getByTestId(`project-${PID}`)).toHaveCount(0)
  await expect(acmePage.getByTestId('org-switcher')).toHaveCount(0)
  await acmePage.goto(`/admin/organizations/${demoOrg.id}/settings`)
  await expect(acmePage.getByText('Organization not found')).toBeVisible()
  await acmePage.goto('/admin/instance/organizations')
  await expect(acmePage).toHaveURL(new RegExp(`/admin/organizations/${acme.id}$`)) // TES-416: /projects opens the organization's home
  await acmePage.context().close()

  // A plain member: Projects and Usage; no New project; Leave.
  const u = await newUser(api)
  const a = await newOrg(api, { members: [[u.email, 'member']], projects: 1 })
  const page = await signIn(browser, u.email)
  // TES-881: Settings is the first settings section this role sees (the roles, read-only: feat/org-roles).
  await page.goto(`/admin/organizations/${a.id}/settings`)
  await expect(page).toHaveURL(new RegExp(`/organizations/${a.id}/settings/roles$`))
  expect(await sections(page)).toEqual({ tools: ['Projects', 'Usage'], settings: ['Roles', 'AI'] })
  await openSection(page, 'Projects')
  await expect(page).toHaveURL(new RegExp(`/organizations/${a.id}/settings/projects$`))
  await expect(page.getByTestId('org-new-project')).toHaveCount(0)
  // Leave is in the Danger zone under the member's first section; the sidebar has no ⋯ menu.
  await expect(page.getByTestId('org-more')).toHaveCount(0)
  await expect(page.getByTestId('org-danger-zone')).toContainText('Your role in')
  await page.getByTestId('org-leave').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave organization' }).click()
  await expect(page).toHaveURL(/\/admin\/projects$/)
  const members = await ok<{ members: { email: string }[] }>(await api.get(`/v1/organizations/${a.id}/members`))
  expect(members.members.some((m) => m.email === u.email)).toBe(false)
  await page.context().close()
})
