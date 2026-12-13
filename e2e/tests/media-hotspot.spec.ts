// TES-230: the media library's default focal point and crop for an image, used by image fields without their own.
import { test, expect, uid, createDoc, openDoc, studio, PID } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

test('media: set the default focal point by keyboard and save it; fields without their own use it; remove it', async ({ page, api }) => {
  const name = `${uid('focal-')}.png`
  const up = await api.post(`/p/${PID}/v1/assets/images/production?filename=${name}`, { data: png(120, 80), headers: { 'content-type': 'image/png' } })
  expect(up.ok()).toBeTruthy()
  const asset = (await up.json()).document as { _id: string }
  const detail = async () => (await (await api.get(`/p/${PID}/v1/assets/production/${asset._id}`)).json())

  await page.goto(studio(`/media/${asset._id}`))
  const section = page.getByTestId('asset-hotspot')
  await expect(section).toContainText('Centre (no focal point)')
  await section.getByRole('button', { name: 'Set' }).click()
  const dialog = page.getByRole('dialog', { name: 'Default focal point & crop' })
  const point = dialog.getByRole('slider', { name: 'Focal point' })
  await point.focus()
  await point.press('Shift+ArrowRight')
  await point.press('Shift+ArrowRight')
  await point.press('Shift+ArrowUp')
  await expect(point).toHaveAttribute('aria-valuetext', '70% from the left, 40% from the top')
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('asset-hotspot-summary')).toContainText('Focal point 70% × 40%')
  // The focal point is part of the file's details: nothing is written until Save.
  expect((await detail()).asset.hotspot).toBeUndefined()
  await page.getByTestId('asset-save').click()
  await expect(page.getByText('File details saved')).toBeVisible()
  const d = await detail()
  expect(d.asset.hotspot).toMatchObject({ x: 0.7, y: 0.4 })
  expect(d.urls.presets.thumbnail).toContain('rect=')

  // An image field without its own hotspot shows the library default.
  const doc = await createDoc(api, 'fieldShowcase', { title: uid('Focal '), cover: { _type: 'image', asset: { _type: 'reference', _ref: asset._id } } })
  await openDoc(page, 'fieldShowcase', doc)
  await page.getByRole('tab', { name: 'Content', exact: true }).click()
  await expect(page.locator('[data-path="cover"]')).toContainText('Focal point 70% × 40% · library default')

  // Remove the default again.
  await page.goto(studio(`/media/${asset._id}`))
  await page.getByTestId('asset-hotspot').getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('dialog', { name: 'Default focal point & crop' }).getByRole('button', { name: 'Remove default' }).click()
  await expect(page.getByTestId('asset-hotspot-summary')).toContainText('Centre (no focal point)')
  await page.keyboard.press('ControlOrMeta+s')
  await expect.poll(async () => (await detail()).asset.hotspot).toBeUndefined()
})
