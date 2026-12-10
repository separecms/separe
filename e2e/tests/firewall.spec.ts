// WS-W (TES-266/267): Settings › Firewall (0.32; was Settings › Traffic › Firewall) and the instance firewall page (Server admin › Firewall). Only monitor mode and rules matching a
// made-up user agent are used, so parallel specs are never affected; the firewall is reset at the end.
import { request } from '@playwright/test'
import { test, expect, studio, PID, uid, seeded, adminNav } from '../support/fixtures.ts'

const UA = 'E2EBadBot/1.0'
test.describe.configure({ mode: 'serial' }) // the tests share the project's firewall settings

// The seed starts the demo's firewall in monitor mode with two presets and two rules (TES-431): each test starts from off.
const reset = async ({ api }: { api: import('@playwright/test').APIRequestContext }) => {
  await api.patch(`/v1/projects/${PID}/firewall`, { data: { mode: 'off', presets: [], rules: [], autoBan: { enabled: false } } })
}
test.beforeEach(reset)
test.afterEach(reset)

test('project firewall: presets, rule editor, monitor mode, test console and activity', async ({ page, api }) => {
  const id = uid('e2e-')
  await page.goto(studio('/settings/firewall'))
  await expect(page.getByRole('heading', { name: /^Firewall/, level: 1 })).toBeVisible()
  await expect(page.getByRole('radio', { name: /Off/ })).toHaveAttribute('aria-checked', 'true')

  // Preset toggle → draft → save.
  await page.getByRole('switch', { name: 'AI training crawlers and scrapers' }).click()
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeVisible()

  // A custom rule via the sheet.
  await page.getByRole('tab', { name: /Rules/ }).click()
  await page.getByRole('button', { name: 'Add rule' }).first().click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Id', { exact: true }).fill(id)
  await sheet.getByLabel('User agents', { exact: true }).fill('E2EBadBot')
  await sheet.getByRole('button', { name: 'Add rule' }).click()
  await expect(page.getByRole('button', { name: id, exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden()
  const stored = await (await api.get(`/v1/projects/${PID}/firewall`)).json()
  expect(stored.firewall.presets).toEqual(['ai-training'])
  expect(stored.firewall.rules.map((r: { id: string }) => r.id)).toEqual([id])

  // Monitor mode saves at once.
  await page.getByRole('radio', { name: /Monitor/ }).click()
  await expect(page.getByRole('radio', { name: /Monitor/ })).toHaveAttribute('aria-checked', 'true')
  await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/firewall`)).json()).firewall.mode).toBe('monitor')

  // Test console explains the match.
  await page.getByRole('tab', { name: 'Test' }).click()
  await page.getByLabel('User agent', { exact: true }).fill(UA)
  await page.getByRole('button', { name: 'Run test' }).click()
  await expect(page.getByText(/logged only \(monitor mode would block\)/i)).toBeVisible()
  await expect(page.getByText('Not reached (an earlier rule decided)').first()).toBeVisible() // the AI crawler preset comes after

  // A real request is let through in monitor mode and shows up in the activity.
  const anon = await request.newContext({ baseURL: seeded.url, userAgent: UA, storageState: { cookies: [], origins: [] } }) // signed-in instance admins are exempt
  expect((await anon.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`)).status()).toBe(200)
  await anon.dispose()
  await page.getByRole('tab', { name: 'Activity' }).click()
  await expect(page.getByText(id).first()).toBeVisible()
  await expect(page.getByText('Would block').first()).toBeVisible()
})

