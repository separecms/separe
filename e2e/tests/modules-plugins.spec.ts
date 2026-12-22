// modules-ui: Modules & plugins has one layout at every level (Server admin, an organization, a project): the tabs Modules
// and Plugins with counts (the tab is in the URL, so Back works), search, the status filter (All | On | Off, Not installed
// for plugins on the server), the category filter, rows grouped by category with Details, the empty state with Reset,
// and a confirmation before anything is turned off (Cancel or Escape keeps it on, Turn off turns it off; turning on
// asks nothing). Desktop and 375 px. The instance switches are shared by every spec running at the same time, so the
// Server admin write is answered by a stub; the organization and the project are this test's own.
import type { Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

const rowOf = (page: Page, list: string, kind: 'module' | 'plugin', name: string) => page.getByTestId(list).locator(`[data-${kind}="${name}"]`)

test('Server admin: tabs in the URL, search, status and category filters, the empty state, details and the AI confirmation', async ({ page, api }) => {
  const view = await (await api.get('/v1/instance/modules')).json() as { modules: { name: string; title: string; enabled: boolean; category: string; offSummary: string; partOf?: string }[]; categories: { id: string; title: string }[] }
  const listed = view.modules // the parts of Workspace have a row each, under its row
  const modules = listed.filter((m) => !m.partOf)
  await page.goto('/admin/instance/modules')
  await expect(page.getByRole('heading', { name: 'Modules & plugins', level: 1 })).toBeVisible()
  await expect(page.getByTestId('tab-modules')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('tab-modules')).toContainText(String(modules.length))
  const list = page.getByTestId('modules-list')
  await expect(list.locator('[data-module]')).toHaveCount(listed.length)
  // Eleven modules and the three parts of Workspace (TES-891); what used to be a module is not listed.
  expect([modules.length, listed.length]).toEqual([11, 14])
  const parts = list.locator('[data-module="workspace"]').getByTestId('row-parts')
  for (const part of ['workspace.comments', 'workspace.discussions', 'workspace.notes']) await expect(parts.locator(`[data-module="${part}"]`)).toBeVisible()
  for (const gone of ['magic_link', 'reach_probe', 'calendar', 'type_locks', 'preview_links', 'client_details', 'knowledge', 'digests', 'chat', 'comments', 'discussions', 'notes']) await expect(list.locator(`[data-module="${gone}"]`)).toHaveCount(0)
  await expect(page.getByTestId('modules-elsewhere')).toHaveCount(0)
  // Groups by category, with a count.
  for (const c of view.categories.filter((x) => listed.some((m) => m.category === x.id))) {
    await expect(list.locator(`[data-category="${c.id}"] h2`)).toContainText(`${c.title}${modules.filter((m) => m.category === c.id).length}`)
  }
  await noHorizontalScroll(page)

  // Search by name and by category; a part is listed under its module.
  const search = page.getByRole('textbox', { name: 'Search modules' })
  await search.fill('comment')
  await expect(page).toHaveURL(/[?&]q=comment/)
  await expect(list.locator('[data-module]')).toHaveCount(2)
  await expect(parts.locator('[data-module="workspace.comments"]')).toBeVisible()
  await page.getByTestId('catalog-clear').click()
  await expect(list.locator('[data-module]')).toHaveCount(listed.length)
  // The category filter.
  await page.getByTestId('catalog-category').click()
  await page.getByRole('option', { name: /^Collaboration/ }).click()
  await expect(page).toHaveURL(/category=collaboration/)
  await expect(list.locator('[data-module]')).toHaveCount(listed.filter((m) => m.category === 'collaboration').length)
  await expect(list.locator('[data-category]')).toHaveCount(1)
  // A status with nothing in it: the empty state, and Reset brings everything back.
  const off = listed.filter((m) => !m.enabled).length
  await page.getByTestId('catalog-status').getByRole('radio', { name: off ? /^On/ : /^Off/ }).click()
  if (!off) {
    await expect(page.getByTestId('catalog-empty')).toContainText('No modules match')
    await page.getByTestId('catalog-empty').getByRole('button', { name: 'Reset filters' }).click()
    await expect(list.locator('[data-module]')).toHaveCount(listed.length)
  } else await page.getByTestId('catalog-clear').click()

  // Details: the full text, what happens while it is off, Learn more.
  const forms = list.locator('[data-module="forms"]')
  await forms.getByRole('button', { name: 'Details of Forms and submissions' }).click()
  await expect(forms.getByTestId('module-when-off')).toContainText('When off')
  await expect(forms.getByTestId('row-learn-more')).toHaveAttribute('href', '/admin/help/guides/forms')

  // Turning AI off asks first and names what stops with it; Cancel and Escape keep it on. The write is stubbed.
  const ai = view.modules.find((m) => m.name === 'ai')!
  test.skip(!ai.enabled, 'AI is off on this server')
  let sent: unknown = null
  await page.route((u) => u.pathname === '/v1/instance/modules', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    sent = route.request().postDataJSON()
    await route.fulfill({ json: { ...view, modules: view.modules.map((m) => (m.name === 'ai' ? { ...m, enabled: false, source: 'instance' } : m)) } })
  })
  const sw = list.locator('[data-module="ai"]').getByRole('switch', { name: 'AI module' })
  await sw.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Turn off AI for this server?')
  await expect(dialog).toContainText(ai.offSummary)
  if (view.modules.find((m) => m.name === 'agents')?.enabled) await expect(dialog.getByTestId('turn-off-dependants')).toContainText('AI agents')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(sw).toBeChecked()
  await sw.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(sw).toBeChecked()
  expect(sent).toBeNull()
  await sw.click()
  await dialog.getByRole('button', { name: 'Turn off' }).click()
  await expect(sw).not.toBeChecked()
  expect(sent).toEqual({ modules: { ai: false } })
  await page.unroute((u) => u.pathname === '/v1/instance/modules')

  // The Plugins tab: in the URL, with Back; the statuses that exist; a search with no match.
  await page.getByTestId('tab-plugins').click()
  await expect(page).toHaveURL(/tab=plugins/)
  const plugins = page.getByTestId('plugins-list')
  await expect(plugins.locator('[data-plugin="seo"]')).toBeVisible()
  await expect(plugins.locator('[data-category="seo"] h2')).toContainText('SEO')
  await page.getByRole('textbox', { name: 'Search plugins' }).fill('zzz-nothing')
  await expect(page.getByTestId('catalog-empty')).toContainText('No plugins match')
  await page.getByTestId('catalog-empty').getByRole('button', { name: 'Reset filters' }).click()
  await expect(plugins.locator('[data-plugin="seo"]')).toBeVisible()
  await page.goBack()
  await expect(page.getByTestId('tab-modules')).toHaveAttribute('aria-selected', 'true')
  // /instance/plugins opens the Plugins tab.
  await page.goto('/admin/instance/plugins')
  await expect(page).toHaveURL(/\/admin\/instance\/modules\?tab=plugins$/)
  await expect(page.getByTestId('tab-plugins')).toHaveAttribute('aria-selected', 'true')
  await noHorizontalScroll(page)
})

