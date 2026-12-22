// 0.18 (TES-323), 0.21 (WS-W): Server admin › Plugins. The catalog as cards that open each plugin's page: header with status,
// Install / Uninstall and the instance switch, the README, what it adds, permissions, network access, configuration,
// where it is on and health. The seeded server loads the built-in SEO and Menus plugins plus the demo plugins
// (e2e/support/separe.config.mjs); AI Assets ships with Separe and is not installed, so the install test installs it,
// configures it, tests it and uninstalls it again (desktop only, restored in a finally block). The switch test turns Menus
// off and on again and restores the stored state.
import type { APIRequestContext, Page } from '@playwright/test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, studio, PID, withInstanceLlm } from '../support/fixtures.ts'

interface Entry { name: string; title: string; builtin: boolean; status: string; origin: string; instance: { enabled: boolean; source: string } }

async function catalog(api: APIRequestContext): Promise<{ plugins: Entry[] }> {
  const res = await api.get('/v1/plugins/catalog')
  expect(res.ok()).toBeTruthy()
  return res.json()
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
}

test('Server admin › Modules & plugins: cards open a details page with the README, what it adds, permissions, network and configuration', async ({ page, api }, info) => {
  const view = await catalog(api)
  await page.goto('/admin/instance/plugins') // modules-ui: opens the Plugins tab of Modules & plugins
  await expect(page).toHaveURL(/\/admin\/instance\/modules\?tab=plugins$/)
  await expect(page.getByRole('heading', { name: 'Modules & plugins', level: 1 })).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Plugins/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('admin-nav-modules')).toHaveAttribute('aria-current', 'page')
  for (const p of view.plugins.filter((x) => x.status !== 'error')) await expect(page.locator(`[data-plugin="${p.name}"]`)).toHaveCount(1)
  const seoCard = page.locator('[data-plugin="seo"]')
  await expect(seoCard).toHaveAttribute('data-status', view.plugins.find((p) => p.name === 'seo')!.instance.enabled ? 'on' : 'off')
  // Details: where it comes from and who made it.
  await seoCard.getByTestId('row-details-toggle').click()
  await expect(seoCard.getByText('Built in', { exact: true })).toBeVisible()
  await expect(seoCard.getByText('First-party')).toBeVisible()
  // Bundled, not installed: AI Assets has the status Not installed (unless an earlier run left it installed). Only the
  // desktop project can be exact: the mobile project shares the server with the desktop install test below, which may
  // have installed it in the meantime (0.31: that race made this check flaky).
  if (view.plugins.find((p) => p.name === 'ai-assets')?.origin === 'bundled') {
    await expect(page.locator('[data-plugin="ai-assets"]')).toHaveAttribute('data-status', info.project.name === 'desktop' ? 'not-installed' : /^(not-installed|on)$/)
  }
  await noHorizontalScroll(page)

  // TES-517 (C12): SEO keeps nothing for the server (every option is set per project), so its card has no Configure;
  // Details (and the title) open the plugin's page.
  await expect(seoCard.getByTestId('plugin-configure')).toHaveCount(0)
  await seoCard.getByTestId('plugin-card-title').click()
  await expect(page).toHaveURL(/\/admin\/instance\/plugins\/seo$/)
  const details = page.getByTestId('plugin-details-page')
  await expect(details.getByRole('heading', { name: /SEO/, level: 1 })).toBeVisible()
  await expect(details.getByTestId('plugin-readme')).toContainText('Yoast')
  await expect(details.getByTestId('plugin-adds')).toContainText('Audit a page or the site') // MCP tool titles, not raw names
  await expect(details.getByTestId('plugin-adds')).not.toContainText('seo_meta')
  const dev = details.getByTestId('plugin-developers')
  await dev.click()
  await expect(details.getByText('GET /plugins/seo/:pid/meta')).toBeVisible() // routes under "For developers"
  await expect(details.locator('#plugin-network')).toContainText('Makes no calls to other servers')
  // 2026-11-17: the settings have their own screens; the page lists the project pages (none is server-wide).
  await expect(details.getByTestId('plugin-settings-card')).toContainText('Analysis')
  await expect(details.getByTestId('plugin-settings-card')).toContainText('None: every option is set in each project')
  await expect(details.getByTestId('plugin-settings-form')).toHaveCount(0)
  await expect(details.getByTestId('plugin-where')).toBeVisible()
  await expect(details.getByTestId('plugin-health')).toBeVisible()
  await expect(details.getByTestId('plugin-uninstall')).toHaveCount(0) // built in: not uninstallable here
  await expect(page.locator('body')).not.toContainText('/plugins/seo/index.js') // no file paths
  // TES-419: the version on the card and the page, and the changelog newest first (the newest version open).
  const seoEntry = (await (await api.get('/v1/plugins/seo/changelog')).json()) as { version: string; entries: { version: string }[] }
  await expect(details.getByRole('heading', { level: 1 })).toContainText(seoEntry.version)
  const log = details.getByTestId('plugin-changelog')
  await expect(log).toBeVisible()
  const rows = log.getByTestId('plugin-changelog-version')
  await expect(rows.first()).toContainText(seoEntry.entries[0].version)
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'true')
  // Versions beyond the first five are behind "Show all" (SEO has more since 0.57).
  if (seoEntry.entries.length > 5) await log.getByRole('button', { name: /^Show all \d+ versions$/ }).click()
  await expect(log.locator(`li[data-version="${seoEntry.entries.at(-1)!.version}"]`)).toContainText(/Initial release|\d+\.\d+\.\d+/)
  await rows.first().click()
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'false')
  await noHorizontalScroll(page)
  await page.goto('/admin/instance/plugins')
  await expect(page.locator('[data-plugin="seo"]')).toContainText(seoEntry.version)
})

