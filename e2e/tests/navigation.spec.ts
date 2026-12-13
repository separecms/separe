// 0.17 navigation (TES-311): where the Studio opens, the sidebar that shows tools when they are used, module-gated
// entries, the fourteen settings sections and the one Server admin area for the instance. 2026-11-16 (owner): the sidebar in
// sections (Dashboard; Content, Work, Insights, Developer; Help and Settings), each collapsible and remembered, the
// current page's section opening by itself, plugin tools in the section they name, empty sections gone. TES-517 (C1):
// SEO is one entry in Insights; Search insights, AI visibility and Share images are tabs of its page.
// Runs on desktop and in the 375 px "mobile" project (the project navigation sits in a sheet on phones).
import { test, expect, studio, servers, PID, adminNav } from '../support/fixtures.ts'
import type { Locator, Page } from '@playwright/test'

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024
const LAST_PROJECT = 'separe.lastProject'
const MODULES = ['automations', 'firewall', 'translation', 'analytics'] as const
const ON_BY_DEFAULT = ['ai', 'forms'] as const // 0.54: modules too, but on until an admin turns them off
const SECTIONS = ['General', 'Websites', 'Languages & URLs', 'Structure', 'Media', 'Feeds', 'AI', 'Members', 'Preview links', 'API', 'Email', 'Modules & plugins', 'Data', 'Data retention', 'Client details', 'Firewall'] // TES-700: Client details (the e2e server has every module on); TES-517: thirteen (B14: Data retention); no Maps (in Media), no Activity (a tab of Activity), no entry per plugin; // 0.32: Traffic became Analytics (Developer) and Firewall; 0.34: Activity (retention and archive); 0.37: AI (TES-374); 0.40: Maps (TES-385)

/** /v1/auth/me answers with only the demo project, plus `extra` projects (so other specs' projects do not count). */
async function meWithProjects(page: Page, extra: { id: string; name: string }[] = []) {
  await page.route((u) => u.pathname === '/v1/auth/me', async (route) => {
    const res = await route.fetch()
    if (!res.ok()) return route.fulfill({ response: res })
    const me = await res.json()
    const demo = (me.projects as { id: string }[]).filter((p) => p.id === PID)
    const fakes = extra.map((x) => ({ ...demo[0], ...x, settings: {}, archivedAt: null }))
    await route.fulfill({ response: res, json: { ...me, projects: [...demo, ...fakes] } })
  })
}

/** The last-project key: set to `pid`, or removed (null), before every page load. */
async function lastProject(page: Page, pid: string | null) {
  await page.addInitScript(([key, value]) => {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  }, [LAST_PROJECT, pid] as const)
}

/**
 * Every module off but ai and forms, as on a fresh instance: GET /v1/projects/<demo> and GET /v1/instance/modules say so (the
 * seeded e2e instance turns them all on, and that setting is shared by the specs running at the same time).
 */
