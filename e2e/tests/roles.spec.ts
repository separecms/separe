// Roles: a member with a custom role scoped to one document type only sees that type in the Studio.
import { test, expect, uid, seeded, studio, PID } from '../support/fixtures.ts'
import type { APIRequestContext, Browser } from '@playwright/test'

/** Creates a custom role scoped to `category`, invites a new member with it and signs them in (fresh context). */
async function scopedMember(api: APIRequestContext, browser: Browser) {
  const role = await api.post(`/v1/projects/${PID}/roles`, {
    // Writable types are always readable; the read list caps everything else that is visible (C15).
    data: { name: uid('Category editor '), permissions: ['content:read', 'content:write', 'content:publish'], types: { read: ['category'], write: ['category'] } },
  })
  expect(role.status(), await role.text()).toBe(201)
  const roleId = (await role.json()).role.id as string
  const email = `${uid('scoped-')}@example.com`
  const inv = await api.post(`/v1/projects/${PID}/invitations`, { data: { email, roleId } })
  expect(inv.status(), await inv.text()).toBe(201)
  const ticket = new URLSearchParams(new URL((await inv.json()).inviteUrl).hash.slice(1)).get('ticket')!
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  const accepted = await ctx.request.post('/v1/auth/accept-invite', { data: { ticket, name: 'Scoped Editor', password: 'scoped-password-1' } })
  expect(accepted.status(), await accepted.text()).toBeLessThan(300)
  return ctx
}

test('custom role restricted to "category" sees only categories', async ({ api, browser }) => {
  const ctx = await scopedMember(api, browser)
  const page = await ctx.newPage()

  // Dashboard (0.67: widgets, no list of content types) opens; Recently edited shows nothing outside the scope.
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  await expect(page.getByRole('main').getByRole('link', { name: /^Hello world/ })).toHaveCount(0)

  // The categories (a taxonomy: the tree manager) show and allow creating.
  await page.goto(studio('/content/collections/category'))
  await expect(page.getByRole('tree', { name: 'Category terms' }).getByRole('treeitem', { name: /^News/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New', exact: true })).toBeVisible()
  // The post list is empty for this member, and the API agrees.
  await page.goto(studio('/content/collections/post'))
  await expect(page.getByRole('link', { name: /^Hello world/ })).toHaveCount(0)
  const q = await ctx.request.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "post"])')}&perspective=raw`)
  expect((await q.json()).result).toBe(0)
  await ctx.close()
})

// Regression (fixed in 94be4ee): the desk structure and the forms API used to ignore custom-role scopes.
test('scoped role: desk structure and the forms API hide other types', async ({ api, browser }) => {
  const ctx = await scopedMember(api, browser)
  const page = await ctx.newPage()
  await page.goto(studio('/content/collections'))
  const collections = page.getByRole('navigation', { name: 'Content collections' })
  await expect(collections.getByRole('link', { name: 'Categories' })).toBeVisible()
  await expect(collections.getByRole('link', { name: 'Blog posts' })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Content' }).getByRole('link', { name: /^Submissions/ })).toHaveCount(0)
  const forms = await ctx.request.get(`/p/${PID}/v1/forms/production/contact/submissions?pageSize=1`)
  expect([403, 404]).toContain(forms.status())
  await ctx.close()
})

// Regression (fixed on this branch): the ⌘K "Desk" group used to offer structure items of unreadable types.
test('scoped role: the ⌘K Desk group skips unreadable types', async ({ api, browser }) => {
  const ctx = await scopedMember(api, browser)
  const page = await ctx.newPage()
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox').fill('Blog post')
  await expect(palette.locator('[cmdk-item]:not([data-palette-row="helpdoc"])').filter({ hasText: /Blog post/ })).toHaveCount(0) // Help docs may mention it
  await palette.getByRole('combobox').fill('Categories')
  await expect(palette.getByRole('option', { name: /Categories/ }).first()).toBeVisible()
  await ctx.close()
})

// TES-472: screens the sidebar hides from a role say "Your role cannot open …" when reached by their URL, instead of
// the page with actions the role cannot use (Schema's Add document type) or an empty state that blames the project.
test('a scoped role reaching hidden screens by URL sees "Your role cannot open"', async ({ api, browser }) => {
  const ctx = await scopedMember(api, browser)
  const page = await ctx.newPage()
  await page.goto(studio('/schema'))
  await expect(page.getByText('Your role cannot open Schema')).toBeVisible()
  await expect(page.getByTestId('role-off')).toContainText('schema:write')
  await expect(page.getByRole('button', { name: 'Add document type' })).toHaveCount(0)
  // The demo has forms, but this role reads none of them: no Submissions screen in the sidebar, and its URL says why.
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Submissions' })).toHaveCount(0)
  await page.goto(studio('/submissions'))
  await expect(page.getByText('Your role cannot open Submissions')).toBeVisible()
  await expect(page.getByText('Collect form submissions')).toHaveCount(0)
  // TES-870: Activity uses the same state (its route's guard), with where else to look.
  await page.goto(studio('/activity'))
  await expect(page.getByText('Your role cannot open Activity')).toBeVisible()
  await expect(page.getByTestId('role-off')).toContainText('activity:read')
  await expect(page.getByTestId('role-off')).toContainText('in its History')
  await ctx.close()
})

// TES-742: a role whose writable types are an empty list writes nothing; the table says so instead of "All types".
test('a role without writable types says "Writes: No types"', async ({ api, page }) => {
  const name = uid('Read-only posts ')
  const res = await api.post(`/v1/projects/${PID}/roles`, { data: { name, permissions: ['content:read', 'content:write'], types: { read: ['post'], write: [] } } })
  expect(res.status(), await res.text()).toBe(201)
  const id = (await res.json()).role.id as string
  await page.goto(studio('/settings/members/roles'))
  const row = page.locator(`[data-testid="role-row"][data-role="${name}"]`)
  await expect(row.locator('[data-scope="Writes"]')).toHaveText('Writes:No types')
  await expect(row.locator('[data-scope="Reads"]')).toContainText('post')
  await api.delete(`/v1/projects/${PID}/roles/${id}`)
})
