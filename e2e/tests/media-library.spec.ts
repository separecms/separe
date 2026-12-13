// WS-P: media library. The file page (TES-837) and the quick look of an image field, alt text editing, SVG and PDF uploads with previews,
// the upload-date filter, list view, and the 375 px layout. Animated GIFs: the tile badge, play on hover, Play/Pause in
// the preview (paused under reduced motion), the Details line, the edit refusal and the URLs note, also at 375 px.
import type { APIRequestContext, Page } from '@playwright/test'
import sharp from 'sharp'
import { test, expect, uid, groq, studio, createDoc, openDoc, PID } from '../support/fixtures.ts'

const svg = (tag: string, color = '#6366f1') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" width="120" height="80" onload="alert(1)"><script>alert(2)</script><rect id="r-${tag}" width="120" height="80" rx="12" fill="${color}"/></svg>`

/** A small, valid 3-page PDF (pdf.js renders it for the thumbnail). */
function pdf(title: string): Buffer {
  const objs: string[] = []
  const add = (s: string) => objs.push(s)
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add('<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>')
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let i = 1; i <= 3; i++) {
    const content = `0.3 0.3 0.9 rg 0 0 612 792 re f 1 1 1 rg BT /F1 40 Tf 60 650 Td (Page ${i}) Tj ET`
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${4 + (i - 1) * 2 + 1} 0 R >>`)
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  add(`<< /Title (${title}) >>`)
  let out = '%PDF-1.7\n'
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const x = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${x}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

async function uploadSvg(api: APIRequestContext, name: string) {
  const res = await api.post(`/p/${PID}/v1/assets/images/production?filename=${encodeURIComponent(name)}`, { data: Buffer.from(svg(uid())), headers: { 'content-type': 'image/svg+xml' } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).document as { _id: string }
}

/** A 3-frame animated GIF (400 ms a frame) with a unique first colour, so every run uploads a new asset. */
async function uploadGif(api: APIRequestContext, name: string) {
  const first = `#${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}`
  const frames = await Promise.all([first, '#2563eb', '#16a34a'].map((c) => sharp({ create: { width: 96, height: 64, channels: 3, background: c } }).png().toBuffer()))
  const gif = await sharp(frames, { join: { animated: true } }).gif({ delay: [400, 400, 400], loop: 0 }).toBuffer()
  const res = await api.post(`/p/${PID}/v1/assets/images/production?filename=${encodeURIComponent(name)}`, { data: gif, headers: { 'content-type': 'image/gif' } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).document as { _id: string }
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => Math.max(...[document.documentElement, ...document.querySelectorAll('[data-testid=media-page], [data-testid=asset-detail]')].map((el) => el.scrollWidth - el.clientWidth)))
  expect(overflow).toBeLessThanOrEqual(1)
}

test('media: a file opens as a page; edit alt text and save; ← / → step through the list; Back keeps the library', async ({ page, api }) => {
  const name = `${uid('badge-')}.svg`
  const asset = await uploadSvg(api, name)
  await page.goto(studio(`/media?q=${encodeURIComponent(name)}`))
  await page.getByRole('button', { name: new RegExp(`^${name}`) }).click()
  const detail = page.getByTestId('asset-page')
  await expect(detail.getByTestId('asset-detail-title')).toHaveText(name)
  await expect(page).toHaveURL(new RegExp(`/media/${asset._id}\\?q=`))
  // The sanitizer's report and the file facts.
  await expect(detail.getByText(/Made safe on upload: removed <script>/)).toBeVisible()
  await expect(detail.getByTestId('asset-facts')).toContainText('Vector')
  await expect(detail.getByTestId('asset-facts')).toContainText('120 × 80 px')

  // One save for the details: unsaved until Save (or ⌘S).
  const alt = detail.locator('#asset-alt') // default locale (the seed has several: one input per locale)
  await alt.fill('Indigo badge')
  await expect(detail.getByTestId('asset-save-bar')).toContainText('Unsaved changes')
  await detail.getByTestId('asset-save').click()
  await expect(page.getByText('File details saved')).toBeVisible()
  await expect.poll(() => groq(api, '*[_id == $id][0].altText', 'raw', { id: asset._id })).toBe('Indigo badge')

  await detail.getByRole('tab', { name: 'URLs' }).click()
  await expect(detail.getByTestId('asset-url-original')).toHaveValue(new RegExp(`${asset._id.split('-')[1]}-120x80\\.svg$`))

  // Back to the library keeps its search.
  await detail.getByTestId('asset-back').click()
  await expect(page).toHaveURL(/\/media\?q=/)
  await expect(page.getByRole('textbox', { name: 'Search assets' })).toHaveValue(name)

  // In the full library, ← / → step through the grid order; Esc goes back with the file focused.
  await page.goto(studio('/media'))
  await page.getByTestId('media-page').locator('[data-index="0"]').click()
  await expect(page.getByTestId('asset-nav-position')).toHaveText(/^1 \/ \d+$/)
  const first = await page.getByTestId('asset-detail-title').textContent()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('asset-nav-position')).toHaveText(/^2 \/ \d+$/)
  await expect(page.getByTestId('asset-detail-title')).not.toHaveText(first!)
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('asset-detail-title')).toHaveText(first!)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('media-page')).toBeVisible()
  await expect(page.getByTestId('media-page').locator('[data-index="0"]')).toBeFocused()

  // The old link (?asset=) opens the page.
  await page.goto(studio(`/media?asset=${asset._id}`))
  await expect(page).toHaveURL(new RegExp(`/media/${asset._id}`))
  await expect(page.getByTestId('asset-detail-title')).toHaveText(name)
})

