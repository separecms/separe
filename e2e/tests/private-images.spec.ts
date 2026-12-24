// TES-452: the demo handbook's covers and images are private files. A member sees them in the Studio through short-lived
// signed URLs (sized with transform parameters): the page cover, the gallery block's thumbnails, the gallery editor's
// tiles. The URLs do not work without their signature, and the page never scrolls sideways at 375 px. Read-only: the
// spec opens the seeded handbook page and changes nothing.
import { test, expect, openDoc } from '../support/fixtures.ts'
import { request, type Locator } from '@playwright/test'

const PAGE = 'handbook-images-and-media'

/** Every <img> under `scope` loaded (naturalWidth > 0) from a signed private URL. */
async function expectSignedImages(scope: Locator, min = 1) {
  const imgs = scope.locator('img')
  await expect.poll(() => imgs.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(min)
  for (const img of await imgs.all()) {
    await img.scrollIntoViewIfNeeded()
    await expect(img).toHaveAttribute('src', /\/files\/private\/[a-z0-9]+\/[a-f0-9]{40}-\d+x\d+\.jpg\?exp=\d+&sig=[\w-]+&w=\d+/)
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 15_000 }).toBe(true)
  }
}

test('a member sees the private cover and gallery images of a handbook page', async ({ page, baseURL }) => {
  await openDoc(page, 'handbook', PAGE)
  // The cover: a signed URL, sized for the page width.
  const cover = page.getByTestId('page-cover-image')
  await expect(cover).toBeVisible({ timeout: 15_000 })
  await expectSignedImages(page.getByTestId('page-cover'))
  const src = (await cover.getAttribute('src'))!
  expect(src).toContain('w=2000')

  // Without the signature the file does not exist for anyone, signed in or not; with it, it is never cached.
  const anon = await request.newContext({ baseURL })
  const unsigned = src.replace(/\?.*$/, '')
  expect((await anon.get(unsigned)).status()).toBe(403)
  const signed = await anon.get(src)
  expect(signed.status()).toBe(200)
  expect(signed.headers()['cache-control']).toBe('private, no-store')
  expect((await anon.get(`/images/${src.split('/files/private/')[1].replace(/\?.*$/, '').replace('/', '/production/')}`)).status()).toBe(404)
  await anon.dispose()

  // TES-979: the library offers public files here too, and says so. (Nothing is chosen.)
  await page.getByTestId('page-cover').hover()
  await page.getByRole('button', { name: 'Change cover' }).click()
  await page.getByRole('menuitem', { name: 'Choose from library' }).click()
  await expect(page.getByTestId('picker-public-files')).toContainText('Files without a lock are public')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('picker-public-files')).toHaveCount(0)

  // The gallery block of the body: its thumbnails, then the gallery editor's tiles.
  const gallery = page.getByTestId('pt-gallery-preview').first()
  await gallery.scrollIntoViewIfNeeded()
  await expectSignedImages(gallery, 3)
  const block = page.getByTestId('pt-block').filter({ has: gallery })
  await block.hover()
  await block.getByRole('button', { name: /^Edit / }).click()
  const sheet = page.getByTestId('pt-block-sheet')
  await expect(sheet.getByTestId('gallery-input')).toBeVisible()
  await expectSignedImages(sheet.getByTestId('gallery-input').getByRole('list'), 3)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()

  // 375 px: no sideways scrolling with the cover and the gallery on the page.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
})