test('install a bundled plugin from Server admin, set an instance secret, test it, and uninstall it again', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'installing changes the whole server: run it from one project only')
  const before = (await catalog(api)).plugins.find((p) => p.name === 'ai-assets')!
  test.skip(before.origin !== 'bundled', 'AI Assets is installed by the config on this server')
  try {
    await page.goto('/admin/instance/plugins/ai-assets')
    const details = page.getByTestId('plugin-details-page')
    await expect(details.getByTestId('plugin-status')).toHaveText('Not installed')
    await expect(details.getByTestId('plugin-network')).toContainText('OpenAI: image generation')
    await details.getByTestId('plugin-install').click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('without a restart')
    await expect(dialog).toContainText('api.openai.com')
    await dialog.getByRole('button', { name: 'Install' }).click()
    await expect(page.getByText('AI Assets installed')).toBeVisible()
    await expect(details.getByTestId('plugin-status')).toHaveText('Installed')
    await expect(details.getByTestId('plugin-uninstall')).toBeVisible()
    // Its routes exist at once, no restart.
    expect((await api.patch(`/v1/projects/${PID}/plugins`, { data: { plugins: { 'ai-assets': true } } })).ok()).toBeTruthy()
    expect((await api.get(`/plugins/ai-assets/${PID}/status`)).status()).toBe(200)

    // Instance settings (Server admin › Plugin settings › AI Assets): the provider (through the API), the key typed in the form (write-only).
    expect((await api.put('/v1/instance/plugins/ai-assets/settings/provider', { data: { values: { provider: 'openai' } } })).ok()).toBeTruthy()
    await page.reload()
    await details.getByTestId('plugin-open-settings').click()
    await expect(page).toHaveURL(/\/admin\/instance\/plugin-settings\/ai-assets$/)
    await expect(page.getByTestId('plugin-settings-screen')).toBeVisible() // TES-517: no sidebar entry per plugin
    const form = page.getByTestId('plugin-settings-form')
    await form.locator('[data-secret="openaiApiKey"] input').fill('sk-e2e-instance-key-0123456789')
    await page.getByTestId('settings-save').click()
    await expect(page.getByText('AI Assets: Provider saved')).toBeVisible()
    await expect(form.locator('[data-secret="openaiApiKey"]')).toContainText('Saved · sk-e…6789') // a long secret shows its first and last four characters
    const opts = await (await api.get('/v1/instance/plugins/ai-assets/settings/provider')).text()
    expect(opts).not.toContain('sk-e2e-instance-key')

    // Test: the provider check runs in the project where it is on (in the settings screen's header).
    await page.getByTestId('plugin-test').click()
    await expect(page.getByTestId('plugin-test-result')).toHaveAttribute('data-ok', 'true')
    await page.getByTestId('settings-about').click()
    await expect(details.getByTestId('plugin-where')).toContainText('On')

    // Uninstall: gone at once.
    expect((await api.patch(`/v1/projects/${PID}/plugins`, { data: { plugins: { 'ai-assets': false } } })).ok()).toBeTruthy()
    await details.getByTestId('plugin-uninstall').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Uninstall' }).click()
    await expect(page).toHaveURL(/\/admin\/instance\/modules\?tab=plugins$/) // modules-ui: back to the Plugins tab
    await expect(page.locator('[data-plugin="ai-assets"]')).toHaveAttribute('data-status', 'not-installed')
    expect((await api.get(`/plugins/ai-assets/${PID}/status`)).status()).toBe(404)
  } finally {
    const now = (await catalog(api)).plugins.find((p) => p.name === 'ai-assets')!
    if (now.origin === 'admin') {
      await api.patch(`/v1/projects/${PID}/plugins`, { data: { plugins: { 'ai-assets': false } } })
      await api.post('/v1/instance/plugins/ai-assets/uninstall', { data: { force: true } })
    }
  }
})

