// Settings → Plugins (server started with SEPARE_CONFIG=e2e/support/separe.config.mjs: the demo plugins and the example plugins):
// cards with the per-project switch, and 0.21 (WS-W) the plugin's own page with its overview and permissions.
// 2026-11-17: the options moved to the settings screens (plugin-settings.spec.ts); the cards and pages link there.
import { test, expect, studio, PID } from '../support/fixtures.ts'

test('plugin cards: per-project switch, a Settings link; a plugin page with its overview, permissions and settings pages', async ({ page, api }) => {
  await page.goto(studio('/settings/plugins?tab=plugins'))
  await expect(page.getByRole('heading', { name: 'Modules & plugins', level: 1 })).toBeVisible()
  const list = page.getByTestId('project-plugins-list')
  for (const name of ['seo', 'seo-insights', 'color-palette', 'automation-step-example', 'menus']) await expect(list.locator(`[data-plugin="${name}"]`)).toBeVisible()

  // Turn SEO insights off for this project, then on again.
  const enabled = async () => (await (await api.get(`/v1/projects/${PID}/plugins/seo-insights`)).json()).plugin?.enabled
  await list.locator('[data-plugin="seo-insights"]').getByRole('switch', { name: 'Turn off SEO insights' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click() // modules-ui: turning off asks first
  await expect(list.locator('[data-plugin="seo-insights"]').getByRole('switch', { name: 'Turn on SEO insights' })).not.toBeChecked()
  await expect.poll(enabled).toBe(false)
  await list.locator('[data-plugin="seo-insights"]').getByRole('switch', { name: 'Turn on SEO insights' }).click()
  await expect(list.locator('[data-plugin="seo-insights"]').getByRole('switch', { name: 'Turn off SEO insights' })).toBeChecked()
  await expect.poll(enabled).toBe(true)

  // SEO insights' card opens its settings screen: the form comes from its options schema.
  await list.locator('[data-plugin="seo-insights"]').getByTestId('plugin-configure').click()
  await expect(page).toHaveURL(/\/settings\/plugin-settings\/seo-insights$/)
  await expect(page.getByTestId('plugin-settings-screen')).toHaveAttribute('data-page', 'connection')
  // The project names its Search Console property; the service account key is the server's (0.70, C12).
  await expect(page.locator('[data-setting="property"]')).toBeVisible()
  await expect(page.locator('[data-secret="serviceAccountKey"]')).toHaveCount(0)
  // Its detail page says what it is and links to the settings; no form there.
  await page.getByTestId('settings-about').click()
  await expect(page).toHaveURL(/\/settings\/plugins\/seo-insights$/)
  const pluginPage = page.getByTestId('project-plugin-page')
  await expect(pluginPage.getByRole('heading', { name: /SEO insights/, level: 1 })).toBeVisible()
  await expect(pluginPage.getByTestId('plugin-settings-pages')).toContainText('Search Console')
  await expect(pluginPage.getByTestId('plugin-settings-form')).toHaveCount(0)
  await pluginPage.getByRole('link', { name: 'Plugins' }).first().click()
  await expect(page).toHaveURL(/\/settings\/plugins\?tab=plugins$/)

  // A first-party plugin's page: its README, what it adds and its permissions, from the catalog.
  await page.goto(studio('/settings/plugins/seo-insights'))
  await expect(page.getByTestId('project-plugin-page').getByTestId('plugin-readme')).toContainText('Search Console')
  await expect(page.getByTestId('plugin-permissions')).toContainText('Create and change drafts') // TES-825: in words, no raw ids
  await expect(page.getByTestId('plugin-adds')).toContainText('Search performance of the site') // 0.121: seo_insights_site starts with the status (seo_insights_status is gone)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
