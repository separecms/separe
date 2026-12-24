// TES-546: media library folders at 1280 and 375 px. The tree (a sheet on phones), creating a folder and a subfolder,
// the breadcrumb, moving files with "Move to…" on a selection and by dragging onto the tree (desktop) or with the M key
// (phone), renaming, deleting a folder that holds files (they go to the top level), and the image picker opening at
// the folder used last. Every test makes its own folders, so the seeded tree is left as it is. TES-701: from 1024 px the
// tree is a pane next to the app navigation, built like the Content desk's root pane (collapse, width, place).
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { test, expect, uid, groq, studio, PID, isPhoneWidth, createDoc, openDoc } from '../support/fixtures.ts'

// TES-937: the drag onto a folder did nothing now and then with four browsers, and 37 runs with a slow browser and API answers in
// random order did not repeat it. A failure here keeps its trace (test-results/), which shows where the drag ended.
test.use({ trace: 'retain-on-failure' })

const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40"><rect id="r${uid()}" width="40" height="40" fill="${color}"/></svg>`
async function uploadSvg(api: APIRequestContext, name: string, color: string) {
  const res = await api.post(`/p/${PID}/v1/assets/images/production?filename=${encodeURIComponent(name)}`, { data: Buffer.from(svg(color)), headers: { 'content-type': 'image/svg+xml' } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).document as { _id: string }
}
const folderOf = (api: APIRequestContext, id: string) => groq(api, '*[_id == $id][0].folder', 'raw', { id })
async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => Math.max(...[document.documentElement, ...document.querySelectorAll('[data-testid=media-page]')].map((el) => el.scrollWidth - el.clientWidth)))
  expect(overflow).toBeLessThanOrEqual(1)
}
/** The folder tree with its New folder button: the pane (desktop), or the sheet on phones (opened here). */
/** TES-825: at the top level the pane's tree says "All files" (selected); the breadcrumb shows only on a phone or inside a folder. */
async function atTop(page: Page) {
  if (isPhoneWidth(page)) await expect(page.getByTestId('folder-breadcrumb')).toContainText('All files')
  else { await expect(page.getByTestId('media-pane').locator('[data-folder="all"]')).toHaveAttribute('aria-selected', 'true'); await expect(page.getByTestId('folder-breadcrumb')).toHaveCount(0) }
}

async function tree(page: Page): Promise<Locator> {
  if (!isPhoneWidth(page)) return page.getByRole('complementary', { name: 'Media folders' })
  await page.getByTestId('folders-sheet-open').click()
  return page.getByTestId('folders-sheet').getByTestId('folder-tree')
}

test.beforeEach(async ({ page }) => { if (!isPhoneWidth(page)) await page.setViewportSize({ width: 1280, height: 900 }) })