// TES-837: the quick look of an image field (the same sections and form as the page) links to the full page.
test('media: the quick look of an image field saves its details and opens the full page', async ({ page, api }) => {
  const name = `${uid('quick-')}.svg`
  const asset = await uploadSvg(api, name)
  const id = await createDoc(api, 'post', { title: uid('Quick look '), _lang: 'en', mainImage: { _type: 'image', asset: { _type: 'reference', _ref: asset._id } } })
  await openDoc(page, 'post', id)
  await page.getByTestId('image-details').click()
  const dialog = page.getByRole('dialog', { name: 'File details' })
  await expect(dialog.getByTestId('asset-detail-title')).toHaveText(name)
  await expect(dialog.getByTestId('asset-detail')).toHaveAttribute('data-variant', 'dialog')
  for (const tab of ['Details', 'File', 'Usage', 'URLs', 'History']) await expect(dialog.getByRole('tab', { name: tab })).toBeVisible()
  await dialog.locator('#asset-title').fill('Quick title')
  await dialog.getByTestId('asset-save').click()
  await expect(page.getByText('File details saved')).toBeVisible()
  await expect.poll(() => groq(api, '*[_id == $id][0].title', 'raw', { id: asset._id })).toBe('Quick title')
  await dialog.getByTestId('asset-open-page').click()
  await expect(page).toHaveURL(new RegExp(`/media/${asset._id}`))
  await expect(page.getByTestId('asset-page').locator('#asset-title')).toHaveValue('Quick title')
})

// TES-802: the tile's usage badge ("Used in N documents"): always in Classic; in Calm only on hover or keyboard focus.
test('media: a tile shows how many documents use it; in Calm only on hover or keyboard focus', async ({ page }) => {
  await page.goto(studio('/media?usage=used'))
  await expect(page.getByRole('heading', { name: 'Media', level: 1 })).toBeVisible()
  const tile = page.locator('[data-asset-id]').filter({ has: page.getByTestId('asset-usage') }).first()
  const badge = tile.getByTestId('asset-usage')
  await expect(badge).toHaveAttribute('title', /^Used in \d+ documents?$/)
  await expect(badge).toHaveCSS('opacity', '1')

  await page.evaluate(() => localStorage.setItem('separe.look', 'calm'))
  try {
    await page.reload()
    await expect(badge).toHaveCSS('opacity', '0')
    await tile.hover()
    await expect(badge).toHaveCSS('opacity', '1')
    await page.mouse.move(0, 0)
    await expect(badge).toHaveCSS('opacity', '0')
    await tile.getByRole('button').first().focus()
    await expect(badge).toHaveCSS('opacity', '1')
  } finally { await page.evaluate(() => localStorage.removeItem('separe.look')) }
})

