// 0.37 (TES-376): the Server admin area's sidebar. Sections grouped by topic (People, Monitoring, Platform, Security, Services)
// from one registry, an icon-only collapsed state that is remembered, the same list in the navigation sheet below
// 1024 px, ⌘K entries for every Server admin page and the old /instance/<section> URLs. Runs on desktop and at 375 px.
import { test, expect, studio, adminNav } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const GROUPS = { people: 'People', monitoring: 'Monitoring', platform: 'Platform', security: 'Security', services: 'Services' }
const SECTIONS = ['users', 'activity', 'health', 'database', 'analytics', 'messages', 'updates', 'modules', 'firewall', 'sign-in', 'allowed-addresses', 'email', 'ai', 'backups'] // TES-825: Sessions is part of Sign-in methods
const desktop = (page: Page) => (page.viewportSize()?.width ?? 1440) >= 1024
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('the groups and their sections, in order; a link opens its section and marks it current', async ({ page }) => {
  await page.goto('/admin/instance/health')
  await expect(page.getByRole('heading', { name: 'Health', level: 1 })).toBeVisible()
  const nav = await adminNav(page)
  await expect(nav.getByRole('heading', { level: 2 })).toHaveText(Object.values(GROUPS)) // TES-517: no Plugin settings group
  // People: Users (and Organizations on servers with organizations) · Monitoring · Platform · Security · Services.
  await expect(nav.getByTestId('admin-nav-group-monitoring').getByRole('link')).toHaveText(['Activity', 'Health', 'Database & storage', 'Analytics', 'Message log']) // 2026-11-16: Database; TES-825: & storage
  await expect(nav.getByTestId('admin-nav-group-platform').getByRole('link')).toHaveText(['Site address', /^Updates/, 'Modules & plugins', 'Deleted projects']) // TES-825: Search engines and Address search are parts of Site address // Updates may carry the update dot; TES-396: Site address
  await expect(nav.getByTestId('admin-nav-group-security').getByRole('link')).toHaveText(['Live traffic', 'Firewall', 'Sign-in methods', 'Allowed addresses', 'API', 'Approvals', 'Client details']) // TES-694: Approvals; TES-700: Client details; TES-475: instance tokens (TES-881: "API" at every level); TES-537: Sign-in methods; TES-825: Sign-ins a tab of Live traffic, Sessions part of Sign-in methods
  await expect(nav.getByTestId('admin-nav-group-services').getByRole('link')).toHaveText(['Notifications', 'Email', 'AI', 'Backups']) // TES-430: Backups, TES-842: Notifications (rules, channels, digests) while its module is on (the e2e server has every module)
  await expect(nav.getByTestId('admin-nav-group-plugin-settings')).toHaveCount(0)
  await expect(nav.getByTestId('admin-nav-plugins')).toHaveCount(0) // one entry: Modules & plugins
  for (const s of SECTIONS) await expect(nav.getByTestId(`admin-nav-${s}`), s).toBeVisible()
  await expect(nav.getByTestId('admin-nav-health')).toHaveAttribute('aria-current', 'page')
  await nav.getByTestId('admin-nav-modules').click()
  await expect(page).toHaveURL(/\/admin\/instance\/modules$/)
  await expect(page.getByRole('heading', { name: 'Modules & plugins', level: 1 })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('admin-nav-modules')).toHaveAttribute('aria-current', 'page')
  // A plugin with server-wide settings opens them with Configure on its card, and Modules & plugins stays the open entry.
  // (SEO has project options only since 0.70, C12; SEO insights keeps its service account key server-wide.)
  await page.getByRole('tab', { name: /^Plugins/ }).click() // modules-ui: the plugins are the page's second tab
  await page.getByTestId('plugins-list').locator('[data-plugin="seo-insights"]').getByTestId('plugin-configure').click()
  await expect(page).toHaveURL(/\/admin\/instance\/plugin-settings\/seo-insights$/)
  await expect(page.getByTestId('plugin-settings-screen')).toBeVisible()
  await expect((await adminNav(page)).getByTestId('admin-nav-modules')).toHaveAttribute('aria-current', 'true')
  if (!desktop(page)) await page.keyboard.press('Escape')
  await page.getByTestId('settings-back').click()
  await expect(page).toHaveURL(/\/admin\/instance\/modules\?tab=plugins$/) // modules-ui: the Plugins tab
  await expect(page.getByTestId('admin-nav-health')).not.toHaveAttribute('aria-current', /.+/)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('old URLs keep working: /instance opens the first section, an unknown one is Page not found, deep links stay', async ({ page }) => {
  await page.goto('/admin/instance')
  await expect(page).toHaveURL(/\/admin\/instance\/users$/)
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible()
  // TES-809: an unknown section shows the shared Page not found inside Server admin, at the address asked for.
  await page.goto('/admin/instance/nothing-here')
  await expect(page).toHaveURL(/\/admin\/instance\/nothing-here$/)
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  for (const [path, title] of [['/admin/instance/email', 'Email'], ['/admin/instance/ai', 'AI'], ['/admin/instance/updates', 'Updates'], ['/admin/instance/plugins/seo', null]] as const) {
    await page.goto(path)
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    if (title) await expect(page.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible()
    // TES-517: a plugin's page belongs to Modules & plugins.
    const section = path.split('/')[3]
    await expect(page.getByTestId(`admin-nav-${section === 'plugins' ? 'modules' : section}`)).toHaveAttribute('aria-current', /page|true/)
  }
})

test('collapse: icons only with tooltips, remembered after a reload, keyboard reachable', async ({ page }) => {
  test.skip(!desktop(page), 'the sidebar shows from 1024 px; phones use the sheet')
  await page.goto('/admin/instance/users')
  const sidebar = page.getByTestId('admin-sidebar')
  await expect(sidebar).toBeVisible()
  const wide = (await sidebar.boundingBox())!.width
  await sidebar.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(sidebar).toHaveAttribute('data-collapsed', 'true')
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeLessThan(wide / 2)
  // The groups stay as labelled groups; the labels stay for screen readers and come back as tooltips.
  await expect(sidebar.getByRole('group', { name: 'Security' })).toBeVisible()
  await sidebar.getByTestId('admin-nav-health').hover()
  await expect(page.getByRole('tooltip', { name: 'Health' })).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('admin-sidebar')).toHaveAttribute('data-collapsed', 'true')
  // Keyboard: focus a link and open it with Enter.
  await page.getByTestId('admin-nav-health').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/admin\/instance\/health$/)
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(page.getByTestId('admin-sidebar')).not.toHaveAttribute('data-collapsed', /.*/)
  await expect(page.getByTestId('admin-sidebar').getByRole('heading', { name: 'Monitoring' })).toBeVisible()
})

test('phones: the sheet holds the instance links and every Admin section, without horizontal scroll', async ({ page }) => {
  test.skip(desktop(page), 'phones and tablets only')
  await page.goto('/admin/instance/users')
  await expect(page.getByTestId('admin-sidebar')).toBeHidden()
  await page.getByRole('button', { name: 'Open navigation' }).click()
  const sheet = page.getByRole('dialog')
  // TES-881: Server admin is a level of its own: its links, then Server; no organization's links.
  await expect(sheet.getByRole('heading', { name: 'This organization', level: 2 })).toHaveCount(0)
  await expect(sheet.getByRole('navigation', { name: 'Server' }).getByRole('link', { name: 'Server admin', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('crumb-server-admin')).toContainText('Server admin')
  const nav = sheet.getByRole('navigation', { name: 'Server admin' })
  await expect(nav.getByRole('heading', { level: 2 })).toHaveText(Object.values(GROUPS))
  await nav.getByTestId('admin-nav-ai').scrollIntoViewIfNeeded()
  await nav.getByTestId('admin-nav-ai').click()
  await expect(page).toHaveURL(/\/admin\/instance\/ai$/)
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('heading', { name: 'AI', exact: true, level: 1 })).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('⌘K on a Server admin page lists every Server admin section and opens one', async ({ page }) => {
  await page.goto('/admin/instance/users')
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  // 0.37 (TES-374): "(?! ›)" skips the sub-pages (Server admin › AI › Usage).
  for (const s of ['Users', 'Health', 'Updates', 'Firewall', 'Sign-in methods', 'Email', 'AI']) await expect(palette.getByRole('option', { name: new RegExp(`^Server admin › ${s}\\b(?! ›)`) }), s).toBeAttached()
  await palette.getByRole('combobox').fill('firewall')
  await palette.getByRole('option', { name: /^Server admin › Firewall/ }).click()
  await expect(page).toHaveURL(/\/admin\/instance\/firewall$/)
  await expect(palette).toBeHidden()
  // The search button in the top bar opens it too (phones have no ⌘K).
  await page.getByRole('button', { name: 'Search or jump to…' }).click()
  await palette.getByRole('combobox').fill('projects')
  await palette.getByRole('option', { name: /^Projects/ }).first().click()
  await expect(page).toHaveURL(/\/admin\/organizations\/[^/]+$/) // TES-416: /projects opens the current organization's home
})

test('⌘K in a project reaches Server admin pages too', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await page.getByRole('button', { name: /^Search or jump to/ }).first().click()
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox').fill('updates')
  await palette.getByRole('option', { name: /^Server admin › Updates/ }).click()
  await expect(page).toHaveURL(/\/admin\/instance\/updates$/)
  await expect(page.getByRole('heading', { name: 'Updates', exact: true, level: 1 })).toBeVisible()
})