test('folders: create and nest, move by selection and by drag or keyboard, rename, delete with the files kept', async ({ page, api }) => {
  const phone = isPhoneWidth(page)
  const tag = uid()
  const name = `Campaign ${tag}`
  const a = await uploadSvg(api, `fa-${tag}.svg`, '#e11d48')
  const b = await uploadSvg(api, `fb-${tag}.svg`, '#2563eb')
  await page.goto(studio('/media'))
  await atTop(page)

  // Create a folder: the library opens it, empty.
  await (await tree(page)).getByTestId('folder-new').click()
  await page.getByTestId('folder-name').fill(name)
  await page.getByTestId('folder-save').click()
  await expect(page.getByTestId('folder-breadcrumb')).toContainText(name)
  await expect(page).toHaveURL(/folder=fld_/)
  await expect(page.getByText('This folder is empty')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Upload here' }).first()).toBeVisible()
  const folderId = new URL(page.url()).searchParams.get('folder')!
  await noHorizontalScroll(page)

  // Move to… on a selection (the search finds the file at the top level).
  await page.goto(studio(`/media?q=fa-${tag}`))
  await page.getByRole('checkbox', { name: `Select fa-${tag}.svg` }).click()
  await page.getByTestId('bulk-move').click()
  const move = page.getByTestId('move-to-dialog')
  await move.getByPlaceholder('Find a folder…').fill(tag)
  await move.getByRole('option', { name: new RegExp(name) }).click()
  await expect(page.getByText(`Moved 1 file to “${name}”`)).toBeVisible()
  await expect.poll(() => folderOf(api, a._id)).toBe(folderId)

  // The second file: dragged onto the folder in the tree (desktop), or M on the focused tile (phone).
  await page.goto(studio(`/media?q=fb-${tag}`))
  const tile = page.locator(`[data-asset-id="${b._id}"]`)
  if (phone) {
    await tile.getByRole('button', { name: new RegExp(`^fb-${tag}`) }).focus()
    await page.keyboard.press('m')
    await page.getByTestId('move-to-dialog').getByPlaceholder('Find a folder…').fill(tag)
    await page.keyboard.press('Enter')
  } else {
    // Two moves over the folder: a page takes a drop only after a dragover, and one move may not send it in a busy browser (TES-937).
    const target = (await tree(page)).locator(`[data-folder="${folderId}"]`)
    await tile.hover()
    await page.mouse.down()
    await target.hover()
    await target.hover({ position: { x: 24, y: 8 } })
    await page.mouse.up()
  }
  await expect(page.getByText(`Moved 1 file to “${name}”`)).toBeVisible()
  await expect.poll(() => folderOf(api, b._id)).toBe(folderId)

  // Open the folder from the tree (a search stays on while you change folders, so clear it first): both files, a count of 2.
  await page.goto(studio('/media'))
  const t = await tree(page)
  await expect(t.locator(`[data-folder="${folderId}"]`)).toContainText('2')
  await t.locator(`[data-folder="${folderId}"]`).click()
  await expect(page.locator('[data-asset-id]')).toHaveCount(2)

  // A subfolder from the breadcrumb menu; the breadcrumb leads back up.
  await page.getByTestId('folder-actions').click()
  await page.getByRole('menuitem', { name: 'New folder inside' }).click()
  await page.getByTestId('folder-name').fill('Social')
  await page.getByTestId('folder-save').click()
  await expect(page.getByTestId('folder-breadcrumb')).toContainText('Social')
  if (!phone) await expect(page.getByTestId('folder-breadcrumb')).toContainText(name)
  await page.goto(studio(`/media?folder=${folderId}`))
  await expect(page.getByTestId('subfolders')).toContainText('Social')

  // Rename keeps the files.
  await page.getByTestId('folder-actions').click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await page.getByTestId('folder-name').fill(`${name} (old)`)
  await page.getByTestId('folder-save').click()
  await expect(page.getByTestId('folder-breadcrumb')).toContainText(`${name} (old)`)
  await expect(page.locator('[data-asset-id]')).toHaveCount(2)
  await noHorizontalScroll(page)

  // Delete a folder that holds files and a subfolder: they go to the top level, the files stay.
  await page.getByTestId('folder-actions').click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const del = page.getByTestId('folder-delete-dialog')
  await expect(del).toContainText('It holds 2 files and 1 folder')
  await del.getByTestId('folder-delete-confirm').click()
  await atTop(page)
  await expect.poll(() => folderOf(api, a._id)).toBeNull()
  await expect.poll(() => folderOf(api, b._id)).toBeNull()
  const left = await api.get(`/p/${PID}/v1/assets/production/folders`)
  const folders = (await left.json()).folders as { id: string; path: string }[]
  expect(folders.some((f) => f.id === folderId)).toBe(false)
  expect(folders.some((f) => f.path === 'Social')).toBe(true)
  await api.delete(`/p/${PID}/v1/assets/production/folders/${folders.find((f) => f.path === 'Social')!.id}`)
})

test('folders: the tree works with the keyboard', async ({ page, api }) => {
  test.skip(isPhoneWidth(page), 'the sidebar tree; the sheet holds the same component')
  const tag = uid()
  const parent = (await (await api.post(`/p/${PID}/v1/assets/production/folders`, { data: { name: `Keys ${tag}` } })).json()).folder
  await api.post(`/p/${PID}/v1/assets/production/folders`, { data: { name: 'Inner', parent: parent.id } })
  await page.goto(studio(`/media?folder=${parent.id}`))
  const t = await tree(page)
  const row = t.locator(`[data-folder="${parent.id}"]`)
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await row.focus()
  await page.keyboard.press('ArrowRight')
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('folder-breadcrumb')).toContainText('Inner')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('folder-breadcrumb')).not.toContainText('Inner')
  // Shift+F10 (or the context-menu key) opens the row's ⋯ menu; Escape returns to the row.
  await row.focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row).toBeFocused()
  await api.delete(`/p/${PID}/v1/assets/production/folders/${parent.id}?moveTo=root`)
})