test('a project: turning a module and a plugin off asks first; Cancel keeps them on, Turn off turns them off, on again without asking', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Modules UI ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  const project = async () => (await (await api.get(`/v1/projects/${pid}`)).json())
  const moduleOn = async (name: string) => ((await project()).modules as { name: string; enabled: boolean }[]).find((m) => m.name === name)!.enabled
  const pluginOn = async (name: string) => (await (await api.get(`/v1/projects/${pid}/plugins/${name}`)).json()).plugin.enabled as boolean
  try {
    test.skip(!(await moduleOn('workspace.comments')), 'comments is off on this server')
    await page.goto(`/admin/p/${pid}/production/settings/plugins`)
    const row = rowOf(page, 'project-modules-list', 'module', 'workspace.comments')
    const sw = row.getByRole('switch', { name: 'Comments for this project' })
    await expect(sw).toBeChecked()
    await sw.click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('Turn off Comments for this project?')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(sw).toBeChecked()
    expect(await moduleOn('workspace.comments')).toBe(true)
    await sw.click()
    await dialog.getByRole('button', { name: 'Turn off' }).click()
    await expect(sw).not.toBeChecked()
    await expect.poll(() => moduleOn('workspace.comments')).toBe(false)
    // The Off filter lists it; on again asks nothing.
    await page.getByTestId('catalog-status').getByRole('radio', { name: /^Off/ }).click()
    await expect(row).toBeVisible()
    await sw.click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => moduleOn('workspace.comments')).toBe(true)
    await noHorizontalScroll(page)

    // Workspace off: its parts go with it (the confirmation names them), their switches wait, and the same ones come back.
    const workspace = page.getByTestId('project-modules-list').getByRole('switch', { name: 'Workspace module for this project' })
    await page.getByTestId('catalog-status').getByRole('radio', { name: /^All/ }).click()
    await workspace.click()
    await expect(dialog.getByTestId('turn-off-dependants')).toContainText('Comments')
    await dialog.getByRole('button', { name: 'Turn off' }).click()
    await expect(workspace).not.toBeChecked()
    await expect(sw).toBeDisabled()
    await expect(row.getByTestId('row-off-with')).toContainText('Off with Workspace')
    await expect.poll(() => moduleOn('workspace.comments')).toBe(false)
    await workspace.click()
    await expect(sw).toBeChecked()
    await expect(sw).toBeEnabled()
    await expect.poll(() => moduleOn('workspace.comments')).toBe(true)

    // Plugins: the same confirmation.
    await page.getByTestId('tab-plugins').click()
    await expect(page).toHaveURL(/tab=plugins/)
    test.skip(!(await pluginOn('color-palette')), 'Color palette is off for the server')
    const plugin = rowOf(page, 'project-plugins-list', 'plugin', 'color-palette')
    await plugin.getByRole('switch', { name: 'Turn off Color palette' }).click()
    await expect(dialog).toContainText('Turn off Color palette for this project?')
    await page.keyboard.press('Escape')
    await expect(plugin.getByRole('switch', { name: 'Turn off Color palette' })).toBeChecked()
    expect(await pluginOn('color-palette')).toBe(true)
    await plugin.getByRole('switch', { name: 'Turn off Color palette' }).click()
    await dialog.getByRole('button', { name: 'Turn off' }).click()
    await expect(plugin.getByRole('switch', { name: 'Turn on Color palette' })).not.toBeChecked()
    await expect.poll(() => pluginOn('color-palette')).toBe(false)
    await plugin.getByRole('switch', { name: 'Turn on Color palette' }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => pluginOn('color-palette')).toBe(true)
    await noHorizontalScroll(page)
  } finally {
    await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
  }
})

