// TES-725: a project admin arranges the project dashboard (Edit dashboard). On the demo's arranged dashboard: add a
// section with a title, add a Text widget (its settings open at once and a missing text is refused) and a Query widget
// on a saved view from the catalogue (TES-825: one "Saved view" entry), move a widget with Move up in its ⋯ menu and
// with the keyboard on its drag handle, set a width,
// remove a widget, and save; the dashboard shows the new section and widgets, and the definition is stored. Cancel with
// changes asks before it discards them; Reset to default returns to the built-in dashboard. Desktop and 375 px (one
// column, Move up / Move down on every tile, no horizontal scroll). An editor sees no Edit dashboard and cannot write
// the definition. Every test holds the dashboard lock and puts the demo's definition back.
// TES-817: tabs: the demo's two tabs in edit mode, Add tab with a name and roles, saved as { tabs }; the editor's
// sections are the open tab's. Start from a template in edit mode (the suggested template, the dry run's change list, Replace) and Copy as
// code while the dashboard is managed in code; Reset to default shows the template of the project's purpose.
// TES-725 (0.135): the demo's dashboard is defined in code (owner "code"): the Studio shows it read-only with a notice
// and the write routes answer 409 dashboard_managed_in_code; an admin's Edit in the Studio hands it to live editing
// (a confirm with the dry run's note). The edit-mode tests hand it over through the API first and hand it back after.
import { test, expect, studio, adminApi, keyboardReorder, withDashboardLayout, PID, seeded } from '../support/fixtures.ts'
import type { APIRequestContext, Browser, Page } from '@playwright/test'

const DASHBOARD = studio('/dashboard')
const DEF = `/v1/dashboards/project/${PID}/definition`
const OWNER = `/v1/dashboards/project/${PID}/owner`
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const desktop = (page: Page) => (page.viewportSize()?.width ?? 1440) >= 1024
const editor = (page: Page) => page.getByTestId('dashboard-editor')
const tiles = (page: Page, section: string) => editor(page).locator(`[data-edit-section="${section}"] [data-edit-key]`)
const tileKeys = (page: Page, section: string) => tiles(page, section).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.editKey!))

/**
 * Runs `fn` with the dashboard lock on a dashboard arranged live, and restores the demo's stored definition and its
 * owner afterwards.
 */
async function keepingDefinition(fn: (api: APIRequestContext) => Promise<void>, o: { live?: boolean } = { live: true }) {
  return withDashboardLayout(async () => {
    const api = await adminApi()
    const before = await (await api.get(DEF)).json()
    if (o.live) expect((await api.put(OWNER, { data: { owner: 'live' } })).ok()).toBeTruthy()
    try { await fn(api) } finally {
      await api.put(OWNER, { data: { owner: 'live' } })
      if (before.dashboard.custom) await api.put(DEF, { data: before.definition })
      else await api.delete(DEF)
      await api.put(OWNER, { data: { owner: before.dashboard.owner } })
      await api.dispose()
    }
  })
}

test('defined in code: read-only with a notice; Edit in the Studio hands it to live editing after a confirm', async ({ page }) => keepingDefinition(async (api) => {
  await page.goto(DASHBOARD)
  // TES-822: the header's Managed in code chip opens the note.
  const chip = page.getByTestId('dashboard-owner-chip')
  await chip.click()
  const note = page.getByTestId('dashboard-owner')
  await expect(note).toContainText('managed in code')
  await expect(note).toContainText('separe.config.ts')
  await expect(page.getByTestId('dashboard-edit')).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(0)
  // The write routes refuse with the way to change it.
  const refused = await api.put(DEF, { data: { sections: [{ widgets: [{ widget: 'tasks', width: 6 }] }] } })
  expect(refused.status()).toBe(409)
  expect((await refused.json()).error.code).toBe('dashboard_managed_in_code')
  // Edit in the Studio: Cancel keeps it in code; confirming hands it over.
  await note.getByTestId('dashboard-owner-live').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog.getByRole('heading', { name: 'Arrange the dashboard in the Studio?' })).toBeVisible()
  await expect(dialog).toContainText('--takeover')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(chip).toBeVisible()
  expect((await (await api.get(DEF)).json()).dashboard.owner).toBe('code')
  // The note may still be closing after Cancel (focus returns to the chip): open it again until its button holds focus.
  await expect(dialog).toBeHidden()
  const live = note.getByTestId('dashboard-owner-live')
  await expect(async () => {
    if (!(await note.isVisible())) await chip.click()
    await live.focus({ timeout: 1000 })
    await expect(live).toBeFocused({ timeout: 500 })
  }).toPass({ timeout: 10_000 })
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Edit in the Studio' }).click()
  await expect(chip).toHaveCount(0)
  await expect(page.getByTestId('dashboard-edit')).toBeVisible()
  expect((await (await api.get(DEF)).json()).dashboard.owner).toBe('live')
}, { live: false }))

