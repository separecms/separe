// TES-685: focal points for the images of a gallery (`options.hotspot` on a `gallery` field). Each run creates its own
// project with a live schema (`story` with a gallery that has focal points), two images (the second with a default
// focal point in the media library) and a viewer. Covered: "Focal point and crop" from a tile by keyboard, the state in the
// image's details, the own-focal-point mark and the tile cut around the point, the library default inherited, an own
// point on the list row and back to the library default, the viewer's read-only state, and no horizontal scroll (the
// mobile project runs it at 375 px).
import { test, expect, uid, adminApi, seeded, type APIRequestContext } from '../support/fixtures.ts'
import type { Browser, Page } from '@playwright/test'
import { png } from '../support/png.ts'

const DS = 'production'
const PASSWORD = 'gallery-focal-e2e-password-1'
const schema = { types: [
  { name: 'story', type: 'document', title: 'Story', fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'photos', type: 'gallery', title: 'Photos', options: { hotspot: true } },
  ] },
] }

let PID = ''
let api: APIRequestContext
let viewer = ''
const assets: string[] = []

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Gallery focal ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
  for (const [w, h] of [[160, 100], [120, 90]]) {
    const up = await api.post(`/p/${PID}/v1/assets/images/${DS}?filename=${uid('focal-')}.png`, { data: png(w, h), headers: { 'content-type': 'image/png' } })
    expect(up.ok(), await up.text()).toBe(true)
    assets.push((await up.json()).document._id)
  }
  // The second image has a default focal point in the media library.
  const d = await api.patch(`/p/${PID}/v1/assets/${DS}/${assets[1]}`, { data: { hotspot: { x: 0.2, y: 0.6, width: 0.3, height: 0.3 } } })
  expect(d.ok(), await d.text()).toBe(true)
  viewer = `${uid('viewer-')}@gallery-focal.test`
  expect((await api.post('/v1/instance/users', { data: { email: viewer, name: 'Gallery viewer', password: PASSWORD } })).ok()).toBe(true)
  expect((await api.post(`/v1/projects/${PID}/members`, { data: { email: viewer, role: 'viewer' } })).ok()).toBe(true)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