test('an organization: the same layout; turning a module off for it asks first', async ({ page, api }) => {
  const org = await api.post('/v1/organizations', { data: { name: uid('Modules org ') } })
  expect(org.ok(), await org.text()).toBeTruthy()
  const oid = (await org.json()).organization.id as string
  const stored = async () => ((await (await api.get(`/v1/organizations/${oid}`)).json()).organization.settings.modules ?? {}) as Record<string, boolean>
  try {
    const view = await (await api.get('/v1/instance/modules')).json() as { modules: { name: string; enabled: boolean }[] }
    test.skip(!view.modules.find((m) => m.name === 'workspace.notes')?.enabled, 'Notes is off on this server')
    await page.goto(`/admin/organizations/${oid}/settings/modules`)
    const list = page.getByTestId('org-modules')
    await expect(list.locator('[data-module]')).toHaveCount(view.modules.length)
    await expect(page.getByTestId('tab-plugins')).toBeVisible()
    const sw = list.locator('[data-module="workspace.notes"]').getByRole('switch')
    await sw.click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText(/Turn off Notes for Modules org /)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(sw).toBeChecked()
    expect((await stored())['workspace.notes']).toBeUndefined()
    await sw.click()
    await dialog.getByRole('button', { name: 'Turn off' }).click()
    await expect(sw).not.toBeChecked()
    await expect.poll(async () => (await stored())['workspace.notes']).toBe(false)
    await noHorizontalScroll(page)
  } finally {
    await api.delete(`/v1/organizations/${oid}`)
  }
})
