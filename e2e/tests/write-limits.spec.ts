// Limits on changes (write scopes): an admin sets one on a role in plain words, and its member sees what is read-only and why.
import { test, expect, uid, seeded, studio, PID } from '../support/fixtures.ts'
import type { APIRequestContext, Browser } from '@playwright/test'

/** Invites a new member with the role and signs them in (fresh context). */
async function member(api: APIRequestContext, browser: Browser, roleId: string) {
  const inv = await api.post(`/v1/projects/${PID}/invitations`, { data: { email: `${uid('limited-')}@example.com`, roleId } })
  expect(inv.status(), await inv.text()).toBe(201)
  const ticket = new URLSearchParams(new URL((await inv.json()).inviteUrl).hash.slice(1)).get('ticket')!
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [{ origin: new URL(seeded.url).origin, localStorage: [{ name: 'separe.e2e.noWelcome', value: '1' }] }] } })
  const accepted = await ctx.request.post('/v1/auth/accept-invite', { data: { ticket, name: 'Limited Editor', password: 'limited-password-1' } })
  expect(accepted.status(), await accepted.text()).toBeLessThan(300)
  return ctx
}
const EDITOR = ['content:read', 'content:write', 'content:publish']

test('a role limited to one website: set in the form, then outside documents are read-only with the reason', async ({ page, api, browser }) => {
  const name = uid('Journal only ')
  await page.goto(studio('/settings/members/roles'))
  await page.getByRole('button', { name: 'New role' }).click()
  await page.getByLabel('Name').first().fill(name)
  const limit = page.getByTestId('write-limit')
  await limit.getByLabel('Only some documents').click()

  // A wrong filter says so in the form.
  await page.getByTestId('write-limit-kind').click()
  await page.getByRole('option', { name: 'Custom filter' }).click()
  await page.getByTestId('write-limit-filter').fill('author->name == "Mira"')
  await expect(page.getByTestId('write-limit-error')).toBeVisible()

  // One website needs no filter language, and the form says what it means.
  await page.getByTestId('write-limit-kind').click()
  await page.getByRole('option', { name: 'They belong to one website' }).click()
  await limit.getByRole('combobox', { name: 'Website' }).click()
  await page.getByRole('option', { name: 'Separe Journal' }).click()
  await expect(page.getByTestId('write-limit-meaning')).toContainText('Website is only Separe Journal')
  await expect(page.getByTestId('write-limit-count')).toContainText(/\d+ of \d+/)
  await page.getByRole('button', { name: 'Create role' }).click()
  await expect(page.locator(`[data-role="${name}"]`).getByTestId('role-limit')).toContainText('Separe Journal')

  const role = (await (await api.get(`/v1/projects/${PID}/roles`)).json()).roles.find((r: { name: string }) => r.name === name)
  expect(role.writeScope).toEqual({ filter: '_sites[0] == "blog" && count(_sites) == 1', fields: null })
  // The form starts a new role with some permissions; this member needs to write.
  expect((await api.patch(`/v1/projects/${PID}/roles/${role.id}`, { data: { permissions: EDITOR } })).status()).toBe(200)

  const ctx = await member(api, browser, role.id)
  const p = await ctx.newPage()
  await p.goto(studio('/content/post/hello-world'))
  await expect(p.getByText('You can change documents where Website is only Separe Journal.', { exact: false })).toBeVisible()
  await expect(p.locator('textarea').first()).not.toBeEditable()
  await p.goto(studio('/content/post/how-we-review-posts'))
  await expect(p.locator('textarea').first()).toBeEditable()
  await ctx.close()
})

test('a role limited to two fields: only they can be edited, and Publish says what keeps it off', async ({ api, browser }) => {
  const id = uid('limit-')
  const write = (body: unknown) => api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [body] } })
  expect((await write({ create: { _id: `drafts.${id}`, _type: 'post', title: 'A changed title', excerpt: 'Short' } })).status()).toBe(200)
  const made = await api.post(`/v1/projects/${PID}/roles`, { data: { name: uid('Search only '), permissions: EDITOR, writeScope: { filter: null, fields: ['excerpt', 'seo'] } } })
  expect(made.status(), await made.text()).toBe(201)
  const ctx = await member(api, browser, (await made.json()).role.id)
  const p = await ctx.newPage()
  await p.goto(studio(`/content/post/${id}`))
  await expect(p.getByText('You can change only the fields Excerpt and SEO.', { exact: false })).toBeVisible()
  await expect(p.locator('textarea').first()).not.toBeEditable()
  await expect(p.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled()
  await ctx.close()
  await write({ delete: { id: `drafts.${id}` } })
})

test('the Share image tab keeps to a limit: a picture only where the SEO field may be changed, no redraw outside', async ({ api, browser }) => {
  const role = async (writeScope: unknown) => {
    const made = await api.post(`/v1/projects/${PID}/roles`, { data: { name: uid('Pictures '), permissions: EDITOR, writeScope } })
    expect(made.status(), await made.text()).toBe(201)
    return (await made.json()).role.id as string
  }
  const open = async (roleId: string) => {
    const ctx = await member(api, browser, roleId)
    const p = await ctx.newPage()
    await p.goto(studio('/content/post/hello-world'))
    await p.getByRole('tab', { name: 'Share image' }).click()
    const view = p.getByTestId('og-view')
    await expect(view.getByTestId('og-picture')).toBeVisible()
    await view.getByRole('radio', { name: 'Own picture' }).click()
    return { ctx, view }
  }
  const excerpt = await open(await role({ filter: null, fields: ['excerpt'] }))
  await expect(excerpt.view.getByTestId('og-picture')).toContainText('You cannot change the field “SEO” of this document')
  await expect(excerpt.view.getByRole('button', { name: 'Choose the share picture' })).toBeDisabled()
  await expect(excerpt.view.getByRole('button', { name: 'Redraw', exact: true })).toBeVisible()
  await excerpt.ctx.close()

  const seo = await open(await role({ filter: null, fields: ['seo'] }))
  await expect(seo.view.getByRole('button', { name: 'Choose the share picture' })).toBeEnabled()
  await seo.ctx.close()

  const journal = await open(await role({ filter: '_sites[0] == "blog" && count(_sites) == 1', fields: null }))
  await expect(journal.view.getByRole('button', { name: 'Choose the share picture' })).toBeDisabled()
  await expect(journal.view.getByRole('button', { name: 'Redraw', exact: true })).toHaveCount(0)
  await journal.ctx.close()
})
