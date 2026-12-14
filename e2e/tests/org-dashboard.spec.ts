// TES-817 (K3): the organization dashboard as a definition. In an organization of its own (built through the
// superadmin API, so parallel specs never meet), its administrator opens Edit dashboard on the home: the tiles show
// their widgets live; Add tab for Members with a Text note, saved as { tabs } with roles ["member"]. A member sees the
// tab and the note but no Edit dashboard; a developer sees no tab bar and cannot write the definition.
// Templates of the organization: the administrator saves the dashboard as a template (⋯ › Save as template), the
// gallery lists it with the Saved badge, and the bin deletes it. Desktop.
import { test, expect, uid, seeded, adminApi } from '../support/fixtures.ts'
import type { APIRequestContext, Browser } from '@playwright/test'

const PASSWORD = 'org-dashboard-e2e-password-1'

async function ok<T = unknown>(res: Awaited<ReturnType<APIRequestContext['post']>>, status = 0): Promise<T> {
  if (status) expect(res.status(), await res.text()).toBe(status)
  else expect(res.ok(), await res.text()).toBe(true)
  return (res.status() === 204 ? null : await res.json()) as T
}

async function newUser(api: APIRequestContext, name: string) {
  const email = `${uid('orgdash-')}@example.com`
  await ok(await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } }), 201)
  return email
}

async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  await ok(await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } }))
  return ctx.newPage()
}

/** An organization with its own administrator, a member and a developer (the superadmin's API builds it). */
async function newOrg() {
  const su = await adminApi()
  const name = uid('Dash Org ')
  const owner = await newUser(su, 'Dash Owner')
  const member = await newUser(su, 'Dash Member')
  const developer = await newUser(su, 'Dash Developer')
  const r = await ok<{ organization: { id: string } }>(await su.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), administratorEmail: owner } }), 201)
  const oid = r.organization.id
  for (const [email, role] of [[member, 'member'], [developer, 'developer']] as const) await ok(await su.post(`/v1/organizations/${oid}/members`, { data: { currentPassword: seeded.admin!.password, email, role } }), 201)
  await su.dispose()
  return { oid, owner, member, developer }
}

test('an organization administrator arranges the home: live tiles, a tab for members with a note; members see it, developers do not', async ({ browser }) => {
  const o = await newOrg()
  const page = await signIn(browser, o.owner)
  try {
    await page.goto(`/admin/organizations/${o.oid}`)
    await page.getByTestId('dashboard-edit').click()
    const editor = page.getByTestId('dashboard-editor')
    await expect(editor).toBeVisible()
    // Live previews: the tiles draw their widgets (the Projects card of this organization).
    await expect(editor.getByTestId('dashboard-editor-preview').first()).toBeVisible()
    await expect(editor.getByTestId('dashboard-editor-preview').first()).toContainText('Projects')
    // Add tab: for Members only.
    await page.getByTestId('dashboard-editor-add-tab').click()
    await page.getByTestId('dashboard-tab-title').fill('Team')
    await page.getByTestId('dashboard-tab-some').click()
    await expect(page.getByTestId('dashboard-tab-role-administrator')).toHaveCount(0) // administrators see every tab
    await page.getByTestId('dashboard-tab-role-member').click()
    await page.getByTestId('dashboard-tab-apply').click()
    await expect(page.getByTestId('dashboard-editor-tab-who')).toHaveText('Shown to: Members')
    await editor.locator('[data-edit-section]').first().getByTestId('dashboard-editor-add').click()
    await page.getByTestId('dashboard-catalog').getByTestId('dashboard-catalog-text').click()
    const settings = page.getByTestId('dashboard-widget-settings')
    await settings.getByRole('textbox', { name: /^Text/ }).fill('**Friday:** the client review.')
    await settings.getByTestId('dashboard-widget-settings-apply').click()
    await expect(editor.getByTestId('dashboard-editor-preview').first()).toContainText('the client review')
    await page.getByTestId('dashboard-editor-save').click()
    await expect(editor).toHaveCount(0)
    await expect(page.getByTestId('dashboard-tabs').getByRole('tab')).toHaveText(['Overview', 'Team'])
    const stored = await ok<{ definition: { tabs: { title: string; roles?: string[] }[] } }>(await page.request.get(`/v1/dashboards/organization/${o.oid}/definition`))
    expect(stored.definition.tabs.map((t) => [t.title, t.roles ?? []])).toEqual([['Overview', []], ['Team', ['member']]])
  } finally { await page.context().close() }

  const member = await signIn(browser, o.member)
  try {
    await member.goto(`/admin/organizations/${o.oid}`)
    await member.getByTestId('dashboard-tabs').getByRole('tab', { name: 'Team' }).click()
    await expect(member).toHaveURL(/\?tab=/)
    await expect(member.getByTestId('org-dashboard')).toContainText('the client review')
    await expect(member.getByTestId('dashboard-edit')).toHaveCount(0)
  } finally { await member.context().close() }

  const developer = await signIn(browser, o.developer)
  try {
    await developer.goto(`/admin/organizations/${o.oid}`)
    await expect(developer.getByTestId('org-dashboard')).toBeVisible()
    await expect(developer.getByTestId('dashboard-tabs')).toHaveCount(0)
    const { csrfToken } = await (await developer.request.get('/v1/auth/me')).json()
    const r = await developer.request.put(`/v1/dashboards/organization/${o.oid}/definition`, { data: { sections: [{ widgets: [{ widget: 'projects', width: 12 }] }] }, headers: { 'x-csrf-token': csrfToken } })
    expect(r.status()).toBe(403)
  } finally { await developer.context().close() }
})