async function modulesOff(page: Page) {
  await page.route((u) => u.pathname === `/v1/projects/${PID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, modules: [...ON_BY_DEFAULT.map((name) => ({ name, enabled: true, source: 'default' })), ...MODULES.map((name) => ({ name, enabled: false, source: 'default' }))] } })
  })
  await page.route((u) => u.pathname === '/v1/instance/modules', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, modules: body.modules.map((m: { name: string }) => ({ ...m, enabled: (ON_BY_DEFAULT as readonly string[]).includes(m.name), source: 'default' })) } })
  })
}

/** Paths of optional-module pages: no navigation entry may link to one while its module is off. */
const MODULE_PAGES = [/\/automations(\/|$)/, /\/production\/analytics(\/|$|\?)/, /\/settings\/firewall/, /\/translations\/workflow/, /\/instance\/(analytics|firewall)/]
const moduleLinks = async (scope: Locator) => (await scope.locator('a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? '')))
  .filter((href) => MODULE_PAGES.some((re) => re.test(href)))

/** The project navigation: the sidebar on desktop, the sheet behind "Open navigation" on phones. */
async function projectNav(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Project' })
  if (isPhone(page)) {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    return page.getByRole('dialog').getByRole('navigation', { name: 'Project' })
  }
  return nav.first()
}

const SECTION_ORDER = ['content', 'work', 'insights', 'developer']
const sectionsOf = (nav: Locator) => nav.locator('[data-nav-section]').evaluateAll((els) => els.map((el) => el.getAttribute('data-nav-section')))

/** Opens the Developer section if it is closed. */
async function openDeveloper(nav: Locator) {
  const toggle = nav.getByTestId('nav-section-developer')
  if ((await toggle.getAttribute('data-state')) !== 'open') await toggle.click()
  await expect(toggle).toHaveAttribute('data-state', 'open')
}

/** The settings section names this person sees (left nav on desktop, the picker's options on phones). */
async function settingsSections(page: Page): Promise<string[]> {
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    await page.getByTestId('settings-section-picker').click()
    await expect(page.getByRole('option', { name: 'General' })).toBeVisible()
    const names = (await page.getByRole('option').allInnerTexts()).map((s) => s.trim())
    await page.keyboard.press('Escape')
    return names
  }
  const nav = page.getByRole('navigation', { name: 'Settings sections' })
  await expect(nav.getByRole('link', { name: 'General' })).toBeVisible()
  return (await nav.getByRole('link').allInnerTexts()).map((s) => s.trim())
}

test.describe('landing', () => {
  test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } })

    test('signing in opens the only project on its Dashboard, not the project list', async ({ page }) => {
      await meWithProjects(page)
      await lastProject(page, null)
      const admin = servers.seeded.admin!
      await page.goto('/admin/login')
      await page.getByLabel('Email').fill(admin.email)
      await page.getByLabel('Password').fill(admin.password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/dashboard$`))
      await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
    })
  })

  test('with a session, /admin/ opens the only project on its Dashboard', async ({ page }) => {
    await meWithProjects(page)
    await lastProject(page, null)
    await page.goto('/admin/')
    await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/dashboard$`))
  })

  test('several projects: the last one opens; without a last project the list does', async ({ page }) => {
    await meWithProjects(page, [{ id: 'e2efake', name: 'Second site' }])
    await lastProject(page, PID)
    await page.goto('/admin/')
    await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/dashboard$`))

    const fresh = await page.context().newPage()
    await meWithProjects(fresh, [{ id: 'e2efake', name: 'Second site' }])
    await lastProject(fresh, null)
    await fresh.goto('/admin/')
    await expect(fresh).toHaveURL(/\/admin\/organizations\/[^/]+$/) // TES-416: the list is the current organization's home
    await expect(fresh.getByTestId('org-home-title')).toBeVisible()
    await fresh.close()
  })

  test('a stored project the person no longer has falls back to the list', async ({ page }) => {
    await meWithProjects(page, [{ id: 'e2efake', name: 'Second site' }])
    await lastProject(page, 'gone-project')
    await page.goto('/admin/')
    await expect(page).toHaveURL(/\/admin\/organizations\/[^/]+$/) // TES-416: /projects opens the current organization's home
  })

  test('the project root opens the Dashboard, also without a dataset in the URL', async ({ page }) => {
    await page.goto(studio(''))
    await expect(page).toHaveURL(/\/production\/dashboard$/)
    await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
    await page.goto(`/admin/p/${PID}`)
    await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/dashboard$`))
  })
})

test.describe('sidebar', () => {
  test('Dashboard, then the sections in order, then Settings; Developer is collapsed until opened', async ({ page }) => {
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    for (const id of ['content', 'media', 'releases', 'submissions', 'presentation', 'translations', 'dashboard', 'settings'])
      await expect(nav.locator(`[data-nav="${id}"]`), id).toBeVisible()
    await expect(nav.getByRole('link', { name: 'Agent guide' })).toHaveCount(0)
    // The sections, as quiet headers that collapse their tools (plugin tools load a moment later).
    await expect(nav.locator('[data-nav-section]')).toHaveCount(SECTION_ORDER.length)
    expect(await sectionsOf(nav)).toEqual(SECTION_ORDER)
    for (const [id, label] of [['content', 'Content'], ['work', 'Work'], ['insights', 'Insights'], ['developer', 'Developer']])
      await expect(nav.getByTestId(`nav-section-${id}`), id).toHaveText(label)
    for (const [section, ids] of [['content', ['content', 'media', 'releases', 'calendar', 'presentation', 'translations', 'trash']], ['work', ['submissions', 'notes', 'discussions', 'automations']], ['insights', ['analytics', 'activity']]] as const) {
      const shown = await nav.locator(`[data-nav-section="${section}"] [data-nav]`).evaluateAll((els) => els.map((el) => el.getAttribute('data-nav')))
      expect(shown.filter((x) => (ids as readonly string[]).includes(x!)), section).toEqual(ids)
    }
    // Dashboard first, Settings last (2026-11-22: Help is on the right of the top bar).
    const all = await nav.locator('[data-nav]').evaluateAll((els) => els.map((el) => el.getAttribute('data-nav')))
    expect(all[0]).toBe('dashboard')
    expect(all.at(-1)).toBe('settings')
    expect(all).not.toContain('help')

    // Developer: collapsed by default, opens with its header (keyboard too) and is remembered.
    const toggle = nav.getByTestId('nav-section-developer')
    await expect(toggle).toHaveAttribute('data-state', 'closed')
    await expect(nav.locator('[data-nav="schema"]')).toBeHidden()
    await toggle.focus()
    await page.keyboard.press('Enter')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    for (const id of ['schema', 'query']) await expect(nav.locator(`[data-nav="${id}"]`), id).toBeVisible()
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem('separe.nav.sections') ?? '{}')).developer).toBe(true)
    await nav.locator('[data-nav="query"]').click()
    await expect(page).toHaveURL(/\/production\/query$/)
  })

  test('a collapsed section is remembered; the current page\'s section opens by itself', async ({ page }) => {
    await page.goto(studio('/content'))
    let nav = await projectNav(page)
    const work = () => nav.getByTestId('nav-section-work')
    await expect(work()).toHaveAttribute('data-state', 'open')
    await work().click()
    await expect(work()).toHaveAttribute('data-state', 'closed')
    await expect(nav.locator('[data-nav="submissions"]')).toBeHidden()
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem('separe.nav.sections') ?? '{}')).work).toBe(false)
    // Still collapsed after a reload.
    await page.reload()
    nav = await projectNav(page)
    await expect(work()).toHaveAttribute('data-state', 'closed')
    if (isPhone(page)) await page.keyboard.press('Escape')
    // On one of its pages, the section opens.
    await page.goto(studio('/submissions'))
    nav = await projectNav(page)
    await expect(work()).toHaveAttribute('data-state', 'open')
    await expect(nav.locator('[data-nav="submissions"]')).toHaveAttribute('aria-current', 'page')
  })

  test('the Developer section opens by itself on a developer page', async ({ page }) => {
    await page.goto(studio('/query'))
    const nav = await projectNav(page)
    await expect(nav.getByTestId('nav-section-developer')).toHaveAttribute('data-state', 'open')
    await expect(nav.locator('[data-nav="query"]')).toHaveAttribute('aria-current', 'page')
  })

  test('plugin tools sit in the section they name: SEO in Insights (its tabs have no entry) and Developer', async ({ page }) => {
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    const insights = nav.locator('[data-nav-section="insights"]')
    await expect(insights.getByRole('link', { name: 'SEO', exact: true })).toHaveAttribute('href', /\/plugins\/seo\/seo$/)
    for (const name of ['AI visibility', 'Search insights', 'Share images']) await expect(nav.getByRole('link', { name, exact: true }), name).toHaveCount(0)
    await openDeveloper(nav)
    const dev = nav.locator('[data-nav-section="developer"] [data-nav]')
    const devItems = await dev.evaluateAll((els) => els.map((el) => el.getAttribute('data-nav')))
    expect(devItems.slice(0, 2)).toEqual(['schema', 'query']) // built-in tools first, plugin tools (Deploys) after them
    expect(devItems.slice(2).every((x) => /\/plugins\//.test(x ?? ''))).toBe(true)
  })

  test('TES-517: SEO is one page with tabs from four plugins; every tab has its own URL and keeps SEO active', async ({ page }) => {
    await page.goto(studio('/plugins/geo/geo#llms'))
    const tabs = page.getByTestId('tool-tabs')
    await expect(tabs).toHaveAttribute('data-tool', 'seo/seo')
    const labels = (await tabs.getByRole('link').allTextContents()).filter((x) => x !== 'Search insights') // on when the project turned it on
    expect(labels).toEqual(['Audit', 'AI visibility', 'Share images'])
    await expect(tabs.getByRole('link', { name: 'AI visibility' })).toHaveAttribute('aria-current', 'page')
    await tabs.getByRole('link', { name: 'Share images' }).click()
    await expect(page).toHaveURL(/\/plugins\/og\/share-images$/)
    await expect(page.getByTestId('og-tool')).toBeVisible()
    await tabs.getByRole('link', { name: 'Audit' }).click()
    await expect(page).toHaveURL(/\/plugins\/seo\/seo$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(['SEO audit']) // TES-525: the tab bar does not repeat "SEO"
    await expect(page.getByRole('tab', { name: 'Content types' })).toHaveCount(0) // settings live in Plugin settings only
    const nav = await projectNav(page)
    await expect(nav.getByRole('link', { name: 'SEO', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('the collapsed sidebar groups the icons by section, in the same order', async ({ page }) => {
    test.skip(isPhone(page), 'the sidebar collapses on desktop only')
    await page.goto(studio('/content'))
    await page.getByRole('button', { name: 'Collapse sidebar' }).click()
    const nav = page.getByRole('navigation', { name: 'Project' }).first()
    const groups = nav.getByRole('group')
    await expect(groups).toHaveCount(SECTION_ORDER.length)
    expect(await sectionsOf(nav)).toEqual(SECTION_ORDER)
    await expect(nav.getByRole('group', { name: 'Insights' }).getByRole('link', { name: 'SEO', exact: true })).toBeVisible()
    await expect(nav.getByRole('group', { name: 'Developer' }).getByRole('link', { name: 'Schema' })).toBeVisible() // all icons, whatever is collapsed
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
    await expect(nav.getByTestId('nav-section-content')).toBeVisible()
  })

  test('an editor\'s Insights holds only SEO (no Analytics or Activity); sections keep their order', async ({ page }) => {
    await page.route((u) => u.pathname === `/v1/projects/${PID}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const res = await route.fetch()
      const body = await res.json()
      await route.fulfill({ response: res, json: { ...body, role: 'editor', permissions: ['content:read', 'content:write', 'assets:write'] } })
    })
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    const insights = nav.locator('[data-nav-section="insights"]')
    await expect(insights.getByRole('link', { name: 'SEO', exact: true })).toBeVisible() // plugin tools loaded
    expect(await insights.locator('[data-nav]').count()).toBe(1)
    const sections = await sectionsOf(nav)
    expect(sections).toEqual(SECTION_ORDER.filter((s) => sections.includes(s)))
    await expect(nav.locator('[data-nav="activity"], [data-nav="analytics"], [data-nav="schema"]')).toHaveCount(0)
  })

  test('Settings has its sections for an admin (the demo has Feeds on), and nothing else', async ({ page }) => {
    await page.goto(studio('/settings'))
    await expect(page).toHaveURL(/\/settings\/general$/)
    // TES-517: no Plugin settings group; a plugin's settings open with Configure in Modules & plugins.
    expect(await settingsSections(page)).toEqual(SECTIONS)
    // General keeps the name, the id, the default dataset and the danger zone; the modules are in Modules & plugins.
    await expect(page.getByLabel('Project name')).toBeVisible()
    await expect(page.getByTestId('project-modules')).toHaveCount(0)
    await page.goto(studio('/settings/plugins'))
    await expect(page.getByRole('heading', { name: 'Modules & plugins', level: 1 })).toBeVisible()
    await expect(page.getByTestId('project-modules').locator('[data-module]').first()).toBeVisible()
    await page.getByRole('tab', { name: /^Plugins/ }).click() // modules-ui: the plugins are the second tab
    await expect(page.getByTestId('project-plugins-list').locator('[data-plugin="seo"]').getByTestId('plugin-configure')).toHaveAttribute('href', /\/settings\/plugin-settings\/seo$/)
    // The email log and the suppression list are Insights › Email log.
    const nav = await projectNav(page)
    await expect(nav.locator('[data-nav="email"]')).toHaveAttribute('href', /\/email$/)
    if (isPhone(page)) await page.keyboard.press('Escape')
    // Activity settings are a tab of the Activity page.
    await page.goto(studio('/activity'))
    await page.getByTestId('activity-tab-settings').click()
    await expect(page).toHaveURL(/\/activity\/settings$/)
    await expect(page.getByTestId('activity-settings')).toBeVisible()
  })
})

