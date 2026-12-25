// TT, TES-517 C13: Export from the editor's document menu (the export archive with a selection), Import in another
// project (Content header button → plan → Import → summary with links). Runs at desktop width and at 375 px (no
// horizontal scroll in the dialog).
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

const SCHEMA = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] }

async function newProject(api: APIRequestContext, name: string) {
  const res = await api.post('/v1/projects', { data: { name: uid(name) } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  return pid
}

test('export a document with its image from the editor, import it into another project', async ({ page, api }) => {
  const src = await newProject(api, 'Items source ')
  const dst = await newProject(api, 'Items target ')
  const up = await api.post(`/p/${src}/v1/assets/images/production?filename=cover.png`, { data: png(40, 30), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  const asset = (await up.json()).document as { _id: string }
  expect((await api.patch(`/p/${src}/v1/assets/production/${asset._id}`, { data: { altText: 'The cover' } })).ok()).toBeTruthy()
  const act = await api.post(`/p/${src}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'moved-post', attributes: { _type: 'post', title: 'Moving house', cover: { _type: 'image', asset: { _type: 'reference', _ref: asset._id } } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'moved-post' },
  ] } })
  expect(act.ok(), await act.text()).toBeTruthy()

  // Export from the editor's document menu.
  await page.goto(`/admin/p/${src}/production/content/post/moved-post`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.getByTestId('editor-panels-menu').click()
  await page.getByTestId('export-archive').click()
  const exportDialog = page.getByTestId('items-export-dialog')
  await expect(exportDialog).toBeVisible()
  await expect(exportDialog.getByRole('heading')).toContainText('Moving house')
  const [download] = await Promise.all([page.waitForEvent('download'), exportDialog.getByTestId('items-export-download').click()])
  expect(download.suggestedFilename()).toMatch(/-production-.*\.tar\.gz$/)
  const file = await download.path()
  await expect(exportDialog).toBeHidden()

  // Import in the other project from the Content header.
  await page.goto(`/admin/p/${dst}/production/content`)
  await page.getByTestId('content-import-archive').click()
  const dialog = page.getByTestId('items-import-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('items-import-input').setInputFiles(file!)
  await expect(dialog.getByTestId('items-plan')).toBeVisible()
  await expect(dialog.getByTestId('items-plan-row')).toHaveCount(2)
  await expect(dialog.getByTestId('items-plan')).toContainText('2 new')
  await expect(dialog.getByTestId('items-plan')).not.toContainText('alt text') // the image's alt text comes with the file
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  // Nothing is written by the plan.
  expect((await (await api.get(`/p/${dst}/v1/data/query/production?query=${encodeURIComponent('count(*)')}&perspective=raw`)).json()).result).toBe(0)

  await dialog.getByTestId('items-import-run').click()
  await expect(dialog.getByRole('heading', { name: 'Import finished' })).toBeVisible()
  await expect(dialog.getByTestId('items-plan')).toContainText('2 created')
  await expect(dialog.getByTestId('items-plan')).not.toContainText('alt text')
  const imported = await (await api.get(`/p/${dst}/v1/data/query/production?query=${encodeURIComponent('*[_id == "drafts.moved-post"][0]{title, "alt": cover.asset->altText}')}&perspective=raw`)).json()
  expect(imported.result).toEqual({ title: 'Moving house', alt: 'The cover' })
  await dialog.getByRole('link', { name: 'Moving house' }).click()
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await expect(page.getByRole('textbox', { name: /title/i }).first()).toHaveValue('Moving house')
})

test('Export from a document list selection and the media library, Import from ⌘K', async ({ page, api }) => {
  const pid = await newProject(api, 'Items surfaces ')
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=tile.png`, { data: png(20, 20), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: ['one', 'two'].map((n) => ({ actionType: 'sanity.action.document.create', publishedId: `post-${n}`, attributes: { _type: 'post', title: `Post ${n}` } })) } })
  expect(act.ok(), await act.text()).toBeTruthy()

  // Document list (TES-822: wide, a table): tick two rows → Actions → Export JSON (TES-533: the selection bar's actions).
  await page.goto(`/admin/p/${pid}/production/content/post`)
  const list = page.getByTestId('view-table')
  await expect(list.getByTestId('view-row')).toHaveCount(2)
  await list.getByTestId('view-row').first().hover()
  await list.getByRole('checkbox', { name: /Post one/ }).click()
  await list.getByRole('checkbox', { name: /Post two/ }).click()
  await expect(page.getByTestId('doc-selection-bar')).toContainText('2 selected')
  await page.getByTestId('bulk-actions').click()
  await page.getByTestId('doc-selection-export').click()
  const exportDialog = page.getByTestId('items-export-dialog')
  await expect(exportDialog.getByRole('heading')).toHaveText('Export 2 documents')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  await page.keyboard.press('Escape')
  await expect(exportDialog).toBeHidden()

  // Media library: select the file → Export in the ⋯ menu of the selection bar.
  await page.goto(`/admin/p/${pid}/production/media`)
  await page.getByRole('checkbox', { name: 'Select tile.png' }).click()
  await page.getByTestId('bulk-more').click()
  await page.getByTestId('bulk-export-archive').click()
  await expect(exportDialog.getByRole('heading')).toHaveText('Export 1 file')
  await page.keyboard.press('Escape')

  // ⌘K → Import documents opens the import dialog.
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox').fill('Import documents')
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
  await expect(page.getByTestId('items-import-dialog')).toBeVisible()
  await expect(page.getByTestId('items-import-dialog')).toContainText('Drop an export archive (.tar.gz or .ndjson) here')
})
