// 2026-11-17: plugin settings screens. A plugin's settings live on their own screens while it is on: the project's
// Settings › Plugin settings (the project's values) and, TES-517 (C12), Server admin › Plugin settings only for the options a
// plugin keeps for the server (keys, providers: SEO insights' service account key). Reading time ships in the seeded
// config, on for the server and off in projects; the tests restore what they change.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, studio, adminNav, uid } from '../support/fixtures.ts'

const NAME = 'reading-time'
const noHorizontalScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const instanceOn = async (api: APIRequestContext) => ((await (await api.get('/v1/instance/plugins')).json()).plugins as { name: string; enabled: boolean }[]).find((p) => p.name === NAME)!.enabled

test('Admin: only server-wide keys have a screen there; options set per project have none', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'switches a plugin for the whole server: one project only')
  const wasOn = await instanceOn(api)
  try {
    // Reading time has only project options: its Server admin page says so, and its card has no Configure, on or off.
    await api.patch('/v1/instance/plugins', { data: { plugins: { [NAME]: true } } })
    await page.goto(`/admin/instance/plugins/${NAME}`)
    const details = page.getByTestId('plugin-details-page')
    await expect(details.getByTestId('plugin-settings-card')).toContainText('None: every option is set in each project')
    await expect(details.getByTestId('plugin-settings-card')).toContainText('Counting')
    await page.goto('/admin/instance/modules?tab=plugins')
    const card = page.getByTestId('plugins-list').locator(`[data-plugin="${NAME}"]`)
    await expect(card).toBeVisible()
    await expect(card.getByTestId('plugin-configure')).toHaveCount(0)
    await expect(page.getByTestId('plugins-list').locator('[data-plugin="seo"]').getByTestId('plugin-configure')).toHaveCount(0)
    // SEO insights keeps its service account key for the server: Configure opens that screen.
    await page.getByTestId('plugins-list').locator('[data-plugin="seo-insights"]').getByTestId('plugin-configure').click()
    await expect(page).toHaveURL(/\/admin\/instance\/plugin-settings\/seo-insights$/)
    const screen = page.getByTestId('plugin-settings-screen')
    await expect(screen).toHaveAttribute('data-scope', 'instance')
    await expect(screen.getByRole('heading', { level: 1 })).toContainText('SEO insights')
    await expect(screen.getByTestId('settings-scope')).toContainText('Server-wide keys')
    await expect(page.locator('[data-secret="serviceAccountKey"]')).toBeVisible()
    await expect(page.locator('[data-setting="opportunities"]')).toHaveCount(0) // set in each project
    await expect((await adminNav(page)).getByTestId('admin-nav-modules')).toHaveAttribute('aria-current', 'true')
    // The detail page (About this plugin) has no form, only the way here.
    await screen.getByTestId('settings-about').click()
    await expect(page).toHaveURL(/\/admin\/instance\/plugins\/seo-insights$/)
    await expect(page.getByTestId('plugin-settings-form')).toHaveCount(0)
    await noHorizontalScroll(page)
  } finally {
    await api.patch('/v1/instance/plugins', { data: { plugins: { [NAME]: wasOn } } })
  }
})