test.describe('modules', () => {
  test('modules on: Automations, Analytics, Firewall, Email delivery and the translation workflow are there', async ({ page }) => {
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    await openDeveloper(nav)
    await expect(nav.locator('[data-nav="automations"]')).toBeVisible()
    await expect(nav.locator('[data-nav="analytics"]')).toBeVisible()
    if (isPhone(page)) await page.keyboard.press('Escape')
    await page.goto(studio('/settings'))
    expect(await settingsSections(page)).toContain('Firewall')
    await page.goto(studio('/email'))
    await expect(page.getByTestId('email-tab-suppressions')).toBeVisible()
    await page.goto(studio('/translations'))
    for (const t of ['jobs', 'review', 'glossary']) await expect(page.getByTestId(`translations-tab-${t}`)).toBeVisible() // TES-641
    // TES-517: Presentation is core; the seeded project has a preview URL.
    await page.goto(studio('/settings/websites'))
    await expect(page.getByRole('textbox', { name: 'Preview URL' }).first()).toBeVisible()
  })

  test('modules off: their entries disappear everywhere', async ({ page }) => {
    await modulesOff(page)
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    await openDeveloper(nav)
    await expect(nav.locator('[data-nav="query"]')).toBeVisible()
    await expect(nav.locator('[data-nav="automations"]')).toHaveCount(0)
    await expect(nav.locator('[data-nav="analytics"]')).toHaveCount(0)
    expect(await moduleLinks(nav), 'sidebar links to module pages').toEqual([])
    if (isPhone(page)) await page.keyboard.press('Escape')

    await page.goto(studio('/settings'))
    const sections = await settingsSections(page)
    expect(sections).not.toContain('Traffic')
    expect(sections).toContain('Email')
    if (!isPhone(page)) expect(await moduleLinks(page.getByRole('navigation', { name: 'Settings sections' })), 'settings links to module pages').toEqual([])

    await page.goto(studio('/settings/email'))
    await expect(page.getByTestId('email-status')).toBeVisible() // delivery
    await page.goto(studio('/email'))
    await expect(page.getByTestId('email-tab-suppressions')).toBeVisible() // TES-517: email is core

    await page.goto(studio('/translations'))
    await expect(page.getByTestId('translations-tab-status')).toBeVisible()
    for (const t of ['jobs', 'review', 'glossary']) await expect(page.getByTestId(`translations-tab-${t}`)).toHaveCount(0) // TES-641
    await expect(page.getByTestId('translations-tab-dictionary')).toBeVisible()

    // TES-517: Presentation is core: Settings › Websites keeps the draft-preview fields whatever the module list says.
    await page.goto(studio('/settings/websites'))
    await expect(page.getByRole('textbox', { name: 'Preview URL' }).first()).toBeVisible()

    // Opened by their URLs, module pages say the module is off (no error card); an instance admin gets Turn on.
    for (const [path, module] of [['/analytics', 'analytics'], ['/settings/firewall', 'firewall'], ['/translations/jobs', 'translation'], ['/automations', 'automations']] as const) {
      await page.goto(studio(path))
      await expect(page.getByTestId('module-off'), path).toHaveAttribute('data-module', module)
      await expect(page.getByRole('link', { name: 'Turn on' })).toHaveAttribute('href', '/admin/instance/modules')
      await expect(page.getByText('module_disabled')).toHaveCount(0)
    }

    // ⌘K lists only what the person may open.
    await page.keyboard.press('ControlOrMeta+K')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await palette.getByRole('combobox').fill('Automations')
    await expect(palette.getByRole('option', { name: /^Automations/ })).toHaveCount(0)
    await palette.getByRole('combobox').fill('Query')
    await expect(palette.getByRole('option', { name: /^Query/ }).first()).toBeVisible()
  })
})

