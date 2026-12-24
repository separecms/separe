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
  await page.getByTestId('write-limit-more').click()
  await limit.getByLabel('Only documents that match').click()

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
  expect(role.writeScope).toEqual({ filter: '_sites[0] == "blog" && count(_sites) == 1', fields: null, locales: null })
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

test('a translator: the role is one tick and a language; the editor opens in it, English is read-only and says why', async ({ page, api, browser }) => {
  const name = uid('German only '), id = uid('translated-')
  const mutate = (body: unknown) => api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [body] } })
  expect((await mutate({ create: { _id: id, _type: 'author', name: 'Ada Example', slug: { current: id }, role: 'Writer', bio: { en: 'She writes.' } } })).status()).toBe(200)
  await page.goto(studio('/settings/members/roles'))
  await page.getByRole('button', { name: 'New role' }).click()
  await page.getByLabel('Name').first().fill(name)
  const limit = page.getByTestId('write-limit')
  await limit.getByLabel('Only these languages').click()
  await page.getByRole('button', { name: 'Create role' }).click()
  await expect(page.getByText('Pick at least one language', { exact: false })).toBeVisible() // never saved as "no limit"
  await limit.getByLabel('German').click()
  await expect(page.getByTestId('write-limit-meaning')).toContainText('only content in German')
  await page.getByRole('button', { name: 'Create role' }).click()
  await expect(page.locator(`[data-role="${name}"]`).getByTestId('role-limit')).toContainText('German')
  const role = (await (await api.get(`/v1/projects/${PID}/roles`)).json()).roles.find((r: { name: string }) => r.name === name)
  expect(role.writeScope).toEqual({ filter: null, fields: null, locales: ['de'] })
  expect((await api.patch(`/v1/projects/${PID}/roles/${role.id}`, { data: { permissions: EDITOR } })).status()).toBe(200)

  const ctx = await member(api, browser, role.id)
  const p = await ctx.newPage()
  await p.goto(studio(`/content/author/${id}`))
  await expect(p.getByTestId('editor-write-limit')).toContainText('You can change only content in German.')
  await expect(p.getByRole('combobox', { name: 'Editing locale' })).toContainText('de')
  const bio = p.locator('[data-path="bio"] textarea')
  await expect(p.locator('[data-path="name"] input')).not.toBeEditable()
  await expect(bio).toBeEditable()
  await bio.fill('Sie schreibt.')
  await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents?.[0]?.bio).toEqual({ en: 'She writes.', de: 'Sie schreibt.' })

  // English can be read, with a way back.
  await p.getByRole('combobox', { name: 'Editing locale' }).click()
  await p.getByRole('option', { name: /English.*read-only/ }).click()
  await expect(bio).toHaveValue('She writes.')
  await expect(bio).not.toBeEditable()
  await expect(p.getByTestId('editor-write-limit')).toContainText('English is read-only.')
  await p.getByRole('button', { name: 'Open German' }).click()
  await expect(bio).toBeEditable()

  // One document per language: the English post is somebody else's, a German translation is theirs to make.
  await p.goto(studio('/content/post/how-we-review-posts'))
  await expect(p.getByTestId('editor-read-only')).toContainText('You can change only content in German')
  await ctx.close()
  await mutate({ delete: { id } })
  await mutate({ delete: { id: `drafts.${id}` } })
})

test('a person limits their own agent token, and an admin an AI agent, with the same form', async ({ page, api }) => {
  const label = uid('Limited agent ')
  await page.goto('/admin/account/connections')
  await page.getByTestId('agent-token-new').click()
  await page.getByLabel('Name', { exact: true }).fill(label)
  const limit = page.getByTestId('write-limit')
  await limit.getByLabel('Only these fields').click()
  await expect(page.getByRole('button', { name: 'Create token' })).toBeDisabled()
  await limit.getByLabel('Add a field by name').fill('excerpt')
  await limit.getByLabel('Add a field by name').press('Enter')
  await page.getByRole('button', { name: 'Create token' }).click()
  await page.getByLabel('Your password').fill(seeded.admin!.password) // an instance admin confirms a token for every project
  await page.getByRole('dialog', { name: 'Create this instance-wide agent token?' }).getByRole('button', { name: 'Create token' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  const row = page.getByTestId('personal-tokens').getByRole('listitem').filter({ hasText: label })
  await expect(row.getByTestId('personal-token-limit')).toHaveText('Changes only the field excerpt')
  const token = (await (await api.get('/v1/auth/agent-access')).json()).tokens.find((t: { label: string }) => t.label === label)
  expect(token.writeScope).toEqual({ filter: null, fields: ['excerpt'], locales: null })
  expect((await api.delete(`/v1/auth/agent-tokens/${token.id}`)).status()).toBeLessThan(300)

  // The demo's SEO reviewer has a limit: the form shows it, and nobody is behind an agent, so "own documents" is not offered.
  await page.goto(studio('/settings/ai/agents/seo-reviewer'))
  await expect(page.getByTestId('agent-may-do')).toContainText('changes only the fields Excerpt and SEO')
  await page.getByTestId('agent-advanced-toggle').click()
  const agent = page.getByTestId('agent-write-limit')
  await expect(agent.getByLabel('Only these fields')).toBeChecked()
  await expect(agent.getByLabel('Only own documents')).toHaveCount(0)
  await expect(agent.getByTestId('write-limit-meaning')).toContainText('It can change only the fields Excerpt and SEO.')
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
