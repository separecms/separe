// L2: gallery: multi upload, alt text in the list view, keyboard reorder, remove.
import { fileURLToPath } from 'node:url'
import { test, expect, keyboardReorder } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

const PHOTO = fileURLToPath(new URL('../fixtures/e2e-photo.jpg', import.meta.url))

test('gallery: upload several images, describe, reorder and remove', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Content')
  const gallery = page.locator('[data-path="photos"]')
  const photos = draft(api, id, '.photos[]{_type, alt, "ref": asset._ref}')

  const chooser = page.waitForEvent('filechooser')
  await gallery.getByRole('button', { name: 'Upload', exact: true }).click()
  await (await chooser).setFiles([PHOTO, PHOTO])
  await expect(gallery.getByRole('list', { name: 'Photos images' }).getByRole('button', { name: /^Edit Image/ })).toHaveCount(2, { timeout: 15_000 })
  await expect(gallery.getByText('2 without alt text')).toBeVisible()

  // List view: alt text inline.
  await gallery.getByRole('radio', { name: 'List view' }).click()
  await gallery.getByLabel('Alt text for image 1').fill('First')
  await gallery.getByLabel('Alt text for image 2').fill('Second')
  await poll(async () => (await photos())?.map((p: { alt?: string }) => p.alt)).toEqual(['First', 'Second'])
  const [first] = await photos()
  expect(first).toMatchObject({ _type: 'image', ref: expect.stringMatching(/^image-/) })

  // Keyboard reorder with the drag handle (Space, ↑, Space).
  await keyboardReorder(page, gallery.getByRole('button', { name: 'Reorder Second (position 2)' }), ['ArrowUp'])
  await poll(async () => (await photos())?.map((p: { alt?: string }) => p.alt)).toEqual(['Second', 'First'])

  await gallery.getByRole('button', { name: 'Remove image 2' }).click()
  await poll(async () => (await photos())?.map((p: { alt?: string }) => p.alt)).toEqual(['Second'])
})
