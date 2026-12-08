// TES-386: the video field (Field showcase › Content › Clip). Upload a video made in the browser (MediaRecorder, so no
// fixture file and no ffmpeg), capture a poster frame from the player, add a WebVTT track, set alt text and playback
// hints; paste a YouTube link (embed resolver mocked) and an HLS link; and the same input at 375 px.
import type { Page } from '@playwright/test'
import { test, expect } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

/** A short WebM recorded from a canvas in the page (Chromium plays VP8/VP9, not H.264). */
async function recordWebm(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 160; canvas.height = 90
    const ctx = canvas.getContext('2d')!
    const stream = canvas.captureStream(15)
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' })
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => chunks.push(e.data)
    const done = new Promise((r) => { rec.onstop = r })
    rec.start()
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = `hsl(${i * 30} 70% 50%)`; ctx.fillRect(0, 0, 160, 90)
      await new Promise((r) => setTimeout(r, 60))
    }
    rec.stop()
    await done
    const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer())
    let s = ''
    for (const b of buf) s += String.fromCharCode(b)
    return btoa(s)
  })
  return Buffer.from(b64, 'base64')
}

const noHorizontalScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)

test('video: upload, poster frame, WebVTT track, alt text, playback hints, remove', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Content')
  const clip = page.locator('[data-path="clip"]')
  const value = draft(api, id, '.clip')
  await expect(clip.getByText('Drag a video here')).toBeVisible()

  await clip.locator('input[type=file][accept="video/*"]').setInputFiles({ name: 'clip.webm', mimeType: 'video/webm', buffer: await recordWebm(page) })
  await poll(async () => (await value())?.asset?._ref ?? '').toMatch(/^file-/)
  expect((await value()).mimeType).toBe('video/webm')
  // The browser fills the frame size the header probe could not read.
  const player = clip.getByTestId('video-player')
  await expect(player).toBeVisible()
  await poll(async () => (await value())?.width).toBe(160)

  // Poster: the current frame of the player, uploaded as an image.
  await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await clip.getByRole('button', { name: 'Use current frame' }).click()
  await poll(async () => (await value())?.poster?.asset?._ref ?? '').toMatch(/^image-/)
  expect(typeof (await value()).posterTime).toBe('number')
  await expect(clip.getByTestId('video-poster').locator('img')).toBeVisible()

  // A WebVTT track: the language comes from the file name; the first track is the default.
  await clip.getByTestId('video-track-file').setInputFiles({ name: 'clip.sk.vtt', mimeType: 'text/vtt', buffer: Buffer.from('WEBVTT\n\n00:00.000 --> 00:00.500\nAhoj\n') })
  await poll(async () => (await value())?.tracks?.map((t: any) => [t.kind, t.lang, t.default])).toEqual([['subtitles', 'sk', true]])
  await clip.getByRole('combobox', { name: 'Track kind' }).click()
  await page.getByRole('option', { name: 'Captions' }).click()
  await poll(async () => (await value())?.tracks?.[0]?.kind).toBe('captions')

  // Alt text and playback hints (autoplay mutes the video).
  await clip.getByRole('textbox', { name: 'Alternative text' }).fill('A colour test pattern')
  await clip.getByRole('switch', { name: 'Autoplay' }).click()
  await poll(async () => { const v = await value(); return [v?.alt, v?.autoplay, v?.muted] }).toEqual(['A colour test pattern', true, true])
  await expect(clip.getByRole('switch', { name: 'Muted' })).toBeDisabled()

  // The GROQ helpers resolve what the editor set.
  const resolved = await draft(api, id, '{"src": separe::videoSrc(clip), "poster": separe::videoPoster(clip), "tracks": separe::videoTracks(clip)}')()
  expect(resolved.src).toMatch(/\/files\/.+\.webm$/)
  expect(resolved.poster).toMatch(/\/images\/.+\?w=160&auto=format$/)
  expect(resolved.tracks).toEqual([expect.objectContaining({ kind: 'captions', srclang: 'sk', default: true })])

  await clip.getByRole('button', { name: 'More video actions' }).click()
  await page.getByRole('menuitem', { name: 'Remove video' }).click()
  await poll(value).toBeNull()
  await expect(clip.getByText('Drag a video here')).toBeVisible()
})

test('video: a YouTube link goes through the embed resolver; an HLS link is kept as a stream', async ({ page, api }) => {
  const url = 'https://www.youtube.com/watch?v=e2eVideo01'
  await page.route('**/v1/projects/*/embed/resolve', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ embed: { _type: 'embed', url, provider: 'YouTube', title: 'E2E clip', thumbnailUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', html: '<iframe src="https://www.youtube.com/embed/e2eVideo01"></iframe>', width: 640, height: 360 } }),
  }))
  const id = await openShowcase(page, api, 'Content')
  const clip = page.locator('[data-path="clip"]')
  const value = draft(api, id, '.clip')

  await clip.getByRole('button', { name: 'Paste a link' }).click()
  const link = clip.getByRole('textbox', { name: 'Video link' })
  await link.fill('ftp://example.com/a.mp4')
  await link.press('Enter')
  await expect(clip.getByRole('alert')).toContainText('Paste an http(s) link')
  await link.fill(url)
  await clip.getByRole('button', { name: 'Add', exact: true }).click()
  await poll(async () => { const v = await value(); return [v?.url, v?.provider, v?.embed?.title, v?.width] }).toEqual([url, 'youtube', 'E2E clip', 640])
  // No frame capture or tracks for a provider's player; the thumbnail is the poster.
  await expect(clip.getByRole('button', { name: 'Use current frame' })).toHaveCount(0)
  await expect(clip.getByText('Captions and subtitles')).toHaveCount(0)
  await clip.getByRole('button', { name: 'Play E2E clip' }).click()
  await expect(clip.locator('iframe')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/e2eVideo01?autoplay=1')
  expect(await draft(api, id, '{"src": separe::videoSrc(clip)}')()).toEqual({ src: 'https://www.youtube-nocookie.com/embed/e2eVideo01' })

  // Replace with an HLS stream: stored as is (the website's player decides how to play it).
  await clip.getByRole('button', { name: 'Replace' }).click()
  await page.getByRole('menuitem', { name: 'Paste a link' }).click()
  await clip.getByRole('textbox', { name: 'Video link' }).fill('https://stream.example.com/live/index.m3u8')
  await clip.getByRole('textbox', { name: 'Video link' }).press('Enter')
  await poll(async () => { const v = await value(); return [v?.url, v?.provider, v?.embed ?? null] }).toEqual(['https://stream.example.com/live/index.m3u8', 'hls', null])
})

test.describe('at 375 px', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  test('video: the empty state, link entry and an external video fit a phone', async ({ page, api }) => {
    const id = await openShowcase(page, api, 'Content', { clip: { _type: 'video', url: 'https://cdn.example.com/clip.mp4', width: 1920, height: 1080, duration: 75, tracks: [] } })
    const clip = page.locator('[data-path="clip"]')
    await clip.scrollIntoViewIfNeeded()
    await expect(clip.getByText('Video URL', { exact: true })).toBeVisible()
    await expect(clip.getByText('1:15')).toBeVisible()
    await expect(clip.getByRole('switch', { name: 'Controls' })).toBeChecked()
    await noHorizontalScroll(page)
    await clip.getByRole('button', { name: 'More video actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove video' }).click()
    await poll(draft(api, id, '.clip')).toBeNull()
    await clip.getByRole('button', { name: 'Paste a link' }).click()
    await expect(clip.getByRole('textbox', { name: 'Video link' })).toBeVisible()
    await noHorizontalScroll(page)
  })
})
