// TES-982: private and public media in the Studio (desktop): the lock on tiles, rows, folders and the file page, Make
// private and Make public with the numbers and Undo, a private folder with a move into it, uploads as private, the
// Visibility filter, and publishing a post whose image is private.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid, groq, studio, PID, createDoc, openDoc, seeded } from '../support/fixtures.ts'

const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40"><rect id="r${uid()}" width="40" height="40" fill="${color}"/></svg>`
async function upload(api: APIRequestContext, name: string, query = '') {
  const res = await api.post(`/p/${PID}/v1/assets/images/production?filename=${encodeURIComponent(name)}${query}`, { data: Buffer.from(svg('#2563eb')), headers: { 'content-type': 'image/svg+xml' } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).document as { _id: string; url: string }
}
const stateOf = async (api: APIRequestContext, id: string) => (await (await api.get(`/p/${PID}/v1/assets/production/${id}`)).json()).asset.visibility as string
/** What somebody without any rights gets at the file's address. */
const asVisitor = async (url: string) => (await fetch(new URL(new URL(url).pathname, seeded.url))).status
const confirm = (page: Page) => page.getByTestId('visibility-confirm').click()
const tileOf = (page: Page, id: string) => page.locator(`[data-asset-id="${id}"]`)

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1280, height: 900 }) })

test('a selection: Make private with the page that loses it, the lock, the filter, Undo', async ({ page, api }) => {
  const tag = uid()
  const a = await upload(api, `va-${tag}.svg`), b = await upload(api, `vb-${tag}.svg`)
  await createDoc(api, 'post', { title: `Uses it ${tag}`, slug: { _type: 'slug', current: `uses-${tag}` }, author: 'ada-lovelace', _lang: 'en', _sites: ['main'], mainImage: { _type: 'image', asset: { _type: 'reference', _ref: a._id }, alt: 'A square' } }, { publish: true })
  await page.goto(studio(`/media?q=${tag}`))
  await expect(tileOf(page, a._id).getByTestId('media-private')).toHaveCount(0)
  for (const n of ['va', 'vb']) await page.getByRole('checkbox', { name: `Select ${n}-${tag}.svg` }).click()
  await page.getByTestId('bulk-more').click()
  await page.getByTestId('bulk-make-private').click()
  const dialog = page.getByTestId('visibility-dialog')
  await expect(dialog).toContainText('2 files become private.')
  await expect(dialog).toContainText('1 published document loses a file on the website')
  await expect(dialog.getByRole('link', { name: `Uses it ${tag}` })).toBeVisible()
  await confirm(page)
  await expect(page.getByText('2 files are private now')).toBeVisible()
  await expect(tileOf(page, a._id).getByTestId('media-private')).toBeVisible()
  expect(await asVisitor(a.url)).toBe(403)

  await page.goto(studio(`/media?q=${tag}&visibility=public`))
  await expect(tileOf(page, a._id)).toHaveCount(0)
  await page.goto(studio(`/media?q=${tag}&visibility=private`))
  await expect(tileOf(page, b._id)).toBeVisible()

  // One file from its page, and back with Undo.
  await page.goto(studio(`/media/${encodeURIComponent(b._id)}`))
  const card = page.getByTestId('file-visibility')
  await expect(card).toHaveAttribute('data-visibility', 'private')
  await card.getByTestId('file-make-public').click()
  await expect(dialog).toContainText('1 file becomes public.')
  await confirm(page)
  await expect(card).toHaveAttribute('data-visibility', 'public')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(card).toHaveAttribute('data-visibility', 'private')
  expect(await stateOf(api, b._id)).toBe('private')
})

