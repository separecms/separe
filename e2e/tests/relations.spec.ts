// TES-911: the relation map in the Studio: a small dataset opens with its documents, by type and as a list, a point
// chosen with the keyboard and opened, around one document from the editor, filters, what stands out, and the states
// (nothing yet, a document that is not here). And the type builder's Relation with its other side.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid, sidebarTool } from '../support/fixtures.ts'

const ref = (id: string) => ({ _type: 'reference', _ref: id })
async function project(api: APIRequestContext, withContent = true) {
  const created = await api.post('/v1/projects', { data: { name: uid('Relations ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const deploy = await api.put(`/v1/projects/${PID}/schema`, { data: { schema: { types: [
    { name: 'author', type: 'document', title: 'Author', fields: [{ name: 'title', type: 'string', title: 'Name' }] },
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'author', type: 'reference', title: 'Written by', to: [{ type: 'author' }], weak: true }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  if (withContent) {
    const r = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [
      { create: { _id: 'ada', _type: 'author', title: 'Ada' } }, { create: { _id: 'grace', _type: 'author', title: 'Grace' } },
      { create: { _id: 'one', _type: 'post', title: 'First post', author: ref('ada') } }, { create: { _id: 'two', _type: 'post', title: 'Second post', author: ref('ada') } },
      { create: { _id: 'three', _type: 'post', title: 'Third post', author: ref('gone') } }] } })
    expect(r.ok(), await r.text()).toBe(true)
  }
  return { PID, studio: (path = '') => `/admin/p/${PID}/production${path}`, cleanup: () => api.delete(`/v1/projects/${PID}?confirm=${PID}`) }
}
const map = (page: Page) => page.locator('[data-testid="relation-map"][data-settled]')
const panel = (page: Page) => page.getByTestId('relations-panel')
/** The text of a group of the panel. */
const group = (page: Page, id: string) => panel(page).getByTestId(id)

test('the relation map: documents, types, the list, the keyboard and what stands out', async ({ page, api }) => {
  const p = await project(api)
  try {
    await page.goto(p.studio('/content'))
    await (await sidebarTool(page, 'relations')).click()
    await expect(page.getByRole('heading', { name: 'Relations', exact: true })).toBeVisible()
    await expect(map(page)).toBeVisible()
    await expect(page.getByRole('application', { name: 'Map of 5 documents' })).toBeVisible()
    await expect(page.getByTestId('relations-legend')).toContainText('Post')

    // What stands out: the relation that leads nowhere, and who is linked.
    await expect(group(page, 'finding-missing')).toContainText('Third post')
    await expect(group(page, 'finding-missing')).toContainText('Written by: gone')
    await expect(group(page, 'finding-unlinked')).toContainText('Grace')
    await expect(group(page, 'finding-most-linked')).toContainText('Ada')

    // The keyboard: the first arrow chooses the most linked document, Escape clears it, Enter opens it.
    const canvas = page.getByRole('application')
    await canvas.focus()
    await page.keyboard.press('ArrowRight')
    await expect(panel(page).getByRole('heading', { name: 'Ada', exact: true })).toBeVisible()
    await expect(group(page, 'relations-in')).toContainText('First post')
    await expect(group(page, 'relations-in')).toContainText('Written by')
    await page.keyboard.press('Escape')
    await expect(panel(page).getByRole('heading', { name: 'What stands out' })).toBeVisible()

    // By type: as a list, then into one type.
    await page.getByTestId('relations-by').getByText('Types').click()
    await expect(page.getByRole('application', { name: 'Map of 2 types' })).toBeVisible()
    await page.getByTestId('relations-show').getByText('List').click()
    const table = page.getByTestId('relations-types-table')
    await expect(table).toContainText('Written by')
    await table.getByRole('row', { name: 'Post to Author' }).click()
    await expect(panel(page).getByRole('heading', { name: 'Post', exact: true })).toBeVisible()
    await page.getByTestId('relations-show-type').click()
    await expect(page.getByTestId('relations-about')).toContainText('Post')
    await expect(page.getByTestId('relations-documents')).toContainText('Second post')
    await expect(page.getByTestId('relations-documents')).not.toContainText('Grace')

    // A filter that leaves the types without relations, and back.
    await page.getByRole('button', { name: 'Show the whole project' }).click()
    await page.getByTestId('relations-types').click()
    await page.getByRole('menuitemcheckbox', { name: /Author/ }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/types=author/)
    await expect(page.getByTestId('relations-documents')).not.toContainText('First post')
  } finally { await p.cleanup() }
})

test('around one document from the editor, and the states', async ({ page, api }) => {
  const p = await project(api)
  const none = await project(api, false)
  try {
    await page.goto(p.studio('/content/author/ada'))
    await page.getByTestId('editor-panels-menu').click()
    await page.getByTestId('menu-links').click()
    await page.getByTestId('show-on-map').click()
    await expect(page.getByTestId('relations-about')).toContainText('Around')
    await expect(page.getByTestId('relations-about')).toContainText('Ada')
    await expect(page.getByRole('application', { name: 'Map of 3 documents' })).toBeVisible()
    await group(page, 'relations-in').getByRole('button', { name: /First post/ }).click()
    await expect(panel(page).getByRole('heading', { name: 'First post' })).toBeVisible()
    await page.getByRole('application').focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/content\/post\/one/)

    await page.goto(p.studio('/relations?doc=not-here'))
    await expect(page.getByText('This document is not here')).toBeVisible()
    await page.goto(none.studio('/relations'))
    await expect(page.getByText('No documents yet')).toBeVisible()
  } finally { await p.cleanup(); await none.cleanup() }
})

test('the type builder: one Relation, with several documents and the other side as settings', async ({ page, api }) => {
  const p = await project(api)
  try {
    await page.goto(p.studio('/schema/post'))
    await page.getByTestId('edit-fields').click()
    const builder = page.getByTestId('type-builder')
    await builder.getByRole('button', { name: 'Add field', exact: true }).click()
    const palette = page.getByTestId('field-palette')
    await palette.getByRole('textbox', { name: 'Search field kinds' }).fill('list of references')
    await expect(palette.locator('button[data-kind=reference]')).toContainText('Relation')
    await expect(palette.locator('button[data-kind=references]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await builder.locator('[data-testid=builder-field][data-field=author]').getByRole('button', { name: /Open settings$/ }).click()
    const settings = page.getByTestId('field-settings')
    await settings.getByRole('switch', { name: /Show on the other side/ }).click()
    await expect(settings.getByLabel('Title there')).toHaveValue('Posts')
    await page.getByTestId('builder-save').click()
    await page.getByRole('dialog', { name: 'Review schema changes' }).getByRole('button', { name: /^Save/ }).click()
    await expect(page.getByTestId('builder-changes')).toHaveCount(0)
    const schema = await (await api.get(`/v1/projects/${p.PID}/schema`)).json()
    expect(JSON.stringify(schema)).toContain('"inverse":{"name":"posts","title":"Posts"}')
  } finally { await p.cleanup() }
})