test('Project: several pages are tabs; the server\'s separe.config gives defaults, a project may change them', async ({ page }) => {
  await page.goto(studio('/settings/plugin-settings/seo/analysis'))
  const screen = page.getByTestId('plugin-settings-screen')
  await expect(screen.getByTestId('settings-tab-analysis')).toHaveAttribute('aria-current', 'page')
  const score = page.locator('[data-setting="scoreThreshold"]')
  await expect(score).not.toHaveAttribute('data-locked', 'true')
  await expect(score.getByTestId('setting-inherited')).toContainText('Server default, set in code')
  await expect(score.getByRole('spinbutton')).toHaveValue('40')
  await expect(score.getByRole('spinbutton')).not.toHaveAttribute('readonly', '')
  // TES-958: six pages; the ones edited in the SEO tool are links straight to it.
  await expect(screen.getByTestId('settings-tabs').getByRole('link')).toHaveText(['Content types', 'Analysis', 'Sitemap and robots.txt', 'Structured data', 'Site verification', 'AI crawlers'])
  const tools = screen.getByTestId('settings-tool-links')
  await expect(tools.getByRole('link', { name: 'llms.txt', exact: true })).toHaveAttribute('href', /\/plugins\/seo\/ai#llms$/)
  await expect(tools.getByRole('link', { name: 'Templates and Brand' })).toHaveAttribute('href', /\/plugins\/seo\/share-images$/)
  await screen.getByTestId('settings-tab-crawling').click()
  await expect(page).toHaveURL(/\/settings\/plugin-settings\/seo\/crawling$/)
  await expect(page.getByTestId('seo-sitemap-field').first()).toBeVisible() // the project's field, then one per website
  await noHorizontalScroll(page)
})

test('Project: turning a plugin on adds its settings to Settings; the server value, an override, reset and the unsaved-changes guard', async ({ page, api }, info) => {
  // A project of its own, so the desktop and 375 px runs do not switch the same plugin at once; the automation steps
  // example, because the Admin test switches Reading time for the whole server meanwhile.
  const NAME = 'automation-step-example'
  const created = await api.post('/v1/projects', { data: { name: uid('Plugin settings ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const studio = (path: string) => `/admin/p/${PID}/production${path}`
  const enabled = async () => (await (await api.get(`/v1/projects/${PID}/plugins/${NAME}`)).json()).plugin.enabled as boolean
  const desktop = info.project.name === 'desktop'
  try {
    await api.patch(`/v1/projects/${PID}/plugins`, { data: { plugins: { [NAME]: false } } })
    await page.goto(studio('/settings/plugins?tab=plugins'))
    const card = page.getByTestId('project-plugins-list').locator(`[data-plugin="${NAME}"]`)
    await expect(card.getByTestId('plugin-configure')).toHaveCount(0)
    await card.getByRole('switch', { name: 'Turn on Automation steps (example)' }).click()
    await expect.poll(enabled).toBe(true)
    // TES-517: Configure on the card; the settings navigation has no entry per plugin and keeps Modules & plugins open.
    await card.getByTestId('plugin-configure').click()
    if (desktop) {
      await expect(page.getByTestId('settings-nav-plugin-settings')).toHaveCount(0)
      await expect(page.getByTestId('settings-nav-plugins')).toHaveAttribute('aria-current', 'true')
    }
    await expect(page).toHaveURL(new RegExp(`/settings/plugin-settings/${NAME}$`))
    const screen = page.getByTestId('plugin-settings-screen')
    await expect(screen).toHaveAttribute('data-scope', 'project')
    await expect(screen.getByTestId('settings-scope')).toContainText('This project only')
    const wpm = page.getByRole('spinbutton', { name: 'Longest slug' })
    const row = page.locator('[data-setting="maxLength"]')
    await expect(wpm).toHaveValue('96')
    // Override for this project.
    await wpm.fill('120')
    await page.getByTestId('settings-save').click()
    await expect(page.getByText('Automation steps (example): Steps saved')).toBeVisible()
    await expect(row.getByTestId('setting-overridden')).toContainText('Set for this project')
    const own = async () => (await (await api.get(`/v1/projects/${PID}/plugins/${NAME}/settings/steps`)).json()) as { values: { maxLength: number }; overridden: string[] }
    await expect.poll(async () => (await own()).values.maxLength).toBe(120)
    // Leaving with unsaved changes asks first; Cancel stays, Discard clears.
    await wpm.fill('130')
    await expect(page.getByTestId('settings-save-bar')).toHaveAttribute('data-dirty', 'true')
    await screen.getByTestId('settings-about').click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('Leave without saving?')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(new RegExp(`/settings/plugin-settings/${NAME}$`))
    await page.getByTestId('settings-discard').click()
    await expect(wpm).toHaveValue('120')
    // Reset: the default again.
    await row.getByTestId('setting-reset').click()
    await page.getByTestId('settings-save').click()
    await expect.poll(async () => (await own()).overridden).toEqual([])
    await expect(wpm).toHaveValue('96')
    await noHorizontalScroll(page)
    // Off in the project: its settings go.
    await screen.getByTestId('settings-about').click()
    await expect(page.getByTestId('project-plugin-page')).toBeVisible()
    await page.getByTestId('project-plugin-page').getByRole('switch').first().click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click() // modules-ui: turning off asks first
    await expect.poll(enabled).toBe(false)
    await page.goto(studio(`/settings/plugin-settings/${NAME}`))
    await expect(page.getByText(`No settings for “${NAME}” here`)).toBeVisible()
  } finally {
    await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  }
})

test('Project: a plugin\'s key stays in Server admin, pages edited in a tool link there, and a plugin\'s own settings component', async ({ page }) => {
  // SEO insights: the project names its property; the service account key is the server's (Server admin › Plugin settings).
  await page.goto(studio('/settings/plugin-settings/seo-insights'))
  await expect(page.getByTestId('plugin-settings-screen')).toHaveAttribute('data-page', 'connection')
  await expect(page.locator('[data-setting="property"]')).toBeVisible()
  await expect(page.locator('[data-secret="serviceAccountKey"]')).toHaveCount(0)
  // Share images › Brand: edited in the Share images tab of SEO (TES-517), so the settings screen links there.
  await page.goto(studio('/settings/plugin-settings/seo/brand'))
  await expect(page.getByTestId('plugin-settings-tool')).toHaveAttribute('data-tool', 'share-images')
  await expect(page.getByTestId('plugin-settings-open-tool')).toHaveAttribute('href', /\/plugins\/seo\/share-images$/)
  await expect(page.getByTestId('plugin-settings-form')).toHaveCount(0)
  await expect(page.getByTestId('settings-open-tool')).toHaveCount(0) // TES-837: the card is the one way there, no second button in the header
  // Reading time on in this project would show perSite fields; SEO's AI crawlers page is a form, its llms.txt page a link.
  await page.goto(studio('/settings/plugin-settings/seo/llms'))
  await expect(page.getByTestId('plugin-settings-open-tool')).toHaveAttribute('href', /\/plugins\/seo\/ai#llms$/)
  // Color palette › Preview: drawn by the plugin's Studio module (a settings component).
  await page.goto(studio('/settings/plugin-settings/color-palette/preview'))
  await expect(page.getByTestId('plugin-settings-custom')).toHaveAttribute('data-component', 'palette-preview')
  await expect(page.getByTestId('palette-preview')).toContainText('swatch')
  await noHorizontalScroll(page)
})

// 2026-11-17 (owner: "designed for non-humans"): every screen says what the plugin does and links its guide; settings
// have real inputs (template gallery, colour pickers with the colour in use, font specimens), explanations and a live
// preview. Nothing is saved here.
test('Project: SEO explains itself, and its limits explain why they matter and what the analysis says with the value', async ({ page }) => {
  await page.goto(studio('/settings/plugin-settings/seo/analysis'))
  const intro = page.getByTestId('plugin-settings-screen').getByTestId('settings-orientation')
  await expect(intro.getByTestId('settings-orientation-summary')).toContainText('sitemap.xml')
  await expect(intro.getByTestId('settings-guide')).toHaveAttribute('href', /\/help\/guides\/seo$/)
  const row = page.locator('[data-setting="titleWidthPx"]')
  await expect(row).toBeHidden() // TES-958: the measured limits are under Advanced
  await page.getByTestId('settings-advanced').getByRole('button', { name: /^Advanced/ }).click()
  await expect(row).toContainText('Longest search title')
  await expect(row.getByTestId('setting-recommended')).toContainText('580 px')
  await row.getByRole('button', { name: /Why it matters/ }).click()
  await expect(row.getByTestId('setting-why')).toContainText('Google shows')
  await expect(row.getByRole('slider')).toBeVisible()
  const input = row.getByRole('spinbutton', { name: 'Longest search title' })
  await input.fill('600')
  await expect(row.getByTestId('setting-effect')).toContainText('wider than 600 px')
  await expect(row.getByTestId('setting-docs')).toHaveAttribute('href', /\/help\/guides\/seo#content-analysis$/)
  await page.getByTestId('settings-discard').click()
  await noHorizontalScroll(page)
})

test('a list of a settings page names its entries by their title and has no copy and paste', async ({ page }) => {
  await page.goto(studio('/settings/plugin-settings/menus'))
  const list = page.locator('[data-setting="locations"]')
  await expect(list.getByRole('button', { name: 'Actions for Header' })).toBeVisible()
  await expect(list.getByRole('button', { name: 'Actions for Footer' })).toBeVisible()
  await expect(list.getByRole('button', { name: 'Paste' })).toHaveCount(0)
  await list.getByRole('button', { name: 'Actions for Header' }).click()
  await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /Copy|Paste/ })).toHaveCount(0)
})