test('a private folder: created private, a move into it says what changes, its subfolder follows, Make public', async ({ page, api }) => {
  const tag = uid()
  const name = `Team ${tag}`
  const f = await upload(api, `vm-${tag}.svg`)
  await page.goto(studio('/media'))
  const pane = page.getByRole('complementary', { name: 'Media folders' })
  await pane.getByTestId('folder-new').click()
  await page.getByTestId('folder-name').fill(name)
  await page.getByTestId('folder-private').click()
  await page.getByTestId('folder-save').click()
  await expect(page.getByTestId('folder-breadcrumb')).toContainText(name)
  await expect(page.getByTestId('folder-breadcrumb').getByTestId('media-private')).toBeVisible()
  const id = new URL(page.url()).searchParams.get('folder')!
  expect((await api.post(`/p/${PID}/v1/assets/production/folders`, { data: { name: `Below ${tag}`, parent: id } })).ok()).toBeTruthy()

  await page.goto(studio(`/media?q=vm-${tag}`))
  await page.getByRole('checkbox', { name: `Select vm-${tag}.svg` }).click()
  await page.getByTestId('bulk-move').click()
  const move = page.getByTestId('move-to-dialog')
  await move.getByPlaceholder('Find a folder…').fill(name)
  await move.getByRole('option', { name: new RegExp(`^${name}`) }).first().click()
  await expect(page.getByTestId('visibility-dialog')).toContainText('1 file becomes private.')
  await confirm(page)
  await expect.poll(() => stateOf(api, f._id)).toBe('private')

  await page.goto(studio(`/media?folder=${id}`))
  await expect(pane.locator(`[data-folder="${id}"]`).getByTestId('media-private')).toBeVisible()
  await expect(tileOf(page, f._id).getByTestId('media-private')).toHaveAttribute('data-inherited', 'true')
  await page.goto(studio(`/media/${encodeURIComponent(f._id)}`))
  await expect(page.getByTestId('file-visibility')).toContainText(`Because of the folder “${name}”`)

  // Its menu in the breadcrumb opens it, with the number of files that become public.
  await page.goto(studio(`/media?folder=${id}`))
  await page.getByTestId('folder-actions').click()
  await page.getByTestId('folder-make-public').click()
  await expect(page.getByTestId('visibility-dialog')).toContainText('1 file becomes public.')
  await confirm(page)
  await expect(page.getByTestId('folder-breadcrumb').getByTestId('media-private')).toHaveCount(0)
  expect(await stateOf(api, f._id)).toBe('public')
})

test('an upload as private files is closed from the start', async ({ page, api }) => {
  const tag = uid()
  await page.goto(studio('/media'))
  await page.getByTestId('media-upload-menu').click()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('media-upload-other').click()])
  await chooser.setFiles({ name: `vu-${tag}.svg`, mimeType: 'image/svg+xml', buffer: Buffer.from(svg('#e11d48')) })
  const find = () => groq(api, '*[originalFilename == $n][0]{ _id, url, _visibility }', 'raw', { n: `vu-${tag}.svg` }) as Promise<{ _id: string; url: string; _visibility?: string } | null>
  await expect.poll(async () => (await find())?._visibility).toBe('private')
  expect(await asVisitor((await find())!.url)).toBe(403)
})

test('Settings › Media: New files are private; an upload starts closed and the menu offers public files', async ({ page, api }) => {
  // A project of its own: the setting would close the uploads of other specs.
  const created = await api.post('/v1/projects', { data: { name: uid('Private media ') } })
  expect(created.status()).toBe(201)
  const pid = (await created.json()).project.id as string
  await page.goto(`/admin/p/${pid}/production/settings/media`)
  const form = page.getByTestId('media-settings'), choice = form.getByRole('combobox', { name: 'New files are' })
  await expect(choice).toHaveText('Public')
  await choice.click()
  await page.getByRole('option', { name: 'Private' }).click()
  await expect(form).toContainText('until someone who may publish makes them public')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Media settings saved')).toBeVisible()
  expect((await (await api.get(`/v1/projects/${pid}`)).json()).project.settings.media).toEqual({ newFiles: 'private' })

  await page.goto(`/admin/p/${pid}/production/media`)
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload', exact: true }).first().click()])
  await chooser.setFiles({ name: 'closed.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg('#0f766e')) })
  await expect(page.getByTestId('media-private')).toBeVisible()
  const list = (await (await api.get(`/p/${pid}/v1/assets/production`)).json()).assets as { url: string; visibility: string }[]
  expect(list.map((a) => a.visibility)).toEqual(['private'])
  expect(await asVisitor(list[0].url)).toBe(403)
  await page.getByTestId('media-upload-menu').click()
  await expect(page.getByTestId('media-upload-other')).toContainText('Upload as public files')

  // Back to the default: the next file is public, the first one stays private.
  await page.goto(`/admin/p/${pid}/production/settings/media`)
  await choice.click()
  await page.getByRole('option', { name: 'Public' }).click()
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Media settings saved')).toBeVisible()
  const next = await api.post(`/p/${pid}/v1/assets/images/production?filename=open.svg`, { data: Buffer.from(svg('#7c3aed')), headers: { 'content-type': 'image/svg+xml' } })
  expect((await next.json()).visibility).toBe('public')
  expect(await asVisitor(list[0].url)).toBe(403)
})

test('publishing a post with a private image asks, and makes it public', async ({ page, api }) => {
  const tag = uid()
  const f = await upload(api, `vp-${tag}.svg`, '&visibility=private')
  const id = await createDoc(api, 'post', { title: `Private cover ${tag}`, slug: { _type: 'slug', current: `cover-${tag}` }, author: 'ada-lovelace', _lang: 'en', _sites: ['main'], mainImage: { _type: 'image', asset: { _type: 'reference', _ref: f._id }, alt: 'A square' } })
  await openDoc(page, 'post', id)
  await page.getByTestId('publish-button').click()
  await expect(page.getByRole('alertdialog').or(page.getByRole('dialog'))).toContainText('1 file on this page is private')
  await page.getByRole('button', { name: 'Make public and publish' }).click()
  await expect.poll(() => stateOf(api, f._id)).toBe('public')
  await expect.poll(() => groq(api, '*[_id == $id][0]._id', 'published', { id: id })).toBeTruthy()
  expect(await asVisitor(f.url)).toBe(200)
})

test('the selection bar is one row at 1280 px with the folder tree open; its menu works from the keyboard', async ({ page, api }) => {
  const tag = uid()
  const a = await upload(api, `ba-${tag}.svg`), b = await upload(api, `bb-${tag}.svg`, '&visibility=private')
  await page.goto(studio(`/media?q=${tag.slice(0, 5)}`))
  await expect(page.getByRole('tree')).toBeVisible()
  // A public and a private file: every action has something to do.
  for (const n of ['ba', 'bb']) await page.getByRole('checkbox', { name: `Select ${n}-${tag}.svg` }).click()
  const bar = page.getByTestId('bulk-bar')
  const tops = await bar.getByRole('button').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.top + r.height / 2) }))
  expect(tops.length).toBeGreaterThanOrEqual(6)
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1)

  await bar.getByTestId('bulk-more').focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu')
  for (const name of ['Make private', 'Make public', 'Credits…', 'Export…']) await expect(menu.getByRole('menuitem', { name })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Credits…' }).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByTestId('bulk-credits-dialog')
  await expect(dialog.getByLabel('Credit', { exact: true })).toBeFocused()
  await page.keyboard.type('Photo: Jane Doe')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Updated 2 files')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  for (const id of [a._id, b._id]) expect((await (await api.get(`/p/${PID}/v1/assets/production/${id}`)).json()).asset.creditLine).toBe('Photo: Jane Doe')
})

