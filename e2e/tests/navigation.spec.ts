// 0.17 navigation (TES-311): where the Studio opens, the sidebar that shows tools when they are used, module-gated
// entries, the settings sections and the one Server admin area for the instance. TES-779, TES-822: the sidebar is
// Dashboard, the tools of the person's role, the pins, More (every other tool, by section: Content, Work, Insights,
// Developer; plugin tools in the section they name, empty sections gone) and Settings. TES-517 (C1): SEO is one entry
// in Insights; Search insights, AI visibility and Share images are tabs of its page.
// Runs on desktop and in the 375 px "mobile" project (the project navigation sits in a sheet on phones).
import { test, expect, studio, servers, PID, adminNav } from '../support/fixtures.ts'
import type { Locator, Page } from '@playwright/test'

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024
const LAST_PROJECT = 'separe.lastProject'
const MODULES = ['automations', 'firewall', 'translation', 'analytics'] as const
const ON_BY_DEFAULT = ['ai', 'forms', 'workspace'] as const // on until an admin turns them off (Discussions, a part of Workspace, is left out here)
const SECTIONS = ['General', 'Websites', 'Languages & URLs', 'Structure', 'Media', 'Feeds', 'AI', 'Members', 'Preview links', 'API', 'Data', 'Data retention', 'Client details', 'Firewall', 'Email', 'Notifications', 'Modules & plugins'] // TES-819: Digests; TES-822: in the order of the five groups; TES-700: Client details (the e2e server has every module on); TES-517: thirteen (B14: Data retention); no Maps (in Media), no Activity (a tab of Activity), no entry per plugin; // 0.32: Traffic became Analytics (Developer) and Firewall; 0.34: Activity (retention and archive); 0.37: AI (TES-374); 0.40: Maps (TES-385)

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
 * Every module off but the ones on by default: GET /v1/projects/<demo> and GET /v1/instance/modules say so (the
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

const SECTION_ORDER = ['Content', 'Work', 'Insights', 'Developer']

/** TES-779: opens More (the tools the sidebar leaves out, by section) and returns its popover. */
async function openMore(page: Page) {
  const more = page.getByTestId('nav-more-popover')
  if (!(await more.isVisible())) await page.getByTestId('nav-more').first().click()
  await expect(more).toBeVisible()
  return more
}
/**
 * The tool keys (data-nav) of the sidebar's rows, once the rows are there (More is the last). The pinned rows are left
 * out: the demo admin has the Demo site's pins (src/cli/seed/pins.ts), and other specs pin and unpin.
 */
async function rowsOf(nav: Locator) {
  await expect(nav.getByTestId('nav-tools').locator('[data-nav="more"]')).toBeAttached()
  return nav.getByTestId('nav-tools').locator('[data-nav]').evaluateAll((els) => els.map((el) => el.getAttribute('data-nav')).filter((k) => !k?.startsWith('pin:')))
}
/** The `more-<key>` links of one section of More. */
const moreKeys = (more: Locator, section: string) => more.getByRole('group', { name: section, exact: true }).locator('[data-more-link]')
  .evaluateAll((els) => els.map((el) => (el.getAttribute('data-testid') ?? '').replace(/^more-/, '')))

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

  // TES-870: a link without the dataset opens that tool in the default dataset, Notes too (not the Dashboard).
  test('a tool\'s link without a dataset opens the tool in the default dataset', async ({ page }) => {
    for (const tool of ['notes', 'inbox', 'activity', 'settings/general']) {
      await page.goto(`/admin/p/${PID}/${tool}`)
      await expect(page).toHaveURL(new RegExp(`/admin/p/${PID}/production/${tool}$`))
    }
  })
})

