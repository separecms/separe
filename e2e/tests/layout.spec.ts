// WS-D 0.12: Studio layout. Every screen fits its viewport (no horizontal page scroll) and has one <h1>; the fixes from
// the 0.12 layout audit stay fixed. Runs on desktop and in the 375 px "mobile" project; one test checks 768 px.
import { test, expect, studio, PID, uid, seeded, adminNav } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
/**
 * The elements that stick out past the viewport, to name the culprit in the failure message: the outermost ones (whose
 * parent still fits) first, since the deepest ones are only their contents (0.22: the project card, not its last line).
 */
const widest = (page: Page) => page.evaluate(() => {
  const cw = document.documentElement.clientWidth
  const out = (e: Element | null) => !!e && e !== document.body && e.getBoundingClientRect().right > cw + 1
  // Content cut by a scroll container that fits (a tab strip, a code block) does not widen the page.
  const clipped = (e: Element) => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible') return !out(a); return false }
  const all = [...document.querySelectorAll('body *')].filter((e) => out(e) && !clipped(e))
  const label = (e: Element) => `${e.tagName.toLowerCase()}[${(e.getAttribute('data-testid') || e.className.toString()).slice(0, 80)}] w=${Math.round(e.getBoundingClientRect().width)} "${(e.textContent || '').trim().slice(0, 40)}"`
  return [...all.filter((e) => !out(e.parentElement)).slice(0, 3), ...all.slice(-2)].map(label).join(' | ')
})

const SCREENS = [
  // 0.17: the project list is /projects and the instance pages are one Server admin area (/instance/<tab>).
  '/admin/projects', '/admin/organizations', '/admin/instance/users', '/admin/account', '/admin/instance/health', '/admin/instance/analytics', '/admin/instance/firewall', '/admin/instance/email', '/admin/instance/modules', '/admin/instance/plugins/seo', '/admin/instance/plugin-settings/seo-insights', '/admin/instance/ai', '/admin/instance/activity', '/admin/instance/activity/archive', '/admin/instance/activity/settings',
  '/admin/instance/database', '/admin/instance/database/maintenance', // Server admin › Database & storage (TES-460: Maintenance)
  '/admin/instance/tokens', // TES-475: Server admin › API
  '/admin/instance/sign-in', // TES-537: Server admin › Sign-in methods
  '/admin/instance/site', '/admin/instance/traffic/sign-ins', '/admin/instance/database/files', // TES-825: Site address (with Search engines and Address search), Live traffic › Sign-ins, Stored files
  studio('/dashboard'), studio('/content'), studio('/content/collections/post/hello-world'), studio('/media'), studio('/releases'),
  studio('/calendar'), studio('/calendar?view=week'), studio('/calendar?view=list'), // TES-501: the publishing calendar
  studio('/translations/status'), studio('/translations/jobs'), studio('/translations/review'), studio('/translations/glossary'), studio('/translations/dictionary'), studio('/schema/post'), studio('/query'),
  studio('/activity'), studio('/activity/archive'), studio('/activity/settings'), // 0.34 (TES-365); TES-517: the settings are a tab
  studio('/email'), studio('/email/suppressions'), // TES-517: Insights › Email log
  studio('/automations'), studio('/inbox?tab=tasks'), studio('/submissions'), studio('/trash'), // 0.40 (TES-387)
  // 0.32: the project's Analytics page (was Settings › Traffic).
  ...['', '/requests', '/requests?groupBy=route', '/requests?live=1', '/queries', '/usage', '/settings', '/settings/alerts'].map((t) => studio(`/analytics${t}`)),
  studio('/content/collections/topic'), // 0.16 WS-J: the taxonomy tree
  // 0.17: ten settings sections; related pages are tabs (settings/<section>/<tab>). Email and analytics moved in here.
  ...['general', 'websites', 'languages', 'languages/redirects', 'structure', 'media', 'members', 'members/roles', 'api', 'api/connections', 'api/cors', 'api/webhooks',
    'email', 'plugins', 'plugins/seo-insights', 'plugin-settings/seo-insights', 'plugin-settings/seo/analysis', 'plugin-settings/og/brand', 'data', 'data/backups', 'data/transfer', 'data/promote', 'firewall'].map((t) => studio(`/settings/${t}`)),
]

