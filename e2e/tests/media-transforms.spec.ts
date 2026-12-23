// TES-543, TES-548: Settings › Media › Image presets (add, save, presets only with its warning, the 403 for public
// requests, no horizontal scroll at 375 px) and the near-duplicate warning: an upload that looks like a library image
// warns (and is stored), Review opens its detail with Similar images, and the Near-duplicates filter lists the pair.
// Every test works in its own project, so the demo project's settings and library never change.
import sharp from 'sharp'
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Presets ') } })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).project.id as string
}
/** Coloured circles: one seed is one picture, and a resized re-encoding of it looks alike. */
function picture(seed: number, w = 1200, h = 800) {
  let x = seed * 9301 + 49297
  const rnd = () => ((x = (x * 9301 + 49297) % 233280) / 233280)
  let shapes = ''
  for (let i = 0; i < 25; i++) shapes += `<circle cx="${rnd() * w}" cy="${rnd() * h}" r="${20 + rnd() * 200}" fill="rgb(${(rnd() * 255) | 0},${(rnd() * 255) | 0},${(rnd() * 255) | 0})" opacity="0.8"/>`
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#888"/>${shapes}</svg>`))
}
const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test('Settings › Media › Image presets: add, save, presets only refuses free parameters for the public', async ({ page, api, playwright, baseURL }) => {
  const pid = await newProject(api)
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=photo.jpg`, { data: await picture(7).jpeg().toBuffer(), headers: { 'content-type': 'image/jpeg' } })
  expect(up.status(), await up.text()).toBe(201)
  const path = new URL((await up.json()).document.url).pathname

  await page.goto(`/admin/p/${pid}/production/settings/media`)
  const section = page.getByTestId('image-presets')
  await expect(section.getByRole('heading', { name: 'Image presets' })).toBeVisible()
  await expect(section.getByTestId('image-presets-empty')).toBeVisible()
  await section.getByRole('button', { name: 'Add preset' }).click() // suggests thumb
  await section.getByRole('button', { name: 'Add preset' }).click() // then card
  await expect(section.getByLabel('Preset 1 name')).toHaveValue('thumb')
  await expect(section.getByLabel('Preset 2 parameters')).toHaveValue('w=800&h=450&fit=crop&auto=format')
  // A bad name is explained and blocks saving.
  await section.getByLabel('Preset 2 name').fill('Card!')
  await expect(section.getByRole('alert')).toContainText('Use a-z')
  await expect(section.getByRole('button', { name: 'Save presets' })).toBeDisabled()
  await section.getByLabel('Preset 2 name').fill('card')
  await section.getByTestId('image-presets-advanced-toggle').click()
  await section.getByRole('switch', { name: 'Presets only for public images' }).click()
  await expect(section.getByTestId('presets-only-warning')).toContainText('Websites must use presets')
  expect(await noHorizontalScroll(page)).toBe(true)
  await section.getByRole('button', { name: 'Save presets' }).click()
  await expect(page.getByText('Image presets saved')).toBeVisible()
  const media = (await (await api.get(`/v1/projects/${pid}`)).json()).project.settings.media
  expect(media.presets).toEqual({ thumb: 'w=200&h=200&fit=crop&auto=format', card: 'w=800&h=450&fit=crop&auto=format' })
  expect(media.transforms.mode).toBe('presets')

  // The saved preset has a preview link, and the asset detail lists it under URLs.
  await expect(section.getByRole('link', { name: 'Preview' }).first()).toHaveAttribute('href', /\?preset=thumb$/)
  await page.goto(`/admin/p/${pid}/production/media/${(await up.json()).document._id}`)
  await page.getByRole('tab', { name: 'URLs' }).click()
  await expect(page.getByTestId('asset-url-presets').getByLabel('Preset card', { exact: true })).toHaveValue(/\?preset=card$/)

  // A visitor (no session) gets the preset, and 403 for free parameters; the signed-in Studio keeps them.
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  expect((await anon.get(`${path}?preset=card`)).status()).toBe(200)
  const refused = await anon.get(`${path}?w=300`)
  expect(refused.status()).toBe(403)
  expect((await refused.json()).error.code).toBe('image_presets_only')
  await anon.dispose()
  expect((await page.request.get(`${path}?w=300`)).status()).toBe(200)
})

test('near-duplicates: the upload warns, Review opens Similar images, the filter lists the pair', async ({ page, api }) => {
  test.slow()
  const pid = await newProject(api)
  const original = await picture(3).jpeg({ quality: 92 }).toBuffer()
  const first = await api.post(`/p/${pid}/v1/assets/images/production?filename=hero.jpg`, { data: original, headers: { 'content-type': 'image/jpeg' } })
  expect(first.status(), await first.text()).toBe(201)
  const heroId = (await first.json()).document._id as string

  await page.goto(`/admin/p/${pid}/production/media`)
  await page.getByTestId('media-upload-input').setInputFiles([{ name: 'hero-small.jpg', mimeType: 'image/jpeg', buffer: await sharp(original).resize(600).jpeg({ quality: 50 }).toBuffer() }])
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'hero-small.jpg looks like an image in the library' })
  await expect(toast).toBeVisible({ timeout: 15_000 })
  await expect(toast).toContainText('Uploaded anyway')
  await toast.getByRole('button', { name: 'Review' }).click()
  // Review opens the copy's page; its Similar tab lists the original.
  const dialog = page.getByTestId('asset-page')
  await expect(dialog.getByTestId('asset-detail-title')).toHaveText('hero-small.jpg')
  await dialog.getByTestId('asset-tab-similar').click()
  const similar = dialog.getByTestId('asset-similar')
  await expect(similar.getByTestId('asset-similar-item')).toHaveCount(1)
  await expect(similar.getByTestId('asset-similar-item')).toContainText('hero.jpg')
  await expect(similar.getByTestId('asset-similar-item')).toContainText('% alike')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('media-page')).toBeVisible()

  // An unrelated picture is not flagged.
  await page.getByTestId('media-upload-input').setInputFiles([{ name: 'other.png', mimeType: 'image/png', buffer: await picture(9).png().toBuffer() }])
  await expect(page.getByText('Uploaded other.png')).toBeVisible({ timeout: 15_000 })

  // TES-779: Filter › Look-alikes › Near-duplicates (one value: it applies at once).
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Look-alikes/ }).click()
  await page.getByRole('option', { name: /^Near-duplicates/ }).click()
  await expect(page).toHaveURL(/duplicates=1/)
  await expect(page.getByTestId('filter-chip-duplicates')).toContainText('Near-duplicates')
  await expect(page.getByRole('button', { name: /^hero\.jpg/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^hero-small\.jpg/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^other\.png/ })).toHaveCount(0)
  expect(await noHorizontalScroll(page)).toBe(true)

  // The original's full page lists the copy, and Show all filters the library to its look-alikes.
  await page.goto(`/admin/p/${pid}/production/media/${heroId}`)
  await page.getByTestId('asset-tab-similar').click()
  await expect(page.getByTestId('asset-similar-item')).toContainText('hero-small.jpg')
  await page.getByTestId('asset-similar').getByRole('link', { name: 'Show all' }).click()
  await expect(page).toHaveURL(new RegExp(`similarTo=${heroId}`))
  await expect(page.getByRole('button', { name: /^hero-small\.jpg/ })).toBeVisible()
})
