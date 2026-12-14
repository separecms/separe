// TES-533: bulk actions in the document list. Select documents in the desk pane beside an open document (⋯ → Select
// documents…; TES-822: a type's list alone opens wide, with the table's checkboxes), pick an
// action in the selection bar, read the dry run's summary (how many change, which are skipped and why, with links),
// run it and read the result. Publish and Move to Trash at desktop and 375 px; the full-width table's checkboxes
// (Shift-click range, select all) and Set a field on desktop. Each test works in a project of its own.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const SCHEMA = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [
  { name: 'title', type: 'string', validation: { required: true } },
  { name: 'category', type: 'string', options: { list: [{ value: 'news', title: 'News' }, { value: 'guide', title: 'Guide' }] } },
] }] }

async function project(api: APIRequestContext, docs: Record<string, unknown>[]) {
  const res = await api.post('/v1/projects', { data: { name: uid('Bulk ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const m = await api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: docs.map((d) => ({ createOrReplace: { _type: 'post', ...d } })) } })
  expect(m.ok(), await m.text()).toBeTruthy()
  return pid
}
/** The ids of the stored post versions (drafts. prefixed) matching a filter, sorted. */
async function ids(api: APIRequestContext, pid: string, filter = 'true') {
  const r = await api.post(`/p/${pid}/v1/data/query/production`, { data: { query: `*[_type == "post" && ${filter}]._id`, perspective: 'raw' } })
  expect(r.ok(), await r.text()).toBeTruthy()
  return ((await r.json()).result as string[]).sort()
}
const published = async (api: APIRequestContext, pid: string) => (await ids(api, pid)).filter((id) => !id.startsWith('drafts.'))
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('desk list: select, the dry run summary with skips, publish, then move to the Trash', async ({ page, api }) => {
  const pid = await project(api, [
    { _id: 'drafts.b1', title: 'Bulk one' },
    { _id: 'drafts.b2', title: 'Bulk two' },
    { _id: 'b3', title: 'Bulk three' }, // already published
    { _id: 'drafts.b4' }, // no title: invalid, cannot publish
  ])
  await page.goto(`/admin/p/${pid}/production/content/post/b3`) // the list in its pane beside a document
  const list = page.getByTestId('desk-list').getByTestId('doc-list')
  await expect(list.getByRole('link')).toHaveCount(4)
  await page.getByTestId('desk-list').getByTestId('list-menu').click()
  await page.getByRole('menuitem', { name: 'Select documents…' }).click()
  const bar = page.getByTestId('doc-selection-bar')
  await expect(bar).toContainText('0 selected')
  await list.getByRole('checkbox', { name: /Bulk one/ }).click()
  await bar.getByTestId('bulk-select-all').click()
  await expect(bar).toContainText('4 selected')
  expect(await overflow(page)).toBeLessThanOrEqual(1)

  // Publish: the dry run says 2 will be published and why the other 2 are skipped.
  await bar.getByTestId('bulk-actions').click()
  await page.getByTestId('bulk-publish').click()
  const dialog = page.getByTestId('bulk-dialog')
  await expect(dialog).toHaveAttribute('data-phase', 'review')
  await expect(dialog.getByTestId('bulk-ok-count')).toHaveText('2 documents')
  const skipped = dialog.getByTestId('bulk-skipped')
  await expect(skipped.locator('[data-code=already_published]')).toContainText('Bulk three')
  await expect(skipped.locator('[data-code=validation_failed]')).toContainText('Untitled')
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  expect(await published(api, pid)).toEqual(['b3'])
  await dialog.getByTestId('bulk-run').click()
  await expect(dialog).toHaveAttribute('data-phase', 'done')
  await expect(dialog.getByTestId('bulk-done-count')).toHaveText('Published 2 documents')
  await expect(dialog).toContainText('2 skipped')
  // A skipped document links to itself.
  await expect(dialog.getByTestId('bulk-skip-link').filter({ hasText: 'Bulk three' })).toHaveAttribute('href', /\/b3/)
  await dialog.getByTestId('bulk-close').click()
  await expect(bar).toBeHidden()
  expect(await published(api, pid)).toEqual(['b1', 'b2', 'b3'])

  // Move two to the Trash: the dry run, then the run.
  await page.getByTestId('desk-list').getByTestId('list-menu').click()
  await page.getByRole('menuitem', { name: 'Select documents…' }).click()
  await list.getByRole('checkbox', { name: /Bulk one/ }).click()
  await list.getByRole('checkbox', { name: /Bulk two/ }).click()
  await expect(bar).toContainText('2 selected')
  await bar.getByTestId('bulk-actions').click()
  await page.getByTestId('bulk-trash').click()
  await expect(dialog).toHaveAttribute('data-phase', 'review')
  await expect(dialog.getByTestId('bulk-ok-count')).toHaveText('2 documents')
  await expect(dialog.getByTestId('bulk-run')).toHaveText('Move to Trash 2 documents')
  await dialog.getByTestId('bulk-run').click()
  await expect(dialog.getByTestId('bulk-done-count')).toHaveText('Moved 2 documents to the Trash')
  await dialog.getByTestId('bulk-close').click()
  await expect(list.getByRole('link')).toHaveCount(2)
  expect(await ids(api, pid)).toEqual(['b3', 'drafts.b4'])
  const trash = await api.get(`/p/${pid}/v1/trash/production`)
  expect(JSON.stringify(await trash.json())).toContain('Bulk one')
})

test('full-width table: checkboxes with a Shift range and select all, then Set a field', async ({ page, api }) => {
  test.skip(test.info().project.name === 'mobile', 'The full-width database is a desktop view')
  const pid = await project(api, ['one', 'two', 'three', 'four'].map((n, i) => ({ _id: `drafts.t${i + 1}`, title: `Row ${n}` })))
  await page.goto(`/admin/p/${pid}/production/content/post`) // TES-822: a type's list opens wide
  const table = page.getByTestId('view-table')
  await expect(table.getByTestId('view-row')).toHaveCount(4)
  const box = (title: string) => table.getByRole('checkbox', { name: `Select ${title}` })
  await table.getByTestId('view-row').first().hover()
  await box('Row one').click()
  await box('Row three').click({ modifiers: ['Shift'] })
  const bar = page.getByTestId('doc-selection-bar')
  await expect(bar).toContainText('3 selected')
  await table.getByTestId('select-all').click()
  await expect(bar).toContainText('4 selected')

  await bar.getByTestId('bulk-actions').click()
  await page.getByTestId('bulk-setField').click()
  const dialog = page.getByTestId('bulk-dialog')
  await dialog.getByTestId('bulk-field').click()
  await page.getByRole('option', { name: 'Category' }).click()
  await dialog.getByTestId('bulk-value').getByText('Empty').click()
  await page.getByRole('option', { name: 'Guide' }).click()
  await dialog.getByTestId('bulk-check').click()
  await expect(dialog).toHaveAttribute('data-phase', 'review')
  await expect(dialog.getByTestId('bulk-ok-count')).toHaveText('4 documents')
  await dialog.getByTestId('bulk-run').click()
  await expect(dialog.getByTestId('bulk-done-count')).toHaveText('Changed 4 documents')
  await dialog.getByTestId('bulk-close').click()
  expect(await ids(api, pid, 'category == "guide"')).toEqual(['drafts.t1', 'drafts.t2', 'drafts.t3', 'drafts.t4'])
})

test('TES-688 publish with a note for readers: only the already published document of a type with a log gets it', async ({ page, api }) => {
  const pid = await project(api, [
    { _id: 'n1', title: 'Live story' }, { _id: 'drafts.n1', title: 'Live story, fixed' }, // published, changed
    { _id: 'drafts.n2', title: 'New story' }, // a first publish
  ])
  const logged = { types: [{ ...SCHEMA.types[0], options: { corrections: true } }] }
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: logged } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  await page.goto(`/admin/p/${pid}/production/content/post/n1`)
  await page.getByTestId('desk-list').getByTestId('list-menu').click()
  await page.getByRole('menuitem', { name: 'Select documents…' }).click()
  const bar = page.getByTestId('doc-selection-bar')
  await page.getByTestId('desk-list').getByTestId('doc-list').getByRole('checkbox', { name: /Live story/ }).click()
  await bar.getByTestId('bulk-select-all').click()
  await expect(bar).toContainText('2 selected')
  await bar.getByTestId('bulk-actions').click()
  await page.getByTestId('bulk-publish').click()
  const dialog = page.getByTestId('bulk-dialog')
  await expect(dialog).toHaveAttribute('data-phase', 'review')
  await expect(dialog.getByTestId('bulk-ok-count')).toHaveText('2 documents')
  // The note is optional and folded; opened, it says who gets it.
  const note = dialog.getByTestId('optional-note')
  await expect(note.getByRole('textbox', { name: 'What changed' })).toHaveCount(0)
  await note.getByTestId('optional-note-toggle').click()
  await expect(note.getByTestId('bulk-note-count')).toHaveText('1 document')
  await note.getByRole('radio', { name: 'Correction' }).click()
  await note.getByRole('textbox', { name: 'What changed' }).fill('An earlier version named the wrong café.')
  expect(await overflow(page)).toBeLessThanOrEqual(1)
  await dialog.getByTestId('bulk-run').click()
  await expect(dialog).toHaveAttribute('data-phase', 'done')
  await expect(dialog).toContainText('1 with a note for readers')
  const read = async (q: string) => (await (await api.post(`/p/${pid}/v1/data/query/production`, { data: { query: q, perspective: 'raw' } })).json()).result
  expect(await read('*[_id == "n1"][0].corrections[].text')).toEqual(['An earlier version named the wrong café.'])
  expect(await read('*[_id == "n2"][0].corrections')).toBeNull()
  await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
})