test.describe('admin area', () => {
  test('two levels: the organization on the left, Server admin and Help on the right; the account menu has both', async ({ page }) => {
    await page.goto('/admin/projects')
    await expect(page.getByTestId('org-home-title')).toBeVisible() // TES-416: the current organization's home
    // 2026-11-22: the organization's links are Projects and Settings; Server admin and Help are not among them.
    let org = page.getByRole('navigation', { name: 'Organization' }).first()
    let server = page.locator('header').first()
    if (isPhone(page)) {
      await page.getByRole('button', { name: 'Open navigation' }).click()
      const sheet = page.getByRole('dialog')
      for (const h of ['This organization', 'Server']) await expect(sheet.getByRole('heading', { name: h, level: 2 })).toBeVisible()
      org = sheet.getByRole('navigation', { name: 'Organization' })
      server = sheet.getByRole('navigation', { name: 'Server' })
      expect((await server.getByRole('link').allInnerTexts()).map((s) => s.trim())).toEqual(['Server admin', 'Help'])
    } else {
      await expect(server.getByTestId('server-admin-link')).toHaveText('Server admin')
      await expect(server.getByRole('link', { name: 'Help', exact: true })).toBeVisible()
    }
    // Projects is a menu in the bar (All projects and the organization's projects) and a plain link in the sheet.
    const projects = org.locator('[data-testid$="org-nav-projects"]')
    await expect(projects).toHaveText('Projects')
    await expect(projects).toHaveAttribute('aria-current', 'page')
    await expect(org.getByRole('link', { name: 'Settings', exact: true })).toBeVisible()
    if (!isPhone(page)) {
      await projects.click()
      const list = page.getByTestId('projects-menu')
      await expect(list.getByTestId('projects-menu-all')).toBeVisible()
      await list.getByRole('option', { name: /Demo site/ }).click()
      await expect(page).toHaveURL(/\/admin\/p\/[^/]+/)
      await page.goBack()
      await page.getByTestId('org-nav-projects').click()
      await page.getByTestId('projects-menu-all').click()
      await expect(page).toHaveURL(/\/admin\/(projects|organizations\/[^/]+)$/)
    }
    await server.getByRole('link', { name: 'Server admin', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/instance\/users$/)
    // Inside: where you are, and the way back to the organization.
    await expect(page.getByTestId(isPhone(page) ? 'server-admin-crumb' : 'server-admin-heading')).toContainText('Server admin')
    const admin = await adminNav(page)
    for (const t of ['users', 'health', 'modules', 'analytics', 'firewall', 'email']) await expect(admin.getByTestId(`admin-nav-${t}`), t).toBeVisible()
    await admin.getByTestId('admin-nav-health').click()
    await expect(page).toHaveURL(/\/admin\/instance\/health$/)
    await expect(page.getByRole('heading', { name: 'Health', level: 1 })).toBeVisible()

    await page.getByRole('button', { name: /^Account menu for/ }).click()
    const menu = page.getByRole('menu')
    // The role is under the name: a superadmin outside a project is the server's admin.
    await expect(menu.getByTestId('account-roles')).toHaveText('Server admin')
    await expect(menu.getByRole('menuitem', { name: 'My profile' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Account settings' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Server admin' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Help', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /What.s new/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Log out' })).toBeVisible()
    for (const gone of ['All projects', 'Users', 'Instance firewall', 'Instance analytics'])
      await expect(menu.getByRole('menuitem', { name: gone, exact: true }), gone).toHaveCount(0)
    // 2026-12-11: My profile is one click away.
    await menu.getByTestId('account-profile').click()
    await expect(page).toHaveURL(/\/admin\/account\/profile$/)
  })

  test('modules off: no Admin entry or link leads to a module page; opened by URL, it says the module is off', async ({ page }) => {
    await modulesOff(page)
    await page.goto('/admin/instance/users')
    const admin = await adminNav(page)
    await expect(admin.getByTestId('admin-nav-users')).toBeVisible()
    await expect(admin.getByTestId('admin-nav-modules')).toBeVisible()
    for (const t of ['analytics', 'firewall']) await expect(page.getByTestId(`admin-nav-${t}`), t).toHaveCount(0)
    // Security keeps Sign-in methods (with Sessions) and Live traffic, which shows its Sign-ins tab only (TES-825); only the Firewall leaves it.
    await expect(admin.getByTestId('admin-nav-group-security').getByTestId('admin-nav-sign-in')).toBeVisible()
    await expect(admin.getByTestId('admin-nav-group-security').getByTestId('admin-nav-traffic')).toBeVisible()
    expect(await moduleLinks(page.locator('body'))).toEqual([])
    if (isPhone(page)) await page.keyboard.press('Escape')
    await page.goto('/admin/instance/analytics')
    await expect(page.getByTestId('module-off')).toHaveAttribute('data-module', 'analytics')
    await expect(page.getByText('module_disabled')).toHaveCount(0)
    await page.getByRole('link', { name: 'Turn on' }).click()
    await expect(page).toHaveURL(/\/admin\/instance\/modules$/)
    await expect(page.getByTestId('modules-list')).toBeVisible()
  })

  test('the old instance paths are gone', async ({ page }) => {
    await meWithProjects(page)
    await lastProject(page, null)
    // TES-808: an unknown address says so (Page not found) instead of jumping to the start; Go to the Studio opens it.
    await page.goto('/admin/users')
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
    await page.getByRole('link', { name: 'Go to the Studio' }).click()
    await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/dashboard$`))
  })
})