// 0.30 (TES-327): AI Assets on the Studio's media extension points, with the mock provider (SEPARE_AI_ASSETS_MOCK=1).
// It lives in this file because it installs the plugin like the test above, and tests in one file run in turn.
test('AI Assets in the Studio: Generate in Media and in the image picker, alt text for a selection, the AI tab', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'installing changes the whole server: run it from one project only')
  const before = (await catalog(api)).plugins.find((p) => p.name === 'ai-assets')!
  const installHere = before.origin === 'bundled'
  if (installHere) expect((await api.post('/v1/instance/plugins/ai-assets/install')).ok()).toBeTruthy()
  let pid = ''
  try {
    const tag = Date.now().toString(36)
    const res = await api.post('/v1/projects', { data: { name: `AI assets ${tag}` } })
    expect(res.status(), await res.text()).toBe(201)
    pid = (await res.json()).project.id
    expect((await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'article', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } } })).ok()).toBeTruthy()
    // TES-517: the provider is the server's (an instance-only option); the project turns the plugin on.
    expect((await api.put('/v1/instance/plugins/ai-assets/settings/provider', { data: { values: { provider: 'mock' } } })).ok()).toBeTruthy()
    const on = await api.patch(`/v1/projects/${pid}/plugins`, { data: { plugins: { 'ai-assets': true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
    const name = `photo-${tag}.png`
    const { png } = await import('../support/png.ts')
    expect((await api.post(`/p/${pid}/v1/assets/images/production?filename=${name}`, { data: png(40, 30), headers: { 'content-type': 'image/png' } })).ok()).toBeTruthy()

    // Media › Generate image: a dialog that generates, picks and saves into the library.
    await page.goto(`/admin/p/${pid}/production/media`)
    await page.getByRole('button', { name: 'Generate image' }).click()
    const gen = page.getByRole('dialog', { name: 'Generate image' })
    await gen.getByLabel('Prompt', { exact: true }).fill(`A red bicycle on a green hill ${tag}`)
    await gen.getByRole('button', { name: 'Generate', exact: true }).click()
    await expect(gen.getByRole('radiogroup', { name: 'Generated images' })).toBeVisible()
    await gen.getByRole('button', { name: 'Save to media library' }).click()
    await expect(gen).toHaveCount(0)
    await expect(page.getByText('Image saved to the media library')).toBeVisible()

    // Selection › Generate alt text: progress and a result per image. TES-517 (C5): alt text is the core altText action
    // on the server's LLM (a mock that sees images, set in Server admin › AI for the moment of this step).
    await withInstanceLlm(async () => {
      const llm = await (await api.get('/v1/instance/ai')).json()
      if (llm.source === 'stored') return // a saved setting decides; another test owns Server admin › AI
      const mock = createServer((req, res) => {
        let raw = ''
        req.on('data', (c) => { raw += c })
        req.on('end', () => {
          const schema = (() => { try { return JSON.parse(raw).response_format?.json_schema?.schema } catch { return null } })()
          const fill = (s: any): unknown => s?.type === 'object' ? Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v)])) : s?.type === 'string' ? 'A red bicycle on a green hill' : null
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ model: 'e2e-vision', choices: [{ message: { content: JSON.stringify(fill(schema)) }, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 12 } }))
        })
      })
      await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
      try {
        const base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
        const put = await api.patch('/v1/instance/ai', { data: {
          providers: [{ id: 'mock', kind: 'openai-compatible', label: 'E2E vision', baseUrl: base, effort: null, referer: null, title: null, headers: [] }],
          models: [{ provider: 'mock', model: 'e2e-vision', vision: true }], secrets: { mock: { apiKey: 'sk-e2e-vision-0123456789' } },
        } })
        expect(put.ok(), await put.text()).toBe(true)
        await page.reload()
        await page.getByRole('checkbox', { name: `Select ${name}` }).click()
        await page.getByTestId('bulk-bar').getByRole('button', { name: 'Generate alt text' }).click()
        const alt = page.getByRole('dialog', { name: 'Generate alt text' })
        await alt.getByRole('button', { name: 'Generate', exact: true }).click()
        await expect(alt.getByText('Finished: 1 written.')).toBeVisible()
        await alt.getByRole('button', { name: 'Close', exact: true }).first().click()
        await page.getByTestId('bulk-bar').getByRole('button', { name: 'Clear selection' }).click()
        // The one AI usage view: the calls are in the project's AI log as plugin:ai-assets.
        const usage = await (await api.get(`/v1/projects/${pid}/ai/usage`)).json()
        expect(JSON.stringify(usage.byFeature)).toContain('plugin:ai-assets')
      } finally {
        await api.delete('/v1/instance/ai')
        await new Promise<void>((r) => mock.close(() => r()))
      }
    })

    // The file page's AI tab: the origin; alt text, tags and the focal point are in the ✨ AI menu (media-ai.spec.ts).
    await page.getByRole('button', { name: new RegExp(`^${name}`) }).click()
    await expect(page.getByTestId('asset-page')).toBeVisible()
    await page.getByRole('tab', { name: 'AI', exact: true }).click()
    await expect(page.getByTestId('ai-asset-panel')).toContainText('Not generated with AI Assets.')
    await expect(page.getByTestId('ai-asset-panel')).toContainText('✨ AI menu')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('media-page')).toBeVisible()

    // The image picker's Generate tab puts the picked image into the field.
    const id = `article-${tag}`
    expect((await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'article', title: 'Cover me' } }] } })).ok()).toBeTruthy()
    await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
    await page.getByRole('button', { name: 'Choose from library' }).click()
    const picker = page.getByRole('dialog', { name: 'Select an image' })
    await picker.getByRole('tab', { name: 'Generate' }).click()
    await picker.getByLabel('Prompt', { exact: true }).fill(`A lighthouse at dusk ${tag}`)
    await picker.getByRole('button', { name: 'Generate', exact: true }).click()
    await picker.getByRole('button', { name: 'Use image' }).click()
    await expect(picker).toHaveCount(0)
    await expect(page.getByTestId('image-details')).toBeVisible()
  } finally {
    if (pid) await api.patch(`/v1/projects/${pid}/plugins`, { data: { plugins: { 'ai-assets': false } } })
    if (installHere) await api.post('/v1/instance/plugins/ai-assets/uninstall', { data: { force: true } })
  }
})

