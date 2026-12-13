// TES-573: image points (`options.points` on an image field). Each run creates its own project with a live schema (a
// `look` whose photo has points to products, at most four), one image and a published product. Covered: the empty
// state, adding a point by clicking the picture, a label and a product from the reference picker, dragging a marker,
// adding one with "Add point" and moving it with the arrow keys, a URL target, Delete on a focused marker, the
// markers on the field's thumbnail, and the stored draft. Desktop only.
import { test, expect, uid, adminApi, type APIRequestContext } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'
import { png } from '../support/png.ts'

const DS = 'production'
const schema = { types: [
  { name: 'product', type: 'document', title: 'Product', fields: [{ name: 'title', type: 'string', title: 'Title' }] },
  { name: 'look', type: 'document', title: 'Look', fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'photo', type: 'image', title: 'Photo', options: { points: { to: [{ type: 'product' }], max: 4 } } },
  ] },
] }

type Point = { _key: string; x: number; y: number; ref?: { _ref: string }; href?: string; label?: string }

let PID = ''
let api: APIRequestContext
let asset = ''
let product = ''
const productTitle = uid('Linen shirt ')

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Image points ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
  const up = await api.post(`/p/${PID}/v1/assets/images/${DS}?filename=${uid('look-')}.png`, { data: png(400, 250), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBe(true)
  asset = (await up.json()).document._id
  product = uid('product-')
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: product, attributes: { _type: 'product', title: productTitle } },
    { actionType: 'sanity.action.document.publish', publishedId: product },
  ] } })
  expect(r.ok(), await r.text()).toBe(true)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

async function draftPoints(id: string): Promise<Point[]> {
  const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_id == $id][0].photo.points', params: { id: `drafts.${id}` }, perspective: 'raw' } })
  return ((await r.json()).result ?? []) as Point[]
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)

test('add, link, move and delete points with the mouse and the keyboard', async ({ page }) => {
  const id = uid('look-')
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'look', title: uid('Summer look '), photo: { _type: 'image', asset: { _type: 'reference', _ref: asset } } } },
  ] } })
  expect(r.ok(), await r.text()).toBe(true)
  await page.goto(`/admin/p/${PID}/${DS}/content/look/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()

  const field = page.locator('[data-path="photo"]')
  await expect(field.getByTestId('image-points-summary')).toHaveText('No points yet · up to 4')
  await field.getByTestId('image-points').click()
  const dialog = page.getByRole('dialog', { name: 'Points · Photo' })
  await expect(dialog.getByText('No points yet', { exact: true })).toBeVisible()
  await expect(dialog.getByTestId('points-count')).toHaveText('Up to 4 points')
  const picture = dialog.getByTestId('points-canvas').locator('img')
  await expect(picture).toBeVisible()
  await noSideScroll(page)

  // Mouse: a click on the picture adds point 1 there; it gets a label and a product from the reference picker.
  const box = (await picture.boundingBox())!
  await picture.click({ position: { x: box.width * 0.25, y: box.height * 0.4 } })
  const markers = dialog.getByTestId('image-point')
  await expect(markers).toHaveCount(1)
  const editor = dialog.getByTestId('image-point-editor')
  await editor.getByLabel('Label').fill('Linen shirt')
  await editor.getByRole('combobox').click()
  await page.getByPlaceholder(/^Search Product/).fill(productTitle)
  await page.getByRole('option', { name: new RegExp(productTitle) }).click()
  await expect(editor.getByRole('combobox')).toContainText(productTitle)
  await expect(markers.first()).toHaveAttribute('aria-label', /^Point 1: Linen shirt, 2\d% from the left, (39|40|41)% from the top$/)
  await expect.poll(async () => (await draftPoints(id))[0], { timeout: 15_000 }).toMatchObject({ label: 'Linen shirt', ref: { _ref: product } })
  const first = (await draftPoints(id))[0]
  expect(first.x).toBeGreaterThan(0.2)
  expect(first.x).toBeLessThan(0.3)

  // Drag point 1 to the right: it moves when the pointer is let go.
  const m = (await markers.first().boundingBox())!
  await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2)
  await page.mouse.down()
  await page.mouse.move(m.x + m.width / 2 + box.width * 0.3, m.y + m.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await draftPoints(id))[0]?.x ?? 0, { timeout: 15_000 }).toBeGreaterThan(0.5)

  // Keyboard: Add point puts point 2 in the middle and focuses it; the arrow keys move it (Shift: 10 %).
  await dialog.getByRole('button', { name: 'Add point' }).click()
  await expect(markers).toHaveCount(2)
  const second = markers.nth(1)
  await expect(second).toBeFocused()
  await second.press('ArrowRight')
  await second.press('ArrowRight')
  await second.press('Shift+ArrowDown')
  await expect(second).toHaveAttribute('aria-label', 'Point 2, 52% from the left, 60% from the top')
  // Point 2 links to a URL.
  await editor.getByRole('radio', { name: 'A URL' }).click()
  await editor.getByPlaceholder('https://… or /path').fill('/sale')
  await expect(dialog.getByTestId('points-count')).toHaveText('2 points · up to 4')
  await expect.poll(async () => (await draftPoints(id))[1], { timeout: 15_000 }).toMatchObject({ x: 0.52, y: 0.6, href: '/sale' })

  // Delete on the focused point 2 removes it.
  await second.focus()
  await second.press('Delete')
  await expect(markers).toHaveCount(1)
  await expect.poll(async () => (await draftPoints(id)).length, { timeout: 15_000 }).toBe(1)
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(dialog).toBeHidden()

  // The thumbnail shows the remaining marker, and the draft keeps the point with its product.
  await expect(field.getByTestId('image-points-summary')).toHaveText('1 point · up to 4')
  const stored = await draftPoints(id)
  expect(stored).toHaveLength(1)
  expect(stored[0]).toMatchObject({ _type: 'imagePoint', label: 'Linen shirt', ref: { _ref: product } })
  await noSideScroll(page)
})