test('the pickers of a link and of a database cover say that files without a lock are public, only where that matters', async ({ page, api }) => {
  const made = await api.post('/v1/projects', { data: { name: uid('Pickers ') } })
  expect(made.status(), await made.text()).toBe(201)
  const pid = (await made.json()).project.id as string
  const fields = [{ name: 'title', type: 'string' }, { name: 'more', type: 'link', options: { kinds: ['file'] } }]
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'memo', type: 'document', visibility: 'private', fields }, { name: 'post', type: 'document', fields }] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=open.svg`, { data: Buffer.from(svg('#0f766e')), headers: { 'content-type': 'image/svg+xml' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  for (const type of ['memo', 'post']) {
    const res = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: `${type}-1`, attributes: { _type: type, title: 'One' } }] } })
    expect(res.ok(), await res.text()).toBeTruthy()
  }
  const notice = page.getByTestId('picker-public-files')
  const picker = page.getByRole('dialog', { name: /^Select (a file|an image)$/ })
  const link = async (type: string) => {
    await page.goto(`/admin/p/${pid}/production/content/${type}/${type}-1`)
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    await expect(picker.getByRole('button', { name: /^open\.svg/ })).toBeVisible()
  }
  const cover = async (type: string) => {
    await page.goto(`/admin/p/${pid}/production/content/${type}`)
    await page.getByTestId('database-header').hover()
    await page.getByTestId('database-cover-menu').click()
    await page.getByTestId('database-cover-library').click()
    await expect(picker.getByRole('button', { name: /^open\.svg/ })).toBeVisible()
  }
  await link('post')
  await expect(notice).toHaveCount(0)
  await cover('post')
  await expect(notice).toHaveCount(0)
  await cover('memo')
  await expect(notice).toContainText('This type is private, but a public file stays public on its cover')
  await link('memo')
  await expect(notice).toContainText('This document is private, but a public file stays public in it')
  // "Upload new" stores a private file, which is not in the library, as the field's own Upload does.
  await picker.locator('input[type="file"]').setInputFiles({ name: 'contract.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg('#be123c')) })
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('contract.svg', { exact: true })).toBeVisible()
  const list = (await (await api.get(`/p/${pid}/v1/assets/production`)).json()).assets as { originalFilename: string }[]
  expect(list.map((x) => x.originalFilename)).toEqual(['open.svg'])
})
