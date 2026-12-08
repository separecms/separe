// TES-545: the Versions tab of the asset detail. A replaced image lists its earlier file; Restore runs a dry run (the
// documents that use the file), then makes the earlier file current again, and the post points at it. At 1280 and
// 375 px, without horizontal scroll. Every test works in its own project, so the demo project never changes.
import sharp from 'sharp'
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Versions ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  return pid
}
const png = (color: string) => sharp({ create: { width: 640, height: 400, channels: 3, background: color } }).png().toBuffer()
const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

/** A published post whose cover is v1, then replaced by v2 (the old file kept). */
async function replacedImage(api: APIRequestContext, pid: string) {
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=cover-v1.png`, { data: await png('#2b3fd8'), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  const v1 = (await up.json()).document._id as string
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'post-1', attributes: { _type: 'post', title: 'Hello', cover: { _type: 'image', asset: { _type: 'reference', _ref: v1 } } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'post-1' },
  ] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  const rep = await api.post(`/p/${pid}/v1/assets/production/${v1}/replace?filename=cover-v2.png`, { data: await png('#c2410c'), headers: { 'content-type': 'image/png' } })
  expect(rep.status(), await rep.text()).toBe(201)
  return { v1, v2: (await rep.json()).newId as string }
}
const coverOf = async (api: APIRequestContext, pid: string) => (await (await api.get(`/p/${pid}/v1/data/doc/production/post-1`)).json()).documents[0].cover.asset._ref as string

for (const width of [1280, 375]) {
  test(`asset detail at ${width} px: Versions lists the earlier file; Restore makes it current again`, async ({ page, api }, info) => {
    test.slow()
    await page.setViewportSize({ width, height: 900 })
    const pid = await newProject(api)
    const { v1, v2 } = await replacedImage(api, pid)

    await page.goto(`/admin/p/${pid}/production/media/${v2}`)
    const detail = page.getByTestId('asset-detail')
    await expect(detail.getByTestId('asset-detail-title')).toHaveText('cover-v2.png')
    await expect(detail).toContainText('1 earlier version')
    const tab = detail.getByTestId('asset-versions-tab')
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    const rows = detail.getByTestId('asset-version')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('cover-v2.png')
    await expect(rows.nth(0)).toContainText('Current')
    await expect(rows.nth(1)).toContainText('cover-v1.png')
    await expect(rows.nth(1)).toContainText(/Replaced/)
    await expect(rows.nth(1).getByRole('link', { name: 'View cover-v1.png' })).toBeVisible()
    expect(await noHorizontalScroll(page)).toBe(true)
    await page.screenshot({ path: info.outputPath(`versions-${width}.png`) })

    // Restore: the dry run names the published post, then the post uses v1 again.
    await rows.nth(1).getByRole('button', { name: 'Restore cover-v1.png' }).click()
    const dialog = page.getByRole('dialog', { name: 'Restore this version' })
    await expect(dialog.getByRole('radio', { name: /Everywhere, now/ })).toBeChecked()
    await expect(dialog).toContainText('Updates 1 published and 0 draft version(s)')
    expect(await noHorizontalScroll(page)).toBe(true)
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))))
    await page.screenshot({ path: info.outputPath(`restore-dialog-${width}.png`) })
    await dialog.getByTestId('restore-version-confirm').click()
    await expect(page.getByText('Restored in 1 document version(s)')).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/media/${v1}`))
    await expect(detail.getByTestId('asset-detail-title')).toHaveText('cover-v1.png')
    expect(await coverOf(api, pid)).toBe(v1)

    // The versions are now v1 (current), v2.
    await detail.getByTestId('asset-versions-tab').click()
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('cover-v1.png')
    await expect(rows.nth(0)).toContainText('Current')
    await expect(rows.nth(1)).toContainText('cover-v2.png')
  })
}

test('an image never replaced has no Versions tab; keyboard reaches Restore', async ({ page, api }) => {
  const pid = await newProject(api)
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=single.png`, { data: await png('#16a34a'), headers: { 'content-type': 'image/png' } })
  const single = (await up.json()).document._id as string
  await page.goto(`/admin/p/${pid}/production/media/${single}`)
  await expect(page.getByTestId('asset-detail-title')).toHaveText('single.png')
  await expect(page.getByTestId('asset-versions-tab')).toHaveCount(0)

  const { v2 } = await replacedImage(api, pid)
  await page.goto(`/admin/p/${pid}/production/media/${v2}`)
  const tab = page.getByTestId('asset-versions-tab')
  await tab.focus()
  await page.keyboard.press('Enter')
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  const restore = page.getByRole('button', { name: 'Restore cover-v1.png' })
  await restore.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Restore this version' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Restore this version' })).toHaveCount(0)
})