test('AI presets: training and search are separate, each with its trade-off; only ai-search warns about citations (desktop and 375 px)', async ({ page, api }) => {
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(studio('/settings/firewall'))
    const training = page.getByRole('switch', { name: 'AI training crawlers and scrapers' })
    const search = page.getByRole('switch', { name: 'AI search crawlers' })
    await expect(training).toHaveAttribute('aria-checked', 'false')
    await expect(search).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByRole('switch', { name: /Known AI crawlers/ })).toHaveCount(0) // the old combined preset is gone
    // The trade-off is the switch's description, so screen readers hear it with the switch.
    await expect(training).toHaveAccessibleDescription(/Keeps your pages out of future AI models\. ChatGPT, Claude and Perplexity search can still find and cite you\./)
    await expect(search).toHaveAccessibleDescription(/Blocking AI search removes your site from ChatGPT, Claude and Perplexity search answers and citations\./)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  // Only training: saved as ai-training alone.
  await page.getByRole('switch', { name: 'AI training crawlers and scrapers' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden()
  expect((await (await api.get(`/v1/projects/${PID}/firewall`)).json()).firewall.presets).toEqual(['ai-training'])
})

test('GEO plugin: the citation warning shows while ai-search is on and disappears with only ai-training', async ({ page, api }) => {
  const geo = (await (await api.get(`/v1/projects/${PID}/plugins/geo`)).json()).plugin
  test.skip(!geo?.enabled, 'the GEO plugin is off in this project')
  const set = async (presets: string[]) => expect((await api.patch(`/v1/projects/${PID}/firewall`, { data: { mode: 'monitor', presets } })).ok()).toBeTruthy()
  await set(['ai-training', 'ai-search'])
  await page.goto(studio('/plugins/geo/geo'))
  await page.getByRole('tab', { name: 'Crawlers' }).click()
  await expect(page.getByText('Firewall conflict')).toBeVisible()
  await expect(page.getByText(/Turn off the "ai-search" firewall preset/)).toBeVisible()
  await set(['ai-training'])
  await page.reload()
  await page.getByRole('tab', { name: 'Crawlers' }).click()
  await expect(page.getByText('The firewall enforces what robots.txt asks.', { exact: false })).toBeVisible()
  await expect(page.getByText('Firewall conflict')).toHaveCount(0)
})

test('firewall screens fit 375 px without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const noOverflow = async () => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.goto(studio('/settings/firewall'))
  await noOverflow()
  for (const tab of ['Rules', 'Test', 'Activity', 'Bans']) {
    await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
    await noOverflow()
  }
  await page.getByRole('tab', { name: /Rules/ }).click()
  await page.getByRole('button', { name: 'Add rule' }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await noOverflow()
  await page.keyboard.press('Escape')
  await page.goto('/admin/instance/firewall')
  await expect(page.getByText(/Rules for every request this server receives/)).toBeVisible()
  await noOverflow()
})

test('instance firewall page: reachable from the user menu (Server admin › Firewall), lists the sign-in preset', async ({ page }) => {
  await page.goto('/admin/projects')
  await page.getByRole('button', { name: /^Account menu for/ }).click()
  await page.getByRole('menuitem', { name: 'Server admin' }).click()
  await (await adminNav(page)).getByTestId('admin-nav-firewall').click()
  await expect(page).toHaveURL(/\/admin\/instance\/firewall$/)
  await expect(page.getByRole('switch', { name: 'Protect sign-in' })).toBeVisible()
  await page.getByRole('tab', { name: 'Test' }).click()
  await page.getByRole('button', { name: 'Run test' }).click()
  await expect(page.getByText(/^allowed/i).first()).toBeVisible()
})

// TES-767: blocking a client (the API behind the Block dialog, block_client and `separe firewall block`): a dry run
// counts what the block would have matched and changes nothing; the block lists in Live traffic › Bans with its reason;
// unblock lifts it. A documentation address, never the tests' own.
test('instance firewall: block a client with a dry run first, see it in Live traffic › Bans, unblock it', async ({ page, api }) => {
  const target = '192.0.2.251'
  const reason = uid('e2e block ')
  const listed = async () => ((await (await api.get('/v1/instance/firewall/bans/all')).json()).bans as { target: string }[]).some((b) => b.target === target)
  const dry = await api.post('/v1/instance/firewall/block', { data: { target, duration: '1h', reason, dryRun: true } })
  expect(dry.status()).toBe(200)
  const preview = await dry.json()
  expect(preview.dryRun).toBe(true)
  expect(typeof preview.preview.securityEvents).toBe('number')
  expect(await listed()).toBe(false)
  const bad = await api.post('/v1/instance/firewall/block', { data: { target: 'not-an-address', duration: '1h' } })
  expect(bad.status()).toBe(400)
  expect((await bad.json()).error.hint).toBeTruthy()

  expect((await api.post('/v1/instance/firewall/block', { data: { target, duration: '1h', reason } })).status()).toBe(201)
  try {
    await page.goto('/admin/instance/firewall')
    await (await adminNav(page)).getByTestId('admin-nav-traffic').click()
    await expect(page.getByRole('heading', { name: 'Live traffic', level: 1 })).toBeVisible()
    await page.getByTestId('open-bans').click()
    const item = page.getByTestId('bans-sheet').locator(`[data-testid="ban-item"][data-target="${target}"]`)
    await expect(item).toContainText(reason)
    await expect(item).toContainText('The whole server')
  } finally {
    expect((await api.post('/v1/instance/firewall/unblock', { data: { target } })).ok()).toBeTruthy()
  }
  expect(await listed()).toBe(false)
})

test('TES-764: the Secret-file probes preset (instance) in monitor mode logs a would-be ban; a block rule can ban', async ({ page, api }) => {
  test.skip(test.info().project.name === 'mobile', 'the instance firewall is shared: one project changes it')
  const before = (await (await api.get('/v1/instance/firewall')).json()).firewall
  try {
    await api.patch('/v1/instance/firewall', { data: { mode: 'monitor' } })
    await page.goto('/admin/instance/firewall')
    await page.getByRole('switch', { name: 'Secret-file probes' }).click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden()
    expect((await (await api.get('/v1/instance/firewall')).json()).firewall.presets).toContain('secret-file-probes')
    // Monitor mode: probes are logged, never blocked or banned (signed-in admins are exempt: an anonymous client).
    const anon = await request.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
    for (let i = 0; i < 4; i++) expect((await anon.get('/.env')).status()).toBe(404)
    await anon.dispose()
    const events = (await (await api.get('/v1/instance/firewall/events?action=ban')).json()).events as { ruleId?: string; action: string; monitor?: boolean }[]
    expect(events.some((e) => e.ruleId === 'secret-file-probes/probes' && e.monitor)).toBe(true)
  } finally {
    await api.patch('/v1/instance/firewall', { data: { mode: before.mode, presets: before.presets } })
  }
  // A project block rule offers the ban.
  await page.goto(studio('/settings/firewall'))
  await page.getByRole('tab', { name: /Rules/ }).click()
  await page.getByRole('button', { name: 'Add rule' }).first().click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Ban repeat offenders').click()
  await expect(sheet.getByLabel('Matches')).toHaveValue('3')
})