test('templates of the organization: Save as template, Saved in the gallery, delete', async ({ browser }) => {
  const o = await newOrg()
  const page = await signIn(browser, o.owner)
  try {
    // A stored dashboard to save.
    const { csrfToken } = await (await page.request.get('/v1/auth/me')).json()
    await ok(await page.request.put(`/v1/dashboards/organization/${o.oid}/definition`, { data: { sections: [{ title: 'Clients', widgets: [{ widget: 'projects', width: 12 }, { widget: 'text', width: 12, settings: { text: 'Agency house rules' } }] }] }, headers: { 'x-csrf-token': csrfToken } }))
    await page.goto(`/admin/organizations/${o.oid}`)
    await page.getByTestId('dashboard-edit').click()
    await page.getByTestId('dashboard-editor-more').click()
    await page.getByTestId('dashboard-editor-save-template').click()
    const dialog = page.getByTestId('dashboard-save-template')
    await page.getByTestId('dashboard-save-template-title').fill('')
    await page.getByTestId('dashboard-save-template-ok').click()
    await expect(dialog).toContainText('Give the template a name.')
    await page.getByTestId('dashboard-save-template-title').fill('Agency home')
    await page.getByTestId('dashboard-save-template-ok').click()
    await expect(dialog).toHaveCount(0)
    // The gallery: Default and the saved one, with its badge and a bin.
    await page.getByTestId('dashboard-editor-templates').click()
    const gallery = page.getByTestId('dashboard-templates')
    const saved = gallery.getByTestId('dashboard-template-agency-home')
    await expect(saved.getByTestId('dashboard-template-saved')).toBeVisible()
    await expect(saved.getByTestId('dashboard-template-preview')).toContainText('Clients')
    await expect(saved.getByTestId('dashboard-template-replace')).toBeVisible()
    await saved.getByTestId('dashboard-template-delete').click()
    await page.getByTestId('dashboard-template-delete-ok').click()
    await expect(saved).toHaveCount(0)
    await expect(gallery.getByTestId('dashboard-templates-save-hint')).toBeVisible()
    await expect(gallery.getByTestId('dashboard-template-default')).toBeVisible()
  } finally { await page.context().close() }
})