test('edit mode: add a section, a Text and a Query widget, move, resize and remove widgets, save', async ({ page }) => keepingDefinition(async (api) => {
  await page.goto(DASHBOARD)
  await page.getByTestId('dashboard-edit').click()
  await expect(editor(page)).toBeVisible()
  await expect(editor(page).locator('[data-edit-section]')).toHaveCount(3) // the Overview tab's: the Intro, Today and Blog
  expect(await tileKeys(page, 'blog')).toEqual(['stats', 'posts', 'covers', 'by-category', 'reading', 'latest', 'calendar'])

  // A new section with a title.
  await expect(page.getByTestId('dashboard-editor-status')).toHaveText('No changes yet')
  await page.getByTestId('dashboard-editor-add-section').click()
  const title = editor(page).getByTestId('dashboard-editor-section-title').last()
  await expect(title).toBeFocused()
  await expect(editor(page).getByRole('textbox', { name: 'Section title' }).last()).toBeFocused() // a labelled field, not a bare input
  await expect(page.getByTestId('dashboard-editor-status')).toHaveText('Unsaved changes')
  await page.keyboard.type('From the e2e test')
  const added = editor(page).locator('[data-edit-section]').last()
  const sectionKey = (await added.getAttribute('data-edit-section'))!

  // A Text widget: its settings open at once; the text is required.
  await added.getByTestId('dashboard-editor-add').click()
  const catalog = page.getByTestId('dashboard-catalog')
  await expect(catalog.getByRole('heading', { name: 'Content' })).toBeVisible()
  await expect(catalog.getByTestId('dashboard-catalog-upcoming')).toBeDisabled() // placed already; not repeatable
  await expect(catalog.getByTestId('dashboard-catalog-recently-edited')).toBeEnabled() // TES-817: repeatable (everyone's edits and yours)
  await expect(catalog.getByTestId('dashboard-catalog-quick-links')).toBeEnabled() // TES-801: off by default, added from here
  await expect(catalog.getByTestId('dashboard-catalog-seo.score')).toContainText('Plugin')
  await expect(catalog.getByTestId('dashboard-catalog-recently-edited')).toContainText('Seen by everyone in the project') // who sees each widget
  await expect(catalog.getByTestId('dashboard-catalog-activity')).toContainText('Seen by owners and admins')
  await catalog.getByRole('textbox', { name: 'Search widgets' }).fill('note')
  await catalog.getByTestId('dashboard-catalog-text').click()
  const settings = page.getByTestId('dashboard-widget-settings')
  await settings.getByTestId('dashboard-widget-settings-apply').click()
  await expect(settings.getByTestId('widget-setting-error-text')).toBeVisible()
  await settings.getByTestId('dashboard-widget-heading').fill('Release checklist')
  await settings.getByRole('textbox', { name: /^Text/ }).fill('**Ship it** after the [docs](https://example.com) are done.')
  await settings.getByTestId('dashboard-widget-settings-apply').click()
  await expect(settings).toHaveCount(0)

  // TES-825: View and Query are one "Saved view" entry; on the demo's All posts view, shown as a number (the Query widget).
  await added.getByTestId('dashboard-editor-add').click()
  await expect(catalog.getByTestId('dashboard-catalog-view')).toHaveCount(0)
  await expect(catalog.getByTestId('dashboard-catalog-query')).toContainText('Saved view')
  await catalog.getByTestId('dashboard-catalog-query').click()
  await settings.getByRole('combobox', { name: /Saved view/ }).click()
  await page.getByRole('option', { name: 'All posts' }).click()
  await settings.getByRole('combobox', { name: /Show as/ }).click()
  await page.getByRole('option', { name: 'A number' }).click()
  await settings.getByTestId('dashboard-widget-heading').fill('All the posts')
  await settings.getByTestId('dashboard-widget-settings-apply').click()
  await expect(tiles(page, sectionKey)).toHaveCount(2)
  const [textKey, queryKey] = await tileKeys(page, sectionKey)

  // The text full width (the width control in the tile's title row), so the two tiles are one above the other.
  const textTile = editor(page).locator(`[data-edit-key="${textKey}"]`)
  await expect(textTile.getByTestId('dashboard-editor-width')).toHaveAccessibleName('Width of Release checklist: Half')
  await textTile.getByTestId('dashboard-editor-width').click()
  await page.getByRole('menuitemradio', { name: 'Full width' }).click()
  await expect(textTile).toHaveAttribute('data-width', '12')
  await expect(page.getByRole('menu')).toHaveCount(0) // the menu has faded out before the next one opens

  // Move the Query widget up from its menu by keyboard, then back down by its drag handle.
  const queryTile = editor(page).locator(`[data-edit-key="${queryKey}"]`)
  await queryTile.getByTestId('dashboard-editor-tile-menu').focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('dashboard-editor-up').focus()
  await page.keyboard.press('Enter')
  expect(await tileKeys(page, sectionKey)).toEqual([queryKey, textKey])
  await keyboardReorder(page, queryTile.getByRole('button', { name: /^Drag All the posts/ }), ['ArrowDown'])
  await expect.poll(() => tileKeys(page, sectionKey)).toEqual([textKey, queryKey])

  // The Reading list removed; the toast's Undo brings it back, the bar's Redo removes it again.
  await editor(page).locator('[data-edit-key="reading"]').getByTestId('dashboard-editor-tile-menu').click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await expect(editor(page).locator('[data-edit-key="reading"]')).toHaveCount(0)
  await page.locator('[data-sonner-toast]').filter({ hasText: 'Removed Reading list' }).getByRole('button', { name: 'Undo' }).click()
  await expect(editor(page).locator('[data-edit-key="reading"]')).toHaveCount(1)
  await page.getByTestId('dashboard-editor-redo').click()
  await expect(editor(page).locator('[data-edit-key="reading"]')).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(0)

  // Save: the dashboard shows it, and the definition is stored.
  await page.getByTestId('dashboard-editor-save').click()
  await expect(editor(page)).toHaveCount(0)
  const grid = page.getByTestId('dashboard-grid')
  await expect(grid.getByRole('heading', { level: 2, name: 'From the e2e test' })).toBeVisible()
  const text = grid.locator(`[data-key="${textKey}"]`)
  await expect(text.getByRole('heading', { name: 'Release checklist' })).toBeVisible()
  await expect(text.getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com')
  await expect(text).toHaveAttribute('data-width', '12')
  await expect(grid.locator(`[data-key="${queryKey}"]`).getByTestId('dashboard-query-number')).toHaveText(/\d+$/)
  await expect(grid.locator('[data-key="reading"]')).toHaveCount(0)
  if (desktop(page)) {
    const t = (await text.boundingBox())!, g = (await grid.boundingBox())!
    expect(Math.abs(t.width - g.width)).toBeLessThan(2)
  }
  expect(await overflowX(page)).toBeLessThanOrEqual(0)
  const stored = await (await api.get(DEF)).json()
  const section = stored.definition.tabs[0].sections.find((s: { key: string }) => s.key === sectionKey)
  expect(section.title).toBe('From the e2e test')
  expect(section.widgets.map((w: { widget: string; width: number }) => `${w.widget}:${w.width}`)).toEqual(['text:12', 'query:6'])
}))

test('edit mode: Cancel asks before it discards changes; Reset to default returns to the built-in dashboard', async ({ page }) => keepingDefinition(async () => {
  await page.goto(DASHBOARD)
  await page.getByTestId('dashboard-edit').click()
  await editor(page).getByTestId('dashboard-editor-section-title').first().fill('Not saved')
  await page.getByTestId('dashboard-editor-cancel').click()
  const confirm = page.getByTestId('dashboard-editor-confirm')
  await expect(confirm.getByRole('heading', { name: 'Discard your changes?' })).toBeVisible()
  await confirm.getByRole('button', { name: 'Keep editing' }).click()
  await expect(editor(page).getByTestId('dashboard-editor-section-title').first()).toHaveValue('Not saved')
  await page.getByTestId('dashboard-editor-cancel').click()
  await confirm.getByTestId('dashboard-editor-confirm-ok').click()
  await expect(editor(page)).toHaveCount(0)
  await expect(page.getByTestId('dashboard-grid').getByRole('heading', { level: 2, name: 'Today' })).toBeVisible()

  await page.getByTestId('dashboard-edit').click()
  await page.getByTestId('dashboard-editor-more').click()
  await page.getByTestId('dashboard-editor-reset').click()
  await expect(confirm.getByRole('heading', { name: 'Reset the dashboard to the default?' })).toBeVisible()
  await confirm.getByTestId('dashboard-editor-confirm-ok').click()
  await expect(editor(page)).toHaveCount(0)
  const grid = page.getByTestId('dashboard-grid')
  // TES-817: a project nobody arranged shows the template of its purpose; the demo looks like a website.
  await expect(grid).toHaveAttribute('data-layout', 'sections')
  await expect(grid.getByRole('heading', { level: 2, name: 'Team', exact: true })).toBeVisible()
  await expect(grid.locator('[data-widget="recently-edited"]').first()).toBeVisible()
  await expect(grid.getByRole('heading', { name: 'Team note' })).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(0)
}))

test('Start from a template: the suggested one, a dry run that says what changes, Replace; Copy as code while in code', async ({ page }) => keepingDefinition(async (api) => {
  await page.goto(DASHBOARD)
  await page.getByTestId('dashboard-edit').click()
  await page.getByTestId('dashboard-editor-templates').click()
  const gallery = page.getByTestId('dashboard-templates')
  await expect(gallery.getByRole('heading', { name: 'Start from a template' })).toBeVisible()
  const website = gallery.getByTestId('dashboard-template-website')
  await expect(website.getByTestId('dashboard-template-suggested')).toBeVisible()
  await expect(gallery).toContainText('looks like a website')
  await expect(website.getByTestId('dashboard-template-preview')).toContainText('Content at a glance')
  // Workspace: the dry run's change list in the confirmation; Cancel saves nothing, Replace saves.
  const workspace = gallery.getByTestId('dashboard-template-workspace')
  await workspace.getByTestId('dashboard-template-replace').click()
  const confirm = page.getByTestId('dashboard-template-confirm')
  await expect(confirm).toContainText(/Adds \d+ widgets?, removes \d+ widgets?/)
  await expect(confirm).not.toContainText('unsaved changes') // said only when the editor has some
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  expect((await (await api.get(DEF)).json()).definition.tabs[0].sections.map((s: { title?: string }) => s.title)).toContain('Blog')
  await workspace.getByTestId('dashboard-template-replace').click()
  await confirm.getByTestId('dashboard-template-apply').click()
  await expect(gallery).toHaveCount(0)
  await expect(editor(page)).toHaveCount(0)
  const grid = page.getByTestId('dashboard-grid')
  await expect(grid.getByRole('heading', { level: 2, name: 'Work', exact: true })).toBeVisible()
  await expect(grid.getByRole('heading', { level: 2, name: 'Your pages' })).toBeVisible()
  const saved = (await (await api.get(DEF)).json()).definition
  // The template replaced the open tab only.
  expect(saved.tabs.map((t: { key: string }) => t.key)).toEqual(['overview', 'site-health'])
  expect(saved.tabs[0].sections.map((s: { title?: string }) => s.title)).toEqual(['Today', 'Work', 'Team'])
  // Managed in code: the gallery copies a template as code instead of applying it.
  expect((await api.put(OWNER, { data: { owner: 'code' } })).ok()).toBeTruthy()
  await page.reload()
  await page.getByTestId('dashboard-owner-chip').click()
  await page.getByTestId('dashboard-owner-templates').click()
  await expect(gallery.getByTestId('dashboard-template-replace')).toHaveCount(0)
  await expect(gallery.getByTestId('dashboard-template-code').first()).toBeEnabled()
  const code = await api.get(`/v1/dashboards/project/${PID}/templates/website/code`)
  expect(await code.text()).toContain('defineDashboard')
}))

test('tabs: add a tab with a name and roles, save; its widgets are the new tab\'s', async ({ page }) => keepingDefinition(async (api) => {
  await page.goto(DASHBOARD)
  await page.getByTestId('dashboard-edit').click()
  await expect(editor(page)).toBeVisible()
  await expect(page.getByTestId('dashboard-editor-tab-who')).toHaveText('Shown to: Everyone')
  await page.getByTestId('dashboard-editor-tab-site-health').click()
  await expect(page.getByTestId('dashboard-editor-tab-who')).toHaveText('Shown to: Developers')
  // Add tab: the dialog asks for the name and who sees it; Enter applies.
  await page.getByTestId('dashboard-editor-add-tab').click()
  const dialog = page.getByTestId('dashboard-tab-dialog')
  await expect(page.getByTestId('dashboard-tab-title')).toBeFocused()
  await page.getByTestId('dashboard-tab-title').fill('')
  await page.getByTestId('dashboard-tab-apply').click()
  await expect(dialog).toContainText('needs a name')
  await page.getByTestId('dashboard-tab-title').fill('Marketing')
  await page.getByTestId('dashboard-tab-some').click()
  await page.getByTestId('dashboard-tab-role-editor').click()
  await page.getByTestId('dashboard-tab-apply').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('dashboard-editor-tab-who')).toHaveText('Shown to: Editors')
  await expect(editor(page).locator('[data-edit-section]')).toHaveCount(1)
  const section = editor(page).locator('[data-edit-section]').first()
  await section.getByTestId('dashboard-editor-add').click()
  await page.getByTestId('dashboard-catalog-comments-for-you').click()
  await page.getByTestId('dashboard-editor-save').click()
  await expect(editor(page)).toHaveCount(0)
  const tabs = page.getByTestId('dashboard-tabs')
  await expect(tabs.getByRole('tab')).toHaveText(['Overview', 'Site health', 'Marketing'])
  const stored = (await (await api.get(DEF)).json()).definition
  expect(stored.tabs.map((t: { title: string; roles?: string[] }) => [t.title, t.roles ?? []])).toEqual([['Overview', []], ['Site health', ['developer']], ['Marketing', ['editor']]])
  expect(stored.tabs[2].sections[0].widgets.map((w: { widget: string }) => w.widget)).toEqual(['comments-for-you'])
}))

test('an editor sees no Edit dashboard and cannot write the definition', async ({ browser }) => {
  const mira = await signIn(browser, 'mira@example.com')
  try {
    await mira.goto(DASHBOARD)
    await expect(mira.getByTestId('dashboard-recent')).toBeVisible()
    await expect(mira.getByTestId('dashboard-edit')).toHaveCount(0)
    const { csrfToken } = await (await mira.request.get('/v1/auth/me')).json()
    const r = await mira.request.put(DEF, { data: { sections: [{ widgets: [{ widget: 'text', width: 6, settings: { text: 'x' } }] }] }, headers: { 'x-csrf-token': csrfToken } })
    expect(r.status()).toBe(403)
    expect((await r.json()).error.code).not.toBe('csrf')
  } finally { await mira.context().close() }
})

async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: 'demo' } })
  expect(r.ok(), `sign in as ${email}`).toBeTruthy()
  return ctx.newPage()
}
