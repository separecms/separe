// QQ: Settings › Media (image optimization and the other media settings) and the image detail's Optimization block:
// each state, Optimize on a large image with references kept, the "Resized from" upload note, and the block hidden
// while optimization is off. Every test works in its own project, so the demo project's settings never change.
import sharp from 'sharp'
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Media ') } })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).project.id as string
}
const setMedia = async (api: APIRequestContext, pid: string, media: Record<string, unknown>) => {
  const r = await api.patch(`/v1/projects/${pid}`, { data: { settings: { media } } })
  expect(r.status(), await r.text()).toBe(200)
}
/** A photo-like JPEG (noise), so resizing and re-encoding make it clearly smaller. */
const photo = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 50 } } }).blur(1).jpeg({ quality: 92 }).toBuffer()
const upload = async (api: APIRequestContext, pid: string, bytes: Buffer, name: string) => {
  const r = await api.post(`/p/${pid}/v1/assets/images/production?filename=${name}`, { data: bytes, headers: { 'content-type': 'image/jpeg' } })
  expect(r.ok(), await r.text()).toBeTruthy()
  return (await r.json()).document as { _id: string; url: string }
}
const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test('Settings › Media: defaults, explanations, save; no horizontal scroll', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/media`)
  const form = page.getByTestId('media-settings')
  await expect(form.getByRole('heading', { name: 'Image optimization' })).toBeVisible()
  await expect(form.getByRole('switch', { name: 'Optimize images for websites' })).toBeChecked()
  await expect(form.getByRole('switch', { name: 'Resize large uploads' })).toBeChecked()
  // TES-961: the numbers are under Advanced, closed while every one is the default.
  await expect(form.getByLabel('Quality')).toBeHidden()
  await form.getByTestId('media-advanced-toggle').click()
  await expect(form.locator('#m-delivery-max')).toHaveValue('2560')
  await expect(form.getByLabel('Quality')).toHaveValue('80')
  // TES-707: sizes made before the first visitor, on by default.
  await expect(form.getByRole('switch', { name: 'Make sizes before the first visitor' })).toBeChecked()
  await expect(form.getByLabel('Widest size')).toHaveValue('3840')
  await expect(form).toContainText('GPS location of a photo would be public')
  await expect(form).toContainText(/Server limit: \d+ MB/)
  expect(await noHorizontalScroll(page)).toBe(true)

  await form.getByLabel('Quality').fill('70')
  await form.getByLabel('Widest size').fill('2048')
  await form.getByRole('combobox', { name: 'Alt text policy' }).click()
  await page.getByRole('option', { name: 'Required to publish' }).click()
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Media settings saved')).toBeVisible()
  const media = (await (await api.get(`/v1/projects/${pid}`)).json()).project.settings.media
  expect(media.delivery).toEqual({ quality: 70 }) // only what changed is stored
  expect(media.altText).toBe('required')
  expect(media.warm).toEqual({ maxWidth: 2048 })
  expect(media.metadata).toBeUndefined()
  // A value that is not the default opens Advanced.
  await page.reload()
  await expect(form.getByLabel('Quality')).toHaveValue('70')
  await expect(form.getByLabel('Quality')).toBeVisible()

  // The other qualities and cropped shapes the site uses (comma-separated); a bad value is refused with the reason.
  await form.getByLabel('Other qualities').fill('90')
  await form.getByLabel('Cropped shapes').fill('2:1, 16/9')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText(/ratios such as "16:9"/)).toBeVisible()
  await form.getByLabel('Cropped shapes').fill('2:1, 8:5')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Media settings saved').last()).toBeVisible()
  await expect.poll(async () => (await (await api.get(`/v1/projects/${pid}`)).json()).project.settings.media.warm)
    .toEqual({ maxWidth: 2048, qualities: [90], aspectRatios: ['2:1', '8:5'] })
  expect(await noHorizontalScroll(page)).toBe(true)
})

test('image details: Optimization states, Optimize keeps references, hidden while optimization is off', async ({ page, api }) => {
  test.slow()
  const pid = await newProject(api)
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  // An image stored before optimization (resize off), used by a published post.
  await setMedia(api, pid, { upload: { resize: false } })
  const legacy = await upload(api, pid, await photo(2000, 1000), 'legacy.jpg')
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'post-1', attributes: { _type: 'post', title: 'Hello', cover: { _type: 'image', asset: { _type: 'reference', _ref: legacy._id } } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'post-1' },
  ] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  await setMedia(api, pid, { upload: { resize: true, maxDimension: 1024 } })

  // The quick look opened from the image field shows the same Optimization section.
  await page.goto(`/admin/p/${pid}/production/content/post/post-1`)
  await page.getByTestId('image-details').click()
  const fieldDialog = page.getByRole('dialog', { name: 'File details' })
  await expect(fieldDialog.getByTestId('asset-optimization-upload')).toContainText('uploaded before optimization existed')
  await expect(fieldDialog.getByTestId('asset-optimize')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.goto(`/admin/p/${pid}/production/media/${legacy._id}`)
  const block = page.getByTestId('asset-optimization')
  await expect(block.getByTestId('asset-optimization-upload')).toContainText('uploaded before optimization existed')
  await expect(block.getByTestId('asset-optimization-delivery')).toContainText(/Delivered as (AVIF|WebP) · 2000 px · .* \(original .*\)/, { timeout: 20_000 })
  await block.getByTestId('asset-optimize').click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Resized from 2000 × 1000')
  await expect(confirm).toContainText('to 1024 × 512')
  await expect(confirm).toContainText('original is replaced')
  await confirm.getByTestId('asset-optimize-confirm').click()
  await expect(confirm).toBeHidden({ timeout: 20_000 })
  // The page moves to the new asset, which says what happened.
  await expect(page).toHaveURL(/-1024x512-jpg/)
  await expect(page.getByTestId('asset-optimization-upload')).toContainText('Resized from 2000 × 1000')
  await expect(page.getByTestId('asset-optimize')).toHaveCount(0)
  // The published post points at the new asset, and the image still resolves.
  const q = new URLSearchParams({ query: '*[_id == "post-1"][0]{ "ref": cover.asset._ref, "url": cover.asset->url }' })
  const post = (await (await api.get(`/p/${pid}/v1/data/query/production?${q}`)).json()).result
  expect(post.ref).toMatch(/-1024x512-jpg$/)
  const img = await api.get(new URL(post.url).pathname)
  expect(img.status()).toBe(200)

  // Within the limit.
  const small = await upload(api, pid, await photo(400, 300), 'small.jpg')
  await page.goto(`/admin/p/${pid}/production/media/${small._id}`)
  await expect(page.getByTestId('asset-optimization-upload')).toContainText('within the limits (≤ 1024 px)')

  // Upload in the Studio: the notification says it was resized.
  await page.goto(`/admin/p/${pid}/production/media`)
  await page.getByTestId('media-upload-input').setInputFiles([{ name: 'big.jpg', mimeType: 'image/jpeg', buffer: await photo(1600, 1200) }])
  await expect(page.getByText(/Resized from 1600 × 1200 · .* to 1024 × 768/)).toBeVisible({ timeout: 15_000 })

  // Delivery off: only the upload part. Both off: no block at all.
  await setMedia(api, pid, { delivery: { optimize: false } })
  await page.goto(`/admin/p/${pid}/production/media/${small._id}`)
  await expect(page.getByTestId('asset-optimization-upload')).toBeVisible()
  await expect(page.getByTestId('asset-optimization-delivery')).toHaveCount(0)
  await setMedia(api, pid, { upload: { resize: false } })
  await page.reload()
  await expect(page.getByTestId('asset-facts')).toBeVisible()
  await expect(page.getByTestId('asset-optimization')).toHaveCount(0)
})
