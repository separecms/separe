// TES-763: knowledge bases (the knowledge module), desktop. The demo's base: the outline as a tree, the changed-source
// badge and its filter, an entry opened in the normal editor. A project of its own: the empty state, a base created in
// the dialog, a new entry written in the editor and listed in the outline, a source edit that turns the entry stale,
// and the module switched off and on for the project.
import { type APIRequestContext } from '@playwright/test'
import { test, expect, uid, PID } from '../support/fixtures.ts'

test('knowledge: the demo base shows its outline, a changed source and opens an entry in the editor', async ({ page }) => {
  await page.goto(`/admin/p/${PID}/production/knowledge`)
  const outline = page.getByTestId('knowledge-outline')
  await expect(page.getByRole('heading', { name: 'Editorial knowledge' })).toBeVisible()
  await expect(outline.getByTestId('knowledge-entry')).toHaveCount(6)
  await expect(outline.locator('[data-path="writing/numbers"]')).toContainText('Numbers, dates and units')
  const stale = outline.locator('[data-stale]')
  await expect(stale).toHaveCount(1)
  await expect(stale).toHaveAttribute('data-path', 'images/alt-text')
  await expect(stale.getByTestId('knowledge-stale')).toHaveText('Source changed')

  // Only the entries with changed sources, then a filter that finds nothing.
  await page.getByTestId('knowledge-stale-only').click()
  await expect(outline.getByTestId('knowledge-entry')).toHaveCount(1)
  await page.getByTestId('knowledge-stale-only').click()
  await page.getByRole('textbox', { name: 'Filter the outline' }).fill('nothing like this')
  await expect(page.getByTestId('knowledge-outline')).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Filter the outline' }).fill('tone')
  await expect(outline.getByTestId('knowledge-entry')).toHaveCount(1)

  // An entry opens in the normal editor (a page tree type).
  await outline.getByRole('link', { name: 'Voice and tone' }).click()
  await expect(page).toHaveURL(/\/content\/knowledgeEntry\/knowledge-voice$/)
  await expect(page.getByText('Friendly, concise and specific', { exact: false }).first()).toBeVisible()
})

async function project(api: APIRequestContext) {
  const created = await api.post('/v1/projects', { data: { name: uid('Knowledge ') } })
  expect(created.status(), await created.text()).toBe(201)
  const id = (await created.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${id}/schema/deploy`, { data: { schema: { types: [
    { name: 'guide', type: 'document', title: 'Guide', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'body', type: 'text', title: 'Body' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const act = async (list: unknown[]) => { const r = await api.post(`/p/${id}/v1/data/actions/production`, { data: { actions: list } }); expect(r.ok(), await r.text()).toBeTruthy(); return r.json() }
  return { id, act, studio: (path = '') => `/admin/p/${id}/production${path}`, cleanup: () => api.delete(`/v1/projects/${id}?confirm=${id}`) }
}

test('knowledge: create a base, write an entry, see its source change, and the module off and on', async ({ page, api }) => {
  const p = await project(api)
  try {
    await p.act([
      { actionType: 'sanity.action.document.create', publishedId: 'returns', attributes: { _type: 'guide', title: 'Returns', body: 'Customers return parcels within 30 days.' } },
      { actionType: 'sanity.action.document.publish', publishedId: 'returns' },
    ])
    // No base yet: the empty state offers one; the dialog creates it.
    await page.goto(p.studio('/knowledge'))
    await expect(page.getByTestId('knowledge-empty')).toBeVisible()
    await page.getByTestId('knowledge-create').click()
    const dialog = page.getByTestId('knowledge-bases-dialog')
    await dialog.getByTestId('knowledge-base-name').fill('Support')
    await dialog.getByTestId('knowledge-base-purpose').fill('Answer customer questions about returns.')
    await dialog.getByTestId('knowledge-add-source').click()
    await dialog.getByTestId('knowledge-source-filter').fill('_type == "guide"')
    await dialog.getByTestId('knowledge-save').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Support' })).toBeVisible()
    await expect(page.getByTestId('knowledge-no-entries')).toBeVisible()
    const view = await (await api.get(`/v1/projects/${p.id}/knowledge`)).json()
    expect(view.bases).toMatchObject([{ id: 'support', name: 'Support', dataset: 'production', sources: [{ dataset: 'production', filter: '_type == "guide"' }] }])

    // New entry: a draft of the built-in type opens in the editor.
    await page.getByTestId('knowledge-new-entry').click()
    await expect(page).toHaveURL(/\/content\/knowledgeEntry\/[^/]+$/)
    const entryId = decodeURIComponent(page.url().split('/').pop()!)
    // Cite the source by its current revision (an agent or the builder does this; the editor shows the field).
    const rev = (await (await api.get(`/p/${p.id}/v1/passages/production/returns`)).json()).rev as string
    await p.act([{ actionType: 'sanity.action.document.edit', publishedId: entryId, patch: { set: {
      title: 'Returns policy', slug: { _type: 'slug', current: 'returns' }, summary: 'Thirty days to return a parcel.',
      citations: [{ _key: 'c1', _type: 'knowledgeCitation', document: 'returns', revision: rev }],
    } } }])
    await page.goto(p.studio('/knowledge'))
    const row = page.getByTestId('knowledge-outline').locator('[data-path="returns"]')
    await expect(row).toContainText('Returns policy')
    await expect(row).toContainText('Thirty days to return a parcel.')
    await expect(row.getByTestId('knowledge-stale')).toHaveCount(0)

    // The source changes after the entry cited it: the badge appears.
    await p.act([
      { actionType: 'sanity.action.document.edit', publishedId: 'returns', patch: { set: { body: 'Customers return parcels within 14 days.' } } },
      { actionType: 'sanity.action.document.publish', publishedId: 'returns' },
    ])
    await page.reload()
    await expect(row.getByTestId('knowledge-stale')).toBeVisible()

    // The module off for the project: no screen, no route, no nav item; on again, the base is back.
    const set = async (on: boolean) => expect((await api.patch(`/v1/projects/${p.id}/modules`, { data: { modules: { knowledge: on } } })).status()).toBe(200)
    await set(false)
    await page.goto(p.studio('/knowledge'))
    await expect(page.getByTestId('knowledge-page')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Knowledge', exact: true })).toHaveCount(0)
    const off = await api.get(`/v1/projects/${p.id}/knowledge`)
    expect([off.status(), (await off.json()).error.code]).toEqual([404, 'module_disabled'])
    await set(true)
    await page.goto(p.studio('/knowledge'))
    await expect(page.getByRole('heading', { name: 'Support' })).toBeVisible()
  } finally { await p.cleanup() }
})
