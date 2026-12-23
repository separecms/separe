// Image upload into an image field, then set the hotspot in the focal point and crop dialog.
import { fileURLToPath } from 'node:url'
import { test, expect, uid, groq, createDoc, openDoc } from '../support/fixtures.ts'

const PHOTO = fileURLToPath(new URL('../fixtures/e2e-photo.jpg', import.meta.url))

test('image: upload, then set the hotspot', async ({ page, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Pic ') })
  await openDoc(page, 'author', id)

  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Upload', exact: true }).click()
  await (await chooser).setFiles(PHOTO)
  await expect(page.getByText('800 × 500', { exact: false })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].avatar.asset._ref`, 'raw')).toMatch(/^image-[a-f0-9]+-800x500-jpg$/)

  await page.getByRole('button', { name: 'Focal point and crop' }).click()
  const dialog = page.getByRole('dialog', { name: 'Focal point and crop' })
  const canvas = dialog.getByTestId('hotspot-canvas')
  await expect(canvas.locator('img')).toBeVisible()
  const box = (await canvas.boundingBox())!
  // Focal point at 25% / 75%.
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75)
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })

  await expect.poll(async () => {
    const hs = await groq(api, `*[_id == "drafts.${id}"][0].avatar.hotspot`, 'raw')
    // The click lands on a whole pixel, so the stored point is within a percent of where it aimed.
    return !!hs && Math.abs(hs.x * 100 - 25) <= 1.5 && Math.abs(hs.y * 100 - 75) <= 1.5
  }).toBe(true)
})