test('folders: the image picker opens at the folder used last', async ({ page, api }) => {
  const tag = uid()
  const folder = (await (await api.post(`/p/${PID}/v1/assets/production/folders`, { data: { name: `Picker ${tag}` } })).json()).folder
  const file = await uploadSvg(api, `fp-${tag}.svg`, '#16a34a')
  expect((await api.post(`/p/${PID}/v1/assets/production/bulk`, { data: { action: 'update', ids: [file._id], folder: folder.id } })).ok()).toBe(true)
  const id = await createDoc(api, 'author', { name: uid('Folder picker ') })
  await openDoc(page, 'author', id)
  await page.getByRole('button', { name: 'Choose from library' }).first().click()
  const picker = page.getByRole('dialog', { name: 'Select an image' })
  await picker.getByTestId('picker-folder').click()
  await page.getByPlaceholder('Find a folder…').fill(tag)
  await page.getByRole('option', { name: new RegExp(`Picker ${tag}`) }).click()
  await expect(picker.locator('[data-asset-id]')).toHaveCount(1)
  await picker.getByRole('button', { name: 'Close' }).click()
  await expect(picker).toHaveCount(0)
  // Opened again (also after a reload): the same folder.
  await page.reload()
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.getByRole('button', { name: 'Choose from library' }).first().click()
  await expect(picker.getByTestId('picker-folder')).toContainText(`Picker ${tag}`)
  await expect(picker.locator(`[data-asset-id="${file._id}"]`)).toBeVisible()
  await noHorizontalScroll(page)
  await picker.getByRole('button', { name: 'Close' }).click()
  await api.delete(`/p/${PID}/v1/assets/production/folders/${folder.id}?moveTo=root`)
})

test('folders: the pane next to the navigation works like the Content pane', async ({ page, api }) => {
  test.skip(isPhoneWidth(page), 'the pane is there from 1024 px; phones open the same tree in the Folders sheet')
  const tag = uid()
  const folder = (await (await api.post(`/p/${PID}/v1/assets/production/folders`, { data: { name: `Pane ${tag}` } })).json()).folder
  const pane = page.getByTestId('media-pane')
  const row = pane.locator(`[data-folder="${folder.id}"]`)

  // The Storage overview keeps the pane, with no folder highlighted; a folder opens the library there.
  await page.goto(studio('/media?view=storage'))
  await expect(pane.getByRole('heading', { name: 'Media', exact: true })).toBeVisible()
  await expect(pane.locator('[aria-selected="true"]')).toHaveCount(0)
  await row.click()
  await expect(page).toHaveURL(new RegExp(`folder=${folder.id}`))
  await expect(page).not.toHaveURL(/view=storage/)
  await expect(page.getByTestId('folder-breadcrumb')).toContainText(`Pane ${tag}`)
  await expect(row).toHaveAttribute('aria-selected', 'true')

  // Attachments: the pane lists the sources instead of the folders; the Library tab brings the folders back.
  await page.goto(studio('/media?files=other'))
  await expect(pane.getByTestId('attachment-sources')).toBeVisible()
  await expect(pane.locator('[data-folder]')).toHaveCount(0)
  await expect(pane.getByRole('button', { name: 'New folder' })).toHaveCount(0)
  await page.getByTestId('media-switch-library').click()
  await expect(page).not.toHaveURL(/files=other/)
  await atTop(page)
  await expect(pane.locator('[data-folder="all"]')).toHaveAttribute('aria-selected', 'true')

  // The place and width of the Content pane.
  const box = (await pane.boundingBox())!
  await page.goto(studio('/content'))
  const content = (await page.locator('[data-desk-pane^="l:"]').first().boundingBox())!
  expect(Math.round(box.x)).toBe(Math.round(content.x))
  expect(Math.round(box.width)).toBe(Math.round(content.width))

  // Collapse to a strip (the focus goes to it), kept after a reload for the tab session; Expand brings the tree back.
  await page.goto(studio('/media'))
  await pane.getByRole('button', { name: 'Collapse Media' }).click()
  await expect(pane).toHaveAttribute('data-collapsed', 'true')
  const strip = pane.getByRole('button', { name: 'Expand Media' })
  await expect(strip).toBeFocused()
  await page.reload()
  await expect(strip).toBeVisible()
  await expect(pane.getByTestId('folder-tree')).toBeHidden()
  await strip.press('Enter')
  await expect(pane.getByTestId('folder-tree')).toBeVisible()
  await expect(pane.getByRole('button', { name: 'Collapse Media' })).toBeFocused()
  await api.delete(`/p/${PID}/v1/assets/production/folders/${folder.id}?moveTo=root`)
})