test('every screen fits the viewport and has one page heading', async ({ page }) => {
  test.setTimeout(150_000)
  for (const url of SCREENS) {
    await page.goto(url)
    await expect(page.locator('h1').first(), url).toBeAttached()
    await page.waitForLoadState('networkidle')
    // Soft, so one run lists every screen that breaks a rule.
    const over = await overflowX(page)
    expect.soft(over, `horizontal overflow on ${url}: ${over > 1 ? await widest(page) : ''}`).toBeLessThanOrEqual(1)
    expect.soft(await page.locator('h1').count(), `one h1 on ${url}`).toBe(1)
  }
})

test('projects: long one-word organization and project names and a long health detail fit the screen', async ({ page, api, playwright }) => {
  // 0.22: the project grid's implicit `auto` column grew to a card's one-line (truncated) name next to its health badge,
  // so a long project name (e.g. "E2E Org <uid> site 1" from the organizations spec) made /projects 5–7 px wider than a
  // phone. Seed the hard case on purpose: an organization and a project whose names are one long word, shown to the
  // superadmin (the demo admin) next to the organization's role and "Superadmin access" badges.
  const word = (p: string) => `${p}${uid()}${'Wwm'.repeat(30)}`.slice(0, 110)
  const owner = { email: `${uid('layout-')}@example.com`, password: 'layout-e2e-password-1' }
  expect((await api.post('/v1/instance/users', { data: { ...owner, name: 'Layout Owner' } })).status()).toBe(201)
  const orgName = word('Organization')
  const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: orgName, slug: uid('layout-org-'), administratorEmail: owner.email } })
  expect(org.status(), await org.text()).toBe(201)
  const oid = (await org.json()).organization.id as string
  // The organization's administrator creates the project (the demo admin stays in exactly one organization).
  const ctx = await playwright.request.newContext({ baseURL: seeded.url })
  const csrf = (await (await ctx.post('/v1/auth/login', { data: owner })).json()).csrfToken as string
  const projectName = word('Project')
  const created = await ctx.post(`/v1/organizations/${oid}/projects`, { data: { name: projectName }, headers: { 'x-csrf-token': csrf } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  await ctx.dispose()
  // A failing webhook's name (user input) is one long word in the card's health line; the server reports it as is.
  await page.route((u) => u.pathname === '/v1/projects', async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    for (const p of body.projects ?? []) if (p.id === pid && p.status) p.status.health = { status: 'warning', issues: [{ id: 'webhooks', level: 'warning', title: 'Webhooks are failing', detail: `"${word('hook')}" failed 3 time(s) in a row`, href: 'settings/api/webhooks' }] }
    await route.fulfill({ response: res, json: body })
  })
  await page.goto('/admin/organizations') // TES-416: the grouped list moved to All organizations
  const group = page.getByTestId(`org-group-${oid}`)
  await expect(group.getByRole('heading', { name: orgName })).toBeVisible()
  const card = group.getByTestId(`project-${pid}`)
  await expect(card.getByRole('link', { name: projectName })).toBeVisible()
  await expect(card).toContainText('Webhooks are failing')
  await page.waitForLoadState('networkidle')
  const over = await overflowX(page)
  expect(over, `horizontal overflow on /admin/projects: ${over > 1 ? await widest(page) : ''}`).toBeLessThanOrEqual(1)
  // The row stays inside the page column; since 0.49 (one project per row) a long name wraps, so it is shown in full.
  const [cardBox, listBox] = await Promise.all([card.boundingBox(), group.boundingBox()])
  expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(listBox!.x + listBox!.width + 1)
  if (isPhone(page)) expect(await card.getByRole('link', { name: projectName }).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

test('submissions: one page heading with the forms, a form and a submission open', async ({ page }) => {
  // 0.12.1: the panes stack at 375 px (one at a time), so each state is checked on its own.
  const one = async (state: string) => {
    await expect(page.locator('h1'), state).toHaveCount(1)
    await expect(page.locator('h1'), state).toHaveText('Submissions')
    expect(await overflowX(page), `horizontal overflow: ${state}`).toBeLessThanOrEqual(1)
  }
  await page.goto(studio('/submissions'))
  const forms = page.getByRole('navigation', { name: 'Forms' })
  if (isPhone(page)) { await expect(forms).toBeVisible(); await one('forms') }
  // The first link is All forms (TES-797); open the contact form itself.
  await forms.locator('a[href$="/submissions/contact"]').click()
  await expect(page.getByLabel('Search submissions')).toBeVisible()
  await one('a form')
  await page.locator('a[href*="/submissions/contact/"]:not([href*="/submissions/contact/settings"])').first().click()
  await expect(page.getByRole('button', { name: 'More actions' })).toBeVisible()
  await one('a submission')
})

test('dictionary: the list scrolls to its last key', async ({ page }) => {
  await page.goto(studio('/translations/dictionary'))
  await expect(page.getByRole('heading', { name: 'Dictionary', level: 2 })).toBeVisible()
  const scroller = page.getByTestId('dictionary-page')
  await expect(scroller).toHaveCSS('overflow-y', 'auto')
  // TES-724: the keys are loaded (the table replaced the skeleton) before the page is measured, and the scroll and the
  // measurement are one step: content that grows after a scroll (rows, fonts) is scrolled to again on the next try.
  await expect(page.getByRole('table', { name: 'Dictionary' }).getByRole('row').nth(1)).toBeVisible()
  // Whatever the viewport, the bottom of the page content is reachable (it was cut off at 375 px before 0.12).
  await expect.poll(() => scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    const last = el.firstElementChild!.lastElementChild!.getBoundingClientRect()
    return el.getBoundingClientRect().bottom - last.bottom
  })).toBeGreaterThanOrEqual(-1)
})