test('media: upload an SVG and a PDF; sanitized vector, PDF pages and first-page preview', async ({ page, api }) => {
  const tag = uid()
  await page.goto(studio('/media'))
  await page.getByTestId('media-upload-input').setInputFiles([
    { name: `logo-${tag}.svg`, mimeType: 'image/svg+xml', buffer: Buffer.from(svg(tag, '#ec4899')) },
    { name: `report-${tag}.pdf`, mimeType: 'application/pdf', buffer: pdf(`Report ${tag}`) },
  ])
  await expect(page.getByText(`Uploaded report-${tag}.pdf`)).toBeVisible({ timeout: 15_000 })
  const stored = await groq(api, '*[_type == "separe.imageAsset" && originalFilename == $n][0]{extension, "removed": metadata.sanitized.removedElements}', 'raw', { n: `logo-${tag}.svg` })
  expect(stored).toEqual({ extension: 'svg', removed: ['script'] })
  // The served SVG has neither the script nor the handler.
  const doc = await groq(api, '*[originalFilename == $n][0]{url}', 'raw', { n: `logo-${tag}.svg` })
  const body = await (await api.get(new URL(doc.url).pathname)).text()
  expect(body).not.toMatch(/script|onload/)

  await page.getByRole('textbox', { name: 'Search assets' }).fill(`report-${tag}`)
  await page.getByRole('button', { name: new RegExp(`^report-${tag}\\.pdf`) }).click()
  const dialog = page.getByTestId('asset-page')
  await expect(dialog.getByTestId('asset-facts')).toContainText('PDF')
  await expect(dialog.getByTestId('asset-facts')).toContainText(`Report ${tag}`)
  await expect(dialog.getByText('3 pages').first()).toBeVisible()
  // pdf.js renders page 1 in the browser; the server stores it as the thumbnail.
  await expect(dialog.getByRole('img', { name: /^First page of/ })).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => groq(api, '*[originalFilename == $n][0].metadata.thumbnail.width', 'raw', { n: `report-${tag}.pdf` }), { timeout: 15_000 }).toBeGreaterThan(0)
})

// TES-812: a damaged image is refused with the server's message and hint, not "Internal server error".
test('media: a damaged image upload says the file is not a readable image', async ({ page }) => {
  const full = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#0ea5e9' } }).png().toBuffer()
  const name = `${uid('broken-')}.png`
  await page.goto(studio('/media'))
  await page.getByTestId('media-upload-input').setInputFiles([{ name, mimeType: 'image/png', buffer: full.subarray(0, Math.floor(full.length / 2)) }])
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: `Upload failed: ${name}` })
  await expect(toast).toBeVisible({ timeout: 15_000 })
  await expect(toast).toContainText('The file is not a readable image')
  await expect(toast).toContainText('export it again, or upload another file')
  await expect(toast).not.toContainText('Internal server error')
})

test('media: upload date filter, kind filter and list view', async ({ page, api }) => {
  const name = `${uid('dated-')}.svg`
  await uploadSvg(api, name)
  await page.goto(studio('/media'))
  // TES-779: the upload date is a filter of the list header; its chip has the presets and the calendar.
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Uploaded(?! by)/ }).click()
  await page.getByRole('option', { name: 'Last 7 days' }).click()
  await expect(page).toHaveURL(/date=7d/)
  await expect(page.getByTestId('date-filter')).toContainText('Last 7 days')
  await page.getByRole('textbox', { name: 'Search assets' }).fill(name)
  await expect(page.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible()
  // A range in the past matches nothing; the empty state offers to clear the filters.
  await page.goto(studio(`/media?date=custom&from=2001-01-01&to=2001-01-31&q=${name}`))
  await expect(page.getByTestId('date-filter')).toContainText('Jan 1 – 31, 2001')
  await expect(page.getByText('No matching files')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible()
  // The kind filters on the server.
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Kind/ }).click()
  await page.getByRole('option', { name: /^Vectors/ }).click()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/kind=vector/)
  await expect(page.getByTestId('filter-chip-kind')).toContainText('Vectors')
  // List view (in Display): columns, and the choice lives in the URL.
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-layout-list').click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/view=list/)
  const table = page.getByTestId('media-list')
  for (const col of ['Name', 'Kind', 'Size', 'Dimensions', 'Uploaded']) await expect(table.getByRole('columnheader', { name: col })).toBeVisible()
  await expect(table.getByRole('row').filter({ hasText: name })).toContainText('Vector')
  // TES-797: the list layout's Group by and Properties (columns), in the URL.
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-display-group').click()
  await page.getByRole('option', { name: 'Kind' }).click()
  await page.getByTestId('list-prop-dimensions').click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/group=kind/)
  await expect(page).toHaveURL(/props=/)
  await expect(table.getByTestId('table-group')).toHaveCount(1)
  await expect(table.getByTestId('table-group')).toContainText('Vector')
  await expect(table.getByRole('columnheader', { name: 'Dimensions' })).toHaveCount(0)
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-display-reset-view').click()
  await page.getByTestId('list-layout-grid').click()
  await page.keyboard.press('Escape')
  await expect(page).not.toHaveURL(/group=|props=/)
})

