// OO (media reliability): the media library follows changes made elsewhere without a reload (live events), the asset
// details keep unsaved edits when the asset changes elsewhere, and an image field shows the alt text it inherits
// from the media library (empty field) until the editor overrides it.
import { test, expect, uid, groq, studio, createDoc, openDoc, PID, allFields } from '../support/fixtures.ts'
import type { APIRequestContext } from '@playwright/test'
import { png } from '../support/png.ts'

async function upload(api: APIRequestContext, name: string, w = 64, h = 40) {
  const res = await api.post(`/p/${PID}/v1/assets/images/production?filename=${encodeURIComponent(name)}`, { data: png(w, h), headers: { 'content-type': 'image/png' } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).document as { _id: string }
}
const patchAsset = async (api: APIRequestContext, id: string, body: Record<string, unknown>) => {
  const res = await api.patch(`/p/${PID}/v1/assets/production/${id}`, { data: body })
  expect(res.ok(), await res.text()).toBeTruthy()
}

test('media live: an asset added through the API appears without a reload; its new alt text shows on the open file page', async ({ page, api }) => {
  const tag = uid('live-')
  await page.goto(studio(`/media?q=${tag}`))
  await expect(page.getByTestId('media-page')).toBeVisible()
  await expect(page.getByRole('button', { name: new RegExp(`^${tag}-a\\.png`) })).toHaveCount(0)

  const a = await upload(api, `${tag}-a.png`)
  const tile = page.getByRole('button', { name: new RegExp(`^${tag}-a\\.png`) })
  await expect(tile).toBeVisible({ timeout: 15_000 })

  await tile.click()
  const dialog = page.getByTestId('asset-page')
  const alt = dialog.locator('#asset-alt')
  await expect(alt).toHaveValue('')
  await patchAsset(api, a._id, { altText: 'Set by an agent' })
  await expect(alt).toHaveValue('Set by an agent', { timeout: 15_000 })

  // Unsaved edits are kept when the asset changes elsewhere; saving sends only the edited field.
  await dialog.locator('#asset-title').fill('My title')
  await patchAsset(api, a._id, { description: 'Written elsewhere' })
  await expect(dialog.getByTestId('asset-changed-elsewhere')).toBeVisible({ timeout: 15_000 })
  await expect(dialog.locator('#asset-title')).toHaveValue('My title')
  await dialog.getByTestId('asset-save').click()
  await expect(page.getByText('File details saved')).toBeVisible()
  await expect.poll(() => groq(api, '*[_id == $id][0]{title, description, altText}', 'raw', { id: a._id }))
    .toEqual({ title: 'My title', description: 'Written elsewhere', altText: 'Set by an agent' })
  await expect(dialog.getByTestId('asset-changed-elsewhere')).toHaveCount(0)
  await expect(dialog.locator('#asset-desc')).toHaveValue('Written elsewhere')
})

test('image field: an empty alt shows the media library\'s alt text, follows its changes, and can be overridden and cleared', async ({ page, api }) => {
  const asset = await upload(api, `${uid('alt-')}.png`, 80, 50)
  await patchAsset(api, asset._id, { altText: 'Library alt text' })
  // A German post: the English-only library alt text applies (fallback to the default locale).
  const id = await createDoc(api, 'post', { title: uid('Alt inheritance '), _lang: 'de', mainImage: { _type: 'image', asset: { _type: 'reference', _ref: asset._id } } })
  await openDoc(page, 'post', id)
  await allFields(page) // the post's image is in its sidebar; All fields has it in the form
  const field = page.locator('[data-path="mainImage.alt"]').first()
  const inherited = field.getByTestId('inherited-alt')
  await expect(inherited).toContainText('From the media library')
  await expect(inherited).toContainText('Library alt text')
  await expect(page.getByText('Alt text is required for accessibility')).toHaveCount(0)
  // Changed in the library (here through the API): the field follows without a reload.
  await patchAsset(api, asset._id, { altText: 'Updated library alt' })
  await expect(inherited).toContainText('Updated library alt', { timeout: 15_000 })

  await inherited.getByRole('button', { name: 'Override' }).click()
  const input = field.locator('textarea').first() // an overridden alt wraps, like the library's
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('placeholder', 'Updated library alt')
  await input.fill('Only in this post')
  await expect(field.getByTestId('alt-override')).toContainText('Overrides the media library')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0]{"own": mainImage.alt, "alt": separe::imageAlt(mainImage, _lang)}`, 'raw'))
    .toEqual({ own: 'Only in this post', alt: 'Only in this post' })
  await field.getByRole('button', { name: "Use the library's alt text" }).click()
  await expect(inherited).toContainText('Updated library alt')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0]{"own": mainImage.alt, "alt": separe::imageAlt(mainImage, _lang)}`, 'raw'))
    .toEqual({ own: null, alt: 'Updated library alt' })
  await expect(page.getByText('Alt text is required for accessibility')).toHaveCount(0)
})

for (const width of [1280, 375]) {
  test(`image field: clicking the image opens the quick look; saved alt text shows in the field (${width} px)`, async ({ page, api }) => {
    await page.setViewportSize({ width, height: width < 500 ? 812 : 900 })
    const name = `${uid('details-')}.png`
    const asset = await upload(api, name, 90, 60)
    const id = await createDoc(api, 'post', { title: uid('Details '), _lang: 'en', mainImage: { _type: 'image', asset: { _type: 'reference', _ref: asset._id } } })
    await openDoc(page, 'post', id)
    await allFields(page) // the post's image is in its sidebar; All fields has it in the form
    const field = page.locator('[data-path="mainImage.alt"]').first()
    await expect(field.locator('input')).toBeVisible() // no library alt yet: a plain input
    await page.getByTestId('image-details').click()
    const dialog = page.getByRole('dialog', { name: 'File details' })
    await expect(dialog.getByTestId('asset-detail-title')).toHaveText(name)
    for (const tab of ['File', 'Usage', 'URLs', 'History']) await expect(dialog.getByRole('tab', { name: tab })).toBeVisible()
    await dialog.locator('#asset-alt').fill('Saved in the details')
    await dialog.locator('#asset-title').fill('Details title')
    await dialog.getByTestId('asset-save').click()
    await expect(page.getByText('File details saved')).toBeVisible()
    if (width < 500) expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(field.getByTestId('inherited-alt')).toContainText('Saved in the details')
    // Focal point and crop stays its own button; the menu links to the media library.
    await page.getByRole('button', { name: 'More image actions' }).click()
    await expect(page.getByRole('menuitem', { name: 'Open in media library' })).toHaveAttribute('href', new RegExp(`/media/${asset._id}$`))
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Focal point and crop' })).toBeVisible()
  })
}
