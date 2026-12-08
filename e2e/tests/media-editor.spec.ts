// TES-547: the image editor of the asset detail at 1280 and 375 px. Rotate right, crop at 1:1, move and resize the
// crop frame with the keyboard, preview the server's rendering with the documents that use the image, then save it
// as a new version: the published post points at the edited file and the old one is in Versions. Every test works in
// its own project, so the demo project never changes.
import sharp from 'sharp'
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

/** SEPARE_E2E_SHOTS=<dir> saves screenshots of the editor (reviews, docs). */
const SHOTS = process.env.SEPARE_E2E_SHOTS ?? ''

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Editor ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  return pid
}
/** 640 × 400: cobalt on the left, amber on the right. */
const halves = async () => sharp({ create: { width: 640, height: 400, channels: 3, background: '#2b3fd8' } })
  .composite([{ input: await sharp({ create: { width: 320, height: 400, channels: 3, background: '#f59e0b' } }).png().toBuffer(), left: 320, top: 0 }]).png().toBuffer()
const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
const settle = (page: import('@playwright/test').Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))))

async function publishedCover(api: APIRequestContext, pid: string) {
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=cover.png`, { data: await halves(), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  const id = (await up.json()).document._id as string
  const meta = await api.patch(`/p/${pid}/v1/assets/production/${id}`, { data: { altText: 'Two colours side by side' } })
  expect(meta.ok(), await meta.text()).toBeTruthy()
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'post-1', attributes: { _type: 'post', title: 'Hello', cover: { _type: 'image', asset: { _type: 'reference', _ref: id } } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'post-1' },
  ] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  return id
}
const coverOf = async (api: APIRequestContext, pid: string) => (await (await api.get(`/p/${pid}/v1/data/doc/production/post-1`)).json()).documents[0].cover.asset._ref as string

for (const width of [1280, 375]) {
  test(`image editor at ${width} px: rotate, crop 1:1 with the keyboard, preview, save as a new version`, async ({ page, api }, info) => {
    test.slow()
    await page.setViewportSize({ width, height: 900 })
    const pid = await newProject(api)
    const id = await publishedCover(api, pid)

    await page.goto(`/admin/p/${pid}/production/media/${id}`)
    const detail = page.getByTestId('asset-detail')
    await expect(detail.getByTestId('asset-detail-title')).toHaveText('cover.png')
    // Desktop: the Edit button in the header; phones: the ⋯ menu.
    if (width >= 640) await detail.getByTestId('asset-edit-image').click()
    else {
      await detail.getByRole('button', { name: 'Asset actions' }).click()
      await page.getByRole('menuitem', { name: 'Edit image…' }).click()
    }
    const editor = page.getByRole('dialog', { name: 'Edit image' })
    await expect(editor.getByTestId('editor-crop-size')).toHaveText('640 × 400 px')
    await expect(editor.getByRole('button', { name: 'Preview' })).toBeDisabled()

    // Rotate right: the image is 400 × 640 now.
    await editor.getByRole('button', { name: 'Rotate right' }).click()
    await expect(editor.getByTestId('editor-crop-size')).toHaveText('400 × 640 px')
    // 1:1: the largest square, centred.
    await editor.getByTestId('editor-ratio').click()
    await page.getByRole('option', { name: '1:1' }).click()
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await expect(editor.getByTestId('editor-ratio')).toBeFocused() // the select hands focus back before the frame takes it
    await expect(editor.getByTestId('editor-crop-size')).toHaveText('400 × 400 px from 400 × 640')
    // Keyboard: move the frame down (Shift = 10 %), then shrink it from its bottom right corner; it stays square.
    const frame = editor.getByTestId('editor-crop')
    await frame.focus()
    await expect(frame).toBeFocused()
    const top0 = await frame.evaluate((el) => (el as HTMLElement).style.top)
    await page.keyboard.press('Shift+ArrowDown')
    await expect.poll(() => frame.evaluate((el) => (el as HTMLElement).style.top)).not.toBe(top0)
    await editor.getByTestId('editor-handle-se').focus()
    await expect(editor.getByTestId('editor-handle-se')).toBeFocused()
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
    await expect(editor.getByTestId('editor-crop-size')).toHaveText(/^(\d+) × \1 px from 400 × 640$/)
    const cropText = await editor.getByTestId('editor-crop-size').textContent()
    const side = Number(/^(\d+)/.exec(cropText ?? '')![1])
    expect(side).toBeLessThan(400)
    expect(await noHorizontalScroll(page)).toBe(true)
    await settle(page)
    await page.screenshot({ path: SHOTS ? `${SHOTS}/editor-${width}.png` : info.outputPath(`editor-${width}.png`) })

    // Preview: the server's rendering, its size, and the published post that uses the image.
    await editor.getByRole('button', { name: 'Preview' }).click()
    const review = page.getByRole('dialog', { name: 'Review the edit' })
    await expect(review.getByTestId('editor-preview')).toBeVisible()
    await expect(review.getByTestId('editor-result-size')).toHaveText(`${side} × ${side} px`)
    await expect(review.getByRole('radio', { name: /Everywhere, now/ })).toBeChecked()
    await expect(review).toContainText('Updates 1 published and 0 draft version(s)')
    expect(await noHorizontalScroll(page)).toBe(true)
    await settle(page)
    await page.screenshot({ path: SHOTS ? `${SHOTS}/editor-review-${width}.png` : info.outputPath(`editor-review-${width}.png`) })

    // Save: a new version; the detail opens it, the post uses it, the old file is in Versions.
    await review.getByTestId('editor-save').click()
    await expect(page.getByText('Saved as a new version in 1 document version(s)')).toBeVisible()
    await expect(page).not.toHaveURL(new RegExp(`/media/${id}`))
    const newId = await coverOf(api, pid)
    expect(newId).not.toBe(id)
    await expect(page).toHaveURL(new RegExp(`/media/${newId}`))
    const fresh = (await (await api.get(`/p/${pid}/v1/assets/production/${newId}?history=0`)).json())
    expect(fresh.asset.metadata.dimensions).toMatchObject({ width: side, height: side })
    expect(fresh.asset.altText).toBe('Two colours side by side')
    await detail.getByTestId('asset-versions-tab').click()
    await expect(detail.getByTestId('asset-version')).toHaveCount(2)
    await expect(detail.getByTestId('asset-version').nth(1)).toContainText('cover.png')
  })
}

test('image editor: no Edit for SVG images', async ({ page, api }) => {
  const pid = await newProject(api)
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=mark.svg`, { data: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>', headers: { 'content-type': 'image/svg+xml' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  await page.goto(`/admin/p/${pid}/production/media/${(await up.json()).document._id}`)
  const detail = page.getByTestId('asset-detail')
  await expect(detail.getByTestId('asset-detail-title')).toHaveText('mark.svg')
  await expect(detail.getByTestId('asset-edit-image')).toHaveCount(0)
  await detail.getByRole('button', { name: 'Asset actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Replace file…' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Edit image…' })).toHaveCount(0)
})
