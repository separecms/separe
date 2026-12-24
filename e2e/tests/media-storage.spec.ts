// RR: Media › Storage. Stat cards, storage by kind, growth chart, the largest files (opening the asset details), the
// "Show" links into the library filters (unused files, images without alt text), live updates and the empty state;
// at 375 px without horizontal scroll. Every test works in its own project.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Storage ') } })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).project.id as string
}
async function upload(api: APIRequestContext, pid: string, name: string, bytes: Buffer, type = 'image/png') {
  const kind = type.startsWith('image/') ? 'images' : 'files'
  const r = await api.post(`/p/${pid}/v1/assets/${kind}/production?filename=${name}`, { data: bytes, headers: { 'content-type': type } })
  expect(r.ok(), await r.text()).toBeTruthy()
  return (await r.json()).document as { _id: string; size: number }
}
const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() =>
  document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('[data-testid="media-page"], main')].every((el) => el.scrollWidth <= el.clientWidth + 1))

test('Storage view: totals, kinds, growth, largest files, Show links and live updates', async ({ page, api }) => {
  const pid = await newProject(api)
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const big = await upload(api, pid, 'big-photo.png', png(300, 200))
  const small = await upload(api, pid, 'small.png', png(20, 20))
  await upload(api, pid, 'brochure.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf')
  expect((await api.patch(`/p/${pid}/v1/assets/production/${small._id}`, { data: { altText: 'A small square' } })).ok()).toBeTruthy()
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'post-1', attributes: { _type: 'post', title: 'Hello', cover: { _type: 'image', asset: { _type: 'reference', _ref: big._id } } } },
  ] } })
  expect(act.ok(), await act.text()).toBeTruthy()

  await page.goto(`/admin/p/${pid}/production/media`)
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-layout-storage').click()
  await expect(page).toHaveURL(/view=storage/)
  const view = page.getByTestId('media-storage')
  await expect(view).toBeVisible()
  await expect(page.getByTestId('storage-unused')).toHaveText('2') // small.png and the PDF
  await expect(page.getByTestId('storage-missing-alt')).toHaveText('1') // big-photo.png
  await expect(page.getByTestId('storage-kinds')).toContainText('Images')
  await expect(page.getByTestId('storage-kinds')).toContainText('PDFs')
  await expect(view.getByRole('img', { name: /Storage at the end of each month/ })).toBeVisible()
  // The largest file first; it opens the file's page, and Esc comes back to the overview.
  const largest = page.getByTestId('storage-largest')
  await expect(largest.getByRole('button').first()).toHaveAccessibleName(/^Open big-photo\.png/)
  await largest.getByRole('button', { name: /^Open big-photo\.png/ }).click()
  await expect(page.getByTestId('asset-detail-title')).toHaveText('big-photo.png')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('asset-page')).toHaveCount(0)
  await expect(view).toBeVisible()

  // TES-979: public files that nothing uses, by name, and the library filtered to them. A private one is not there.
  const open = page.getByTestId('storage-unused-public')
  await expect(open.getByRole('button', { name: /^Open small\.png/ })).toBeVisible()
  await expect(open.getByRole('button', { name: /^Open big-photo\.png/ })).toHaveCount(0)
  expect((await api.post(`/p/${pid}/v1/assets/production/bulk`, { data: { action: 'update', ids: [small._id], visibility: 'private' } })).ok()).toBeTruthy()
  await expect(open.getByRole('button', { name: /^Open small\.png/ })).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('storage-unused')).toHaveText('2')
  await page.getByTestId('storage-show-unused-public').click()
  await expect(page).toHaveURL(/usage=unused/)
  await expect(page).toHaveURL(/visibility=public/)
  await expect(page.locator('[data-asset-id]')).toHaveCount(1) // the PDF
  await page.goBack()
  await expect(view).toBeVisible()

  // Live: a new upload elsewhere updates the overview without a reload.
  await upload(api, pid, 'late.png', png(30, 30))
  await expect(page.getByTestId('storage-unused')).toHaveText('3', { timeout: 15_000 })

  // "Show" opens the library filtered to the unused files…
  await page.getByTestId('storage-show-unused').click()
  await expect(page).not.toHaveURL(/view=storage/)
  await expect(page).toHaveURL(/usage=unused/)
  await expect(page.getByTestId('filter-chip-usage')).toContainText('Not used anywhere')
  await expect(page.getByTestId('list-count')).toHaveText('3 files')
  // …and back to the overview, then to the images without alt text (a library facet).
  await page.goBack()
  await expect(page.getByTestId('media-storage')).toBeVisible()
  await page.getByTestId('storage-show-missing-alt').click()
  await expect(page).toHaveURL(/alt=missing/)
  await expect(page.getByTestId('list-count')).toHaveText('2 files') // big-photo.png and late.png
  await expect(page.getByTestId('filter-chip-alt')).toContainText('Missing alt text')
  expect(await noHorizontalScroll(page)).toBe(true)
})

test('Storage view: empty state; 375 px without horizontal scroll', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/media?view=storage`)
  await expect(page.getByText('The storage overview fills in as you upload')).toBeVisible()
  await upload(api, pid, 'one.png', png(400, 300))
  await upload(api, pid, 'two.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf')
  await page.reload()
  await expect(page.getByTestId('media-storage')).toBeVisible()
  await expect(page.getByTestId('storage-largest').getByRole('row')).toHaveCount(3) // header + 2 files
  expect(await noHorizontalScroll(page)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('storage.png'), fullPage: true })
})