test.describe('sidebar', () => {
  test('Dashboard, the role\'s tools, More, then Settings; More lists the other tools by section', async ({ page }) => {
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    // An admin's tools (TES-779): Content, Media, Releases, Inbox, Activity.
    const rows = await rowsOf(nav)
    expect(rows[0]).toBe('dashboard')
    expect(rows).toEqual(['dashboard', 'content', 'media', 'releases', 'craft', 'inbox', 'activity', 'more'])
    // The demo's pins (TES-779): Presentation, Translations and Submissions under Pinned.
    if (!isPhone(page)) await expect(nav.getByTestId('nav-pinned').getByRole('link')).toHaveText([/^Presentation/, /^Translations/, /^Submissions/])
    await expect(nav.locator('[data-nav="settings"]')).toBeVisible()
    await expect(nav.locator('[data-nav-section]')).toHaveCount(0)
    await expect(nav.getByRole('link', { name: 'Agent guide' })).toHaveCount(0)
    expect(rows).not.toContain('help')

    const more = await openMore(page)
    await expect(more.getByRole('group', { name: 'Developer', exact: true }).locator('[data-more-link]').first()).toBeVisible() // plugin tools loaded
    const sections = await more.getByRole('group').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
    expect(sections.filter((x) => SECTION_ORDER.includes(x ?? ''))).toEqual(SECTION_ORDER)
    for (const [section, ids] of [['Content', ['calendar', 'presentation', 'translations', 'trash']], ['Work', ['submissions', 'notes', 'discussions', 'automations']], ['Insights', ['analytics']]] as const) {
      const shown = await moreKeys(more, section)
      expect(shown.filter((x) => (ids as readonly string[]).includes(x)), section).toEqual(ids)
    }
    // A tool in More opens from there; TES-880: on its page it is a temporary row above More, the current entry.
    await more.getByTestId('more-query').click()
    await expect(page).toHaveURL(/\/production\/query$/)
    if (!isPhone(page)) {
      const open = page.getByTestId('nav-open-tool')
      await expect(open.locator('[data-nav="query"]')).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId('nav-more')).not.toHaveAttribute('aria-current', /.+/)
    }
  })

  test('TES-880: a More tool shows as a temporary sidebar row while it is open; More opens beside its button', async ({ page }) => {
    test.skip(isPhone(page), 'the sidebar is desktop only')
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    await expect(nav.getByTestId('nav-open-tool')).toHaveCount(0)
    const more = await openMore(page)
    // The popover sits next to its button (it opened at the top of the window before), not above the window's top.
    const trigger = (await page.getByTestId('nav-more').first().boundingBox())!
    const box = (await more.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(trigger.x + trigger.width)
    // Beside the button: it overlaps the button's row (its open animation moves it a few pixels).
    expect(box.y).toBeGreaterThan(0)
    expect(box.y).toBeLessThanOrEqual(trigger.y + trigger.height)
    expect(box.y + box.height).toBeGreaterThanOrEqual(trigger.y)
    await more.getByTestId('more-trash').click()
    await expect(page).toHaveURL(/\/production\/trash$/)
    const row = nav.getByTestId('nav-open-tool').locator('[data-nav="trash"]')
    await expect(row).toHaveAttribute('aria-current', 'page')
    expect(await rowsOf(nav)).toEqual(['dashboard', 'content', 'media', 'releases', 'craft', 'inbox', 'activity', 'trash', 'more'])
    // Every page header: the breadcrumb, then the <h1>, then the tabs.
    const crumb = page.getByTestId('page-breadcrumb')
    await expect(crumb.getByTestId('crumb-project')).toBeVisible()
    const order = await page.locator('main').evaluate((m) => {
      const pos = (el: Element | null) => (el ? el.getBoundingClientRect().top : NaN)
      return [pos(m.querySelector('[data-testid="page-breadcrumb"]')), pos(m.querySelector('h1')), pos(m.querySelector('[data-testid="trash-kinds"]'))]
    })
    expect(order[0]).toBeLessThan(order[1])
    expect(order[1]).toBeLessThan(order[2])
    // Leaving the tool takes its row away.
    await nav.locator('[data-nav="content"]').click()
    await expect(nav.getByTestId('nav-open-tool')).toHaveCount(0)
  })

  test('TES-880: a settings section with tabs: the breadcrumb, its page\'s <h1>, then the tabs', async ({ page }) => {
    await page.goto(studio('/settings/api'))
    const header = page.locator('[data-page-header]').first()
    await expect(header.getByTestId('page-breadcrumb')).toContainText('Settings')
    await expect(header.getByTestId('crumb-settings-section')).toHaveText('API')
    await expect(header.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(header.getByTestId('settings-tabs')).toBeVisible()
    const [h1, tabs] = await Promise.all([header.getByRole('heading', { level: 1 }).boundingBox(), header.getByTestId('settings-tabs').boundingBox()])
    expect(h1!.y).toBeLessThan(tabs!.y)
    await header.getByTestId('settings-tab-webhooks').click()
    await expect(page).toHaveURL(/\/settings\/api\/webhooks$/)
    await expect(page.locator('[data-page-header]').first().getByTestId('settings-tabs')).toBeVisible()
  })

  test('plugin tools sit in the section they name: SEO in Insights (its tabs have no entry) and Developer', async ({ page }) => {
    await page.goto(studio('/content'))
    await projectNav(page)
    const more = await openMore(page)
    const insights = more.getByRole('group', { name: 'Insights', exact: true })
    await expect(insights.getByRole('link', { name: 'SEO', exact: true })).toHaveAttribute('href', /\/plugins\/seo\/seo$/)
    for (const name of ['AI visibility', 'Search insights', 'Share images']) await expect(more.getByRole('link', { name, exact: true }), name).toHaveCount(0)
    const devItems = await moreKeys(more, 'Developer')
    expect(devItems.slice(0, 2)).toEqual(['schema', 'query']) // built-in tools first, plugin tools (Deploys) after them
    expect(devItems.slice(2).every((x) => /\/plugins\//.test(x))).toBe(true)
  })

  test('TES-517: SEO is one page with tabs from four plugins; every tab has its own URL and keeps SEO active', async ({ page }) => {
    await page.goto(studio('/plugins/seo/ai#llms'))
    const tabs = page.getByTestId('tool-tabs')
    await expect(tabs).toHaveAttribute('data-tool', 'seo/seo')
    const labels = (await tabs.getByRole('link').allTextContents()).filter((x) => x !== 'Search insights') // on when the project turned it on
    expect(labels).toEqual(['Audit', 'AI visibility', 'Share images'])
    await expect(tabs.getByRole('link', { name: 'AI visibility' })).toHaveAttribute('aria-current', 'page')
    // TES-917: under the tab's own heading, like every page's tabs.
    await expect(page.locator('[data-page-tabs]').getByTestId('tool-tabs')).toBeVisible()
    await tabs.getByRole('link', { name: 'Share images' }).click()
    await expect(page).toHaveURL(/\/plugins\/seo\/share-images$/)
    await expect(page.getByTestId('og-tool')).toBeVisible()
    await tabs.getByRole('link', { name: 'Audit' }).click()
    await expect(page).toHaveURL(/\/plugins\/seo\/seo$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(['SEO audit']) // TES-525: the tab bar does not repeat "SEO"
    await expect(page.getByRole('tab', { name: 'Content types' })).toHaveCount(0) // settings live in Plugin settings only
    // SEO is in More for an admin: TES-880: its temporary row is the current entry, and SEO is current in More too.
    await projectNav(page)
    const more = await openMore(page)
    await expect(more.getByRole('link', { name: 'SEO', exact: true })).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('the collapsed sidebar keeps the same tools as icons; the button beside Settings and the edge handle collapse and expand it', async ({ page }) => {
    test.skip(isPhone(page), 'the sidebar collapses on desktop only')
    await page.goto(studio('/content'))
    const nav = page.getByRole('navigation', { name: 'Project' }).first()
    const sidebar = page.locator('[data-app-sidebar]')
    const tools = async () => rowsOf(nav)
    const open = await tools()
    // The visible button beside Settings, with the keyboard.
    await page.getByRole('button', { name: 'Collapse sidebar' }).focus()
    await page.keyboard.press('Enter')
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true')
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
    expect(await tools()).toEqual(open)
    await expect(nav.locator('[data-nav="content"]')).toHaveAttribute('href', /\/content$/)
    await page.reload()
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true')
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
    await expect(sidebar).not.toHaveAttribute('data-collapsed')
    // The edge handle, with the pointer.
    await page.getByTestId('sidebar-edge').click()
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true')
    await page.getByTestId('sidebar-edge').click()
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
  })

  test('an editor\'s sidebar: Content, Media, Inbox and More; Insights in More holds only SEO (no Analytics or Activity)', async ({ page }) => {
    await page.route((u) => u.pathname === `/v1/projects/${PID}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const res = await route.fetch()
      const body = await res.json()
      await route.fulfill({ response: res, json: { ...body, role: 'editor', permissions: ['content:read', 'content:write', 'assets:write'] } })
    })
    await page.goto(studio('/content'))
    const nav = await projectNav(page)
    expect(await rowsOf(nav)).toEqual(['dashboard', 'content', 'media', 'craft', 'inbox', 'more'])
    const more = await openMore(page)
    const insights = more.getByRole('group', { name: 'Insights', exact: true })
    await expect(insights.getByRole('link', { name: 'SEO', exact: true })).toBeVisible() // plugin tools loaded
    expect(await insights.locator('[data-more-link]').count()).toBe(1)
    await expect(more.locator('[data-testid="more-activity"], [data-testid="more-analytics"], [data-testid="more-schema"]')).toHaveCount(0)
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
    // The email log and the suppression list are Insights › Email log (in More).
    await projectNav(page)
    await expect((await openMore(page)).getByTestId('more-email')).toHaveAttribute('href', /\/email$/)
    await page.keyboard.press('Escape')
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
    await projectNav(page)
    const more = await openMore(page)
    await expect(more.getByTestId('more-automations')).toBeVisible()
    await expect(more.getByTestId('more-analytics')).toBeVisible()
    await page.keyboard.press('Escape')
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
    const more = await openMore(page)
    await expect(more.getByTestId('more-query')).toBeVisible()
    await expect(more.getByTestId('more-automations')).toHaveCount(0)
    await expect(more.getByTestId('more-analytics')).toHaveCount(0)
    expect(await moduleLinks(nav), 'sidebar links to module pages').toEqual([])
    expect(await moduleLinks(more), 'More links to module pages').toEqual([])
    await page.keyboard.press('Escape')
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
  test('one shell at every level: the organization\'s sidebar; Server admin a level of its own; Help in the account menu (TES-881, TES-822)', async ({ page }) => {
    await page.goto('/admin/projects')
    await expect(page.getByTestId('org-home-title')).toBeVisible() // TES-416: the current organization's home
    // TES-881: the organization's tools and Settings, in a sidebar as in a project; Server admin and Help are not among them.
    let org = page.getByTestId('org-sidebar').getByRole('navigation', { name: 'Organization' })
    let server = page.locator('header').first()
    if (isPhone(page)) {
      await page.getByRole('button', { name: 'Open navigation' }).click()
      const sheet = page.getByRole('dialog')
      for (const h of ['This organization', 'Server']) await expect(sheet.getByRole('heading', { name: h, level: 2 })).toBeVisible()
      org = sheet.getByRole('navigation', { name: 'Organization' })
      server = sheet.getByRole('navigation', { name: 'Server' })
      expect((await server.getByRole('link').allInnerTexts()).map((s) => s.trim())).toEqual(['Server admin', 'Help'])
    } else {
      // The top bar keeps the level's crumbs, search and the account menu: Server admin and Help are in the account menu.
      await expect(server.getByTestId('server-admin-link')).toHaveCount(0)
      await expect(server.getByRole('link', { name: 'Help', exact: true })).toHaveCount(0)
      expect((await org.getByRole('link').allInnerTexts()).map((s) => s.trim())).toEqual(['Dashboard', 'Projects', 'Usage', 'Activity'])
      // The search box from 1440 px, the icon below it: the same as in a project.
      await expect(server.getByRole('button', { name: 'Search or jump to…' }).filter({ visible: true })).toHaveCount(1)
    }
    await expect(org.getByTestId('org-nav-dashboard')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('org-nav-settings').filter({ visible: true })).toHaveText('Settings')
    if (!isPhone(page)) {
      // The project switcher of the bar (organization / Projects): All projects and the organization's projects.
      await page.getByTestId('projects-switcher').click()
      const list = page.getByTestId('projects-menu')
      await expect(list.getByTestId('projects-menu-all')).toBeVisible()
      await list.getByRole('option', { name: /Demo site/ }).click()
      await expect(page).toHaveURL(/\/admin\/p\/[^/]+/)
      // TES-724: Back once the project's screen is there (it may open with a page load of its own, lib/csp.ts), and the
      // organization's home is back before its menu is used.
      await expect(page.getByTestId('project-switcher')).toBeVisible()
      await page.goBack()
      await expect(page.getByTestId('org-home-title')).toBeVisible()
      await page.getByTestId('projects-switcher').click()
      await page.getByTestId('projects-menu-all').click()
      await expect(page).toHaveURL(/\/admin\/(projects|organizations\/[^/]+)$/)
    }
    if (isPhone(page)) await server.getByRole('link', { name: 'Server admin', exact: true }).click()
    else {
      await page.getByRole('button', { name: /^Account menu for/ }).click()
      await page.getByRole('menuitem', { name: 'Server admin' }).click()
    }
    await expect(page).toHaveURL(/\/admin\/instance\/users$/)
    // TES-881: Server admin is its own level: the bar names it (not the organization), the sidebar has the way back, and
    // the breadcrumb is above the page's <h1>.
    if (!isPhone(page)) {
      await expect(page.getByTestId('scope-server-admin')).toHaveText('Server admin')
      await expect(page.getByTestId('org-switcher')).toHaveCount(0)
      await expect(page.getByTestId('org-sidebar')).toHaveCount(0)
      await expect(page.getByTestId('server-admin-heading')).toContainText('Server admin')
    }
    await expect(page.getByTestId('crumb-server-admin')).toHaveText('Server admin')
    const admin = await adminNav(page)
    for (const t of ['users', 'health', 'modules', 'analytics', 'firewall', 'email']) await expect(admin.getByTestId(`admin-nav-${t}`), t).toBeVisible()
    await admin.getByTestId('admin-nav-health').click()
    await expect(page).toHaveURL(/\/admin\/instance\/health$/)
    await expect(page.getByRole('heading', { name: 'Health', level: 1 })).toBeVisible()

    await page.getByRole('button', { name: /^Account menu for/ }).click()
    const menu = page.getByRole('menu')
    // The role is under the name: a superadmin outside a project is the server's admin.
    await expect(menu.getByTestId('account-roles')).toHaveText('Server admin')
    await expect(menu.getByRole('menuitem', { name: 'Profile', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Account', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Server admin' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Help', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /What.s new/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Log out' })).toBeVisible()
    for (const gone of ['All projects', 'Users', 'Instance firewall', 'Instance analytics'])
      await expect(menu.getByRole('menuitem', { name: gone, exact: true }), gone).toHaveCount(0)
    // 2026-12-11: Profile is one click away.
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