const image = (key: string, i: number, extra: Record<string, unknown> = {}) => ({ _type: 'image', _key: key, asset: { _type: 'reference', _ref: assets[i] }, ...extra })
async function create(attributes: Record<string, unknown>, publish = false) {
  const id = uid('story-')
  const actions: unknown[] = [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'story', ...attributes } }]
  if (publish) actions.push({ actionType: 'sanity.action.document.publish', publishedId: id })
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions } })
  expect(r.ok(), await r.text()).toBe(true)
  return id
}
async function open(page: Page, id: string) {
  await page.goto(`/admin/p/${PID}/${DS}/content/story/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
async function draftImages(id: string) {
  const r = await api.post(`/p/${PID}/v1/data/query/${DS}`, { data: { query: '*[_id == $id][0].photos.images', params: { id: `drafts.${id}` }, perspective: 'raw' } })
  return ((await r.json()).result ?? []) as { _key: string; hotspot?: { x: number; y: number }; crop?: unknown }[]
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  return ctx.newPage()
}

test('set a focal point on a gallery image, see it on the tile, inherit the library default, reset', async ({ page }) => {
  const id = await create({ title: uid('Story '), photos: { _type: 'gallery', images: [image('a', 0, { alt: 'First' }), image('b', 1, { alt: 'Second' })] } })
  await open(page, id)
  const gallery = page.locator('[data-path="photos"]')
  await expect(gallery.getByRole('button', { name: 'Edit First' })).toBeVisible()
  await expect(gallery.getByTestId('gallery-own-focus')).toHaveCount(0)

  // The tile's action opens the image field's editor; arrow keys move the point (Shift: 10 %).
  await gallery.getByRole('button', { name: 'Focal point and crop for image 1' }).click()
  const dialog = page.getByRole('dialog', { name: 'Focal point and crop for image 1' })
  const point = dialog.getByRole('slider', { name: 'Focal point' })
  await point.focus()
  await point.press('Shift+ArrowRight')
  await point.press('Shift+ArrowRight')
  await point.press('Shift+ArrowUp')
  await expect(point).toHaveAttribute('aria-valuetext', '70% from the left, 40% from the top')
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await draftImages(id))[0]?.hotspot, { timeout: 15_000 }).toMatchObject({ x: 0.7, y: 0.4 })

  // The tile is marked and cut around the point.
  await expect(gallery.getByTestId('gallery-own-focus')).toHaveCount(1)
  await expect(gallery.getByTestId('gallery-thumb').first()).toHaveAttribute('style', /object-position: 70% 40%/)

  // The details show the state of each image: its own, and the media library's default for the second.
  await gallery.getByRole('button', { name: 'Edit First' }).click()
  let details = page.getByRole('dialog', { name: 'Image 1 of 2' })
  await expect(details.getByTestId('gallery-focus-state')).toHaveText('Focal point 70% × 40%')
  await details.getByRole('button', { name: 'Done' }).click()
  await gallery.getByRole('button', { name: 'Edit Second' }).click()
  details = page.getByRole('dialog', { name: 'Image 2 of 2' })
  await expect(details.getByTestId('gallery-focus-state')).toHaveText('Focal point 20% × 60% · library default')
  await details.getByRole('button', { name: 'Done' }).click()
  await expect(gallery.getByTestId('gallery-thumb').nth(1)).toHaveAttribute('style', /object-position: 20% 60%/)
  await noSideScroll(page)

  // The list view: the row's action sets the second image's own point; its details go back to the library default.
  await gallery.getByRole('radio', { name: 'List view' }).click()
  await gallery.getByRole('button', { name: 'Focal point and crop for image 2' }).click()
  const second = page.getByRole('dialog', { name: 'Focal point and crop for image 2' })
  await expect(second).toContainText('uses the focal point and crop set in the media library')
  const p2 = second.getByRole('slider', { name: 'Focal point' })
  await p2.focus()
  await p2.press('Shift+ArrowRight')
  await second.getByRole('button', { name: 'Apply' }).click()
  await expect.poll(async () => (await draftImages(id))[1]?.hotspot, { timeout: 15_000 }).toMatchObject({ x: 0.3, y: 0.6 })
  await expect(gallery.getByTestId('gallery-own-focus')).toHaveCount(2)
  await gallery.getByRole('button', { name: 'More details for image 2' }).click()
  details = page.getByRole('dialog', { name: 'Image 2 of 2' })
  await expect(details.getByTestId('gallery-focus-state')).toHaveText('Focal point 30% × 60%')
  await details.getByRole('button', { name: 'Use library default' }).click()
  await expect(details.getByTestId('gallery-focus-state')).toHaveText('Focal point 20% × 60% · library default')
  await expect.poll(async () => (await draftImages(id))[1]?.hotspot ?? null, { timeout: 15_000 }).toBeNull()
  await details.getByRole('button', { name: 'Done' }).click()
  await expect(gallery.getByTestId('gallery-own-focus')).toHaveCount(1)
  await noSideScroll(page)
})

test('a viewer sees the focal point state and no controls', async ({ browser }) => {
  const id = await create({ title: uid('Viewed '), photos: { _type: 'gallery', images: [image('a', 0, { alt: 'First', hotspot: { x: 0.7, y: 0.4, width: 0.3, height: 0.3 } }), image('b', 1, { alt: 'Second' })] } }, true)
  const page = await signIn(browser, viewer)
  await open(page, id)
  const gallery = page.locator('[data-path="photos"]')
  await expect(gallery.getByTestId('gallery-own-focus')).toHaveCount(1)
  await expect(gallery.getByRole('button', { name: /^Focal point and crop/ })).toHaveCount(0)
  await gallery.getByRole('button', { name: 'Edit First' }).click()
  const details = page.getByRole('dialog', { name: 'Image 1 of 2' })
  await expect(details.getByTestId('gallery-focus-state')).toHaveText('Focal point 70% × 40%')
  await expect(details.getByRole('button', { name: /Focal point and crop|Use library default|Remove focal point/ })).toHaveCount(0)
  await noSideScroll(page)
  await page.context().close()
})