test('turning a plugin off for the server from its page locks it off in Settings › Modules & plugins', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'the instance setting is shared: toggle it from one project only')
  const before = await catalog(api)
  const menus = before.plugins.find((p) => p.name === 'menus')!
  const menusOn = async () => (await catalog(api)).plugins.find((p) => p.name === 'menus')!.instance.enabled
  try {
    if (!menus.instance.enabled) expect((await api.patch('/v1/instance/plugins', { data: { plugins: { menus: true } } })).ok()).toBeTruthy()
    await page.goto('/admin/instance/plugins/menus')
    const sw = page.getByTestId('plugin-instance-switch')
    await expect(sw).toBeChecked()
    await sw.click()
    // modules-ui: turning off asks first.
    await expect(page.getByRole('alertdialog')).toContainText(`Turn off ${menus.title} for this server?`)
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click()
    await expect(sw).not.toBeChecked()
    await expect(page.getByText(`${menus.title} turned off for this server`)).toBeVisible()
    await expect.poll(menusOn).toBe(false)
    await expect(page.getByTestId('plugin-status')).toHaveText('Off')

    // The project's plugin page: off for the server, the switch disabled, a link back to Admin.
    await page.goto(studio('/settings/plugins/menus'))
    await expect(page.getByTestId('project-plugin-page')).toBeVisible()
    await expect(page.getByTestId('plugin-instance-off')).toContainText('Off for this server')
    await expect(page.getByTestId('project-plugin-page').getByRole('switch').first()).toBeDisabled()
    await page.getByTestId('plugin-instance-off').getByRole('link', { name: 'Server admin › Modules & plugins' }).click()
    await expect(page).toHaveURL(/\/admin\/instance\/plugins\/menus$/)
    await page.getByTestId('plugin-instance-switch').click()
    await expect(page.getByTestId('plugin-instance-switch')).toBeChecked()
    await expect.poll(menusOn).toBe(true)
  } finally {
    await api.patch('/v1/instance/plugins', { data: { plugins: { menus: menus.instance.enabled } } })
  }
})