test('media: an animated GIF shows a badge, plays on hover, and has Play/Pause in the preview', async ({ page, api }) => {
  const name = `${uid('pan-')}.gif`
  const asset = await uploadGif(api, name)
  await page.goto(studio(`/media?q=${encodeURIComponent(name)}`))
  const tile = page.locator(`[data-asset-id="${asset._id}"]`)
  const thumb = tile.locator('img')
  await expect(tile.getByTestId('asset-animated-badge')).toHaveText('GIF')
  // The first frame until hovered (fm=png is the one transform an animation takes), the animation while hovered.
  await expect(thumb).toHaveAttribute('data-playing', 'false')
  await expect(thumb).toHaveAttribute('src', /fm=png/)
  await tile.getByRole('button', { name: new RegExp(`^${name}`) }).hover()
  await expect(thumb).toHaveAttribute('data-playing', 'true')
  await expect(thumb).toHaveAttribute('src', /auto=format/)
  await page.mouse.move(0, 0)
  await expect(thumb).toHaveAttribute('data-playing', 'false')

  await tile.getByRole('button', { name: new RegExp(`^${name}`) }).click()
  const dialog = page.getByTestId('asset-page')
  const preview = dialog.getByTestId('asset-preview').locator('img')
  const toggle = dialog.getByTestId('asset-animation-toggle')
  await expect(toggle).toHaveAccessibleName('Pause animation')
  await expect(preview).toHaveAttribute('data-playing', 'true')
  await toggle.click()
  await expect(toggle).toHaveAccessibleName('Play animation')
  await expect(preview).toHaveAttribute('data-playing', 'false')
  await expect(preview).toHaveAttribute('src', /fm=png/)
  await toggle.press('Enter') // keyboard
  await expect(toggle).toHaveAccessibleName('Pause animation')
  await expect(dialog.getByTestId('asset-animation-controls')).toContainText('3 frames · 1.2 s')
  await expect(dialog.getByTestId('asset-facts')).toContainText('3 frames, duration 1.2 s')
  // The editor refuses animations, and says why next to the disabled button.
  await expect(dialog.getByTestId('asset-edit-image')).toHaveCount(0)
  await dialog.getByTestId('asset-edit-image-disabled').focus() // keyboard: the reason shows on focus
  await expect(page.getByRole('tooltip')).toContainText('Animated images cannot be edited')
  await dialog.getByRole('tab', { name: 'URLs' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog.getByTestId('asset-url-animated-note')).toContainText('Animated images are served as uploaded; size parameters do not apply.')
  await expect(dialog.getByTestId('asset-url-built')).toHaveCount(0)
})

test('media: with prefers-reduced-motion the preview of an animation starts paused', async ({ page, api }) => {
  const name = `${uid('calm-')}.gif`
  const asset = await uploadGif(api, name)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(studio(`/media/${asset._id}`))
  const dialog = page.getByTestId('asset-page')
  await expect(dialog.getByTestId('asset-animation-toggle')).toHaveAccessibleName('Play animation')
  await expect(dialog.getByTestId('asset-preview').locator('img')).toHaveAttribute('data-playing', 'false')
})

test.describe('phone width, touch', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })
  test('media: an animated GIF at 375 px: a tap on the badge plays it, the preview toggles', async ({ page, api }) => {
    const name = `${uid('pan-phone-')}.gif`
    const asset = await uploadGif(api, name)
    await page.goto(studio(`/media?q=${encodeURIComponent(name)}`))
    const tile = page.locator(`[data-asset-id="${asset._id}"]`)
    const badge = tile.getByTestId('asset-animated-badge')
    await expect(badge).toBeVisible()
    await badge.tap() // no hover on touch screens: the badge plays it
    await expect(tile.locator('img')).toHaveAttribute('data-playing', 'true')
    await expect(badge).toHaveAttribute('aria-pressed', 'true')
    await noHorizontalScroll(page)
    await page.goto(studio(`/media/${asset._id}`))
    const dialog = page.getByTestId('asset-page')
    const toggle = dialog.getByTestId('asset-animation-toggle')
    await expect(toggle).toBeVisible()
    await expect(toggle).toHaveAccessibleName('Pause animation')
    await toggle.tap()
    await expect(dialog.getByTestId('asset-preview').locator('img')).toHaveAttribute('data-playing', 'false')
    await noHorizontalScroll(page)
  })
})

test.describe('phone width', () => {
  test.use({ viewport: { width: 375, height: 812 } })
  test('media: library and the file page fit 375 px', async ({ page, api }) => {
    const name = `${uid('phone-')}.svg`
    const asset = await uploadSvg(api, name)
    await page.goto(studio('/media'))
    await expect(page.getByRole('heading', { name: 'Media' })).toBeVisible()
    await noHorizontalScroll(page)
    await page.goto(studio(`/media/${asset._id}?view=list`))
    await expect(page.getByTestId('asset-detail-title')).toHaveText(name)
    await noHorizontalScroll(page)
    await page.goto(studio('/media?view=list'))
    await expect(page.getByTestId('media-list')).toBeVisible()
    await noHorizontalScroll(page)
  })
})