test('editor: History is an item of the Document panels menu (TES-792, TES-822)', async ({ page }) => {
  await page.goto(studio('/content/collections/post/hello-world'))
  await expect(page.getByTestId('editor-toolbar').getByRole('button', { name: 'History' })).toHaveCount(0)
  const header = page.locator('header').filter({ has: page.getByTestId('editor-toolbar') })
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(56)
  const menu = page.getByTestId('editor-panels-menu')
  const box = await menu.boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  // The publish menu keeps the publishing actions: no History, no Inspect.
  await page.getByTestId('publish-menu').click()
  await expect(page.getByRole('menuitem', { name: 'History' })).toHaveCount(0)
  await expect(page.getByTestId('inspect-item')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await menu.click()
  for (const item of ['menu-validation', 'menu-history', 'menu-links', 'inspect-item']) await expect(page.getByTestId(item)).toBeVisible()
  await page.getByTestId('menu-history').click()
  await expect(page.getByTestId('history-view')).toBeVisible()
})

test('settings: grouped sections on desktop, a section picker on phones', async ({ page }) => {
  await page.goto(studio('/settings/general'))
  if (isPhone(page)) {
    await page.getByTestId('settings-section-picker').click()
    await expect(page.getByRole('option', { name: 'Members' })).toBeVisible()
    await page.getByRole('option', { name: 'API' }).click()
  } else {
    const nav = page.getByRole('navigation', { name: 'Settings sections' })
    for (const g of ['Project', 'Content and AI', 'People and access', 'Data and safety', 'Delivery and extensions']) await expect(nav.getByRole('heading', { name: g, exact: true })).toBeVisible()
    await nav.getByRole('link', { name: 'API', exact: true }).click()
  }
  await expect(page).toHaveURL(/\/settings\/api$/)
  await expect(page.getByRole('heading', { name: 'API tokens', level: 1 })).toBeVisible()
  // The section's pages are tabs; the first is the section's own URL.
  await expect(page.getByTestId('settings-tab-tokens')).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('settings-tab-webhooks').click()
  await expect(page).toHaveURL(/\/settings\/api\/webhooks$/)
  await expect(page.getByRole('heading', { name: 'Webhooks', level: 1 })).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('languages & URLs settings fit the viewport', async ({ page }) => {
  await page.goto(studio('/settings/languages'))
  await expect(page.getByRole('heading', { name: 'Languages & URLs', level: 1 })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('instance navigation: every destination is reachable at any width', async ({ page }) => {
  // 0.17: Projects · Admin · Help in the bar. 0.37 (TES-376): Server admin's sections are a grouped sidebar (a sheet on phones).
  await page.goto('/admin/instance/health')
  await expect(page.getByRole('heading', { name: 'Health', level: 1 })).toBeVisible()
  const admin = await adminNav(page)
  for (const t of ['users', 'health', 'analytics', 'firewall', 'email', 'ai']) await expect(admin.getByTestId(`admin-nav-${t}`)).toBeVisible()
  await expect(admin.getByTestId('admin-nav-health')).toHaveAttribute('aria-current', 'page')
  await admin.getByTestId('admin-nav-firewall').click()
  await expect(page).toHaveURL(/\/admin\/instance\/firewall$/)
  await expect(page.getByRole('dialog')).toHaveCount(0) // the sheet closes on navigation
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  if (isPhone(page)) await page.getByRole('button', { name: 'Open navigation' }).click()
  // TES-881: Server admin is a level of its own (no organization's navigation there). TES-822: Server admin and Help are
  // in the account menu on desktop (in the phone's sheet: "Server").
  await expect(page.getByTestId('org-sidebar')).toHaveCount(0)
  if (!isPhone(page)) await expect(page.getByTestId('scope-server-admin')).toBeVisible()
  if (isPhone(page)) {
    const server = page.getByRole('dialog').getByRole('navigation', { name: 'Server' })
    await expect(server.getByRole('link', { name: 'Server admin', exact: true })).toHaveAttribute('aria-current', 'page')
    await server.getByRole('link', { name: 'Help', exact: true }).click()
  } else {
    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await expect(page.getByTestId('account-server-admin')).toBeVisible()
    await page.getByRole('menuitem', { name: 'Help', exact: true }).click()
  }
  await expect(page).toHaveURL(/\/admin\/help/)
})

test('project navigation: Submissions is in the sidebar and in ⌘K', async ({ page }) => {
  await page.goto(studio(''))
  if (isPhone(page)) await page.getByRole('button', { name: 'Open navigation' }).click()
  const nav = page.getByRole('navigation', { name: 'Project' }).filter({ visible: true })
  // TES-822: the role's tools, then More with every other tool in its section, without sideways scroll.
  expect(await nav.getByTestId('nav-tools').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await nav.getByTestId('nav-more').click()
  const more = page.getByTestId('nav-more-popover')
  for (const label of ['Content', 'Work', 'Insights', 'Developer']) await expect(more.getByRole('group', { name: label })).toBeVisible()
  await more.getByRole('link', { name: /^Submissions/ }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${PID}/production/submissions`))
  // The palette reaches every screen, not only Dashboard, Media and Schema.
  await page.getByRole('button', { name: /^Search or jump to/ }).first().click()
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox').fill('automations')
  await palette.getByRole('option', { name: /^Automations/ }).first().click()
  await expect(page).toHaveURL(/\/production\/automations$/)
})

test('768 px: the top bar controls do not overlap', async ({ page }) => {
  test.skip(isPhone(page), 'tablet width only')
  await page.setViewportSize({ width: 768, height: 1024 })
  await page.goto(studio('/content'))
  const header = page.locator('header').first()
  const boxes = await header.evaluate((h) => [...h.querySelectorAll('button, a')].filter((e) => (e as HTMLElement).offsetParent).map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, label: e.getAttribute('aria-label') ?? (e as HTMLElement).innerText } }))
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].l, `${boxes[i].label} overlaps ${boxes[i - 1].label}`).toBeGreaterThanOrEqual(boxes[i - 1].r - 1)
  expect(boxes.at(-1)!.r).toBeLessThanOrEqual(768)
})

// 0.16 WS-J: the open findings of the 0.12 layout audit.

test('projects home: the same instance navigation as every instance page', async ({ page }) => {
  await page.goto('/admin/projects')
  await expect(page).toHaveURL(/\/admin\/organizations\/[^/]+$/) // TES-416: the current organization's home
  await expect(page.getByTestId('org-home-title')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeAttached()
  if (isPhone(page)) await page.getByRole('button', { name: 'Open navigation' }).click()
  // TES-881: the organization's sidebar (the sheet on phones): its Dashboard is current; Settings is at the bottom.
  const nav = (isPhone(page) ? page.getByRole('dialog') : page.getByTestId('org-sidebar')).getByRole('navigation', { name: 'Organization' })
  await expect(nav.getByTestId('org-nav-projects')).toHaveText('Projects')
  await expect(page.getByTestId('org-nav-settings').filter({ visible: true })).toBeVisible()
  await expect(nav.getByTestId('org-nav-dashboard')).toHaveAttribute('aria-current', 'page')
  if (isPhone(page)) {
    const server = page.getByRole('dialog').getByRole('navigation', { name: 'Server' })
    await expect(server.getByRole('link', { name: 'Help', exact: true })).toBeVisible()
    await server.getByRole('link', { name: 'Server admin', exact: true }).click()
  } else {
    // TES-822: Server admin and Help are in the account menu.
    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await expect(page.getByRole('menuitem', { name: 'Help', exact: true })).toBeVisible()
    await page.getByTestId('account-server-admin').click()
  }
  await expect(page).toHaveURL(/\/admin\/instance\/users$/)
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible()
})

test('schema: a one-line description; the explorer offers no editing while the schema is managed in code', async ({ page }) => {
  await page.goto(studio('/schema/post'))
  await expect(page.getByRole('heading', { name: 'Schema', level: 1 })).toBeVisible()
  await expect(page.getByText('The types, fields and forms your content is made of.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Remove type|New type|Review & save/ })).toHaveCount(0)
})

test('submissions: the form counts are labelled', async ({ page }) => {
  await page.goto(studio('/submissions'))
  const forms = page.getByRole('navigation', { name: 'Forms' })
  await expect(forms).toBeVisible()
  await expect(forms.getByTestId('submissions-unread').first()).toHaveText(/^\d+ \S+/)
  await expect(forms.getByRole('link').first()).toContainText('in total')
})

/** Horizontal overflow of an element, and whether it carries the scroll cue. */
const cue = (el: Element) => ({ over: el.scrollWidth - el.clientWidth, end: el.hasAttribute('data-scroll-end'), mask: getComputedStyle(el).maskImage })

test('375 px: cut tab strips and settings tables show a scroll cue', async ({ page }) => {
  test.skip(!isPhone(page), 'phone width only')
  for (const url of [studio('/analytics'), studio('/translations/jobs')]) {
    await page.goto(url)
    const list = page.locator('[data-slot="tabs-list"][data-variant="line"]').first()
    await expect(list).toBeVisible()
    // Tab icons are hidden on phones, so more labels fit.
    expect(await list.locator('[data-slot="tabs-trigger"] > svg').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none').length), url).toBe(0)
    const c = await list.evaluate(cue)
    if (c.over > 1) { expect(c.end, url).toBe(true); expect(c.mask, url).toContain('gradient') } else expect(c.mask, url).toBe('none')
    // The active tab is in view.
    const [box, active] = await Promise.all([list.boundingBox(), list.locator('[data-state="active"]').boundingBox()])
    expect(active!.x + active!.width).toBeLessThanOrEqual(box!.x + box!.width + 1)
  }
  let cut = 0
  // TES-364: tokens and the activity table are paged DataTables, which hide columns at 375 px instead of cutting them
  // (TES-517 B14: CORS origins too). TES-468: the roles matrix and the datasets are DataTables too; a DataTable wider
  // than the phone (the roles matrix) scrolls inside its box with the same cue.
  for (const t of ['members/roles', 'data']) {
    await page.goto(studio(`/settings/${t}`))
    const table = page.locator('[data-slot="table-container"]').first()
    await expect(table).toBeVisible()
    await page.waitForLoadState('networkidle')
    const c = await table.evaluate(cue)
    if (c.over > 1) { cut++; expect(c.end, t).toBe(true); expect(c.mask, t).toContain('gradient') }
    // Scrolled to the end, the cue moves to the start.
    if (c.over > 1) {
      await table.evaluate((el) => { el.scrollLeft = el.scrollWidth })
      await expect.poll(() => table.evaluate((el) => [el.hasAttribute('data-scroll-start'), el.hasAttribute('data-scroll-end')])).toEqual([true, false])
    }
  }
  expect(cut, 'at least one settings table is wider than the phone').toBeGreaterThan(0)
})

test('touch: tree toggles and row menus are at least 24 × 24 px', async ({ page }) => {
  test.skip(!isPhone(page), 'touch (pointer: coarse) only')
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  const small = (root: string) => page.locator(root).locator('button').evaluateAll((els) => els
    .filter((e) => (e as HTMLElement).offsetParent && getComputedStyle(e).visibility !== 'hidden')
    .map((e) => { const r = e.getBoundingClientRect(); return { name: e.getAttribute('aria-label') ?? (e as HTMLElement).innerText, w: Math.round(r.width), h: Math.round(r.height) } })
    .filter((b) => b.w < 24 || b.h < 24))
  await page.goto(studio('/content/collections/topic'))
  await expect(page.getByRole('treeitem').first()).toBeVisible()
  expect(await small('[role="tree"]')).toEqual([])
})
