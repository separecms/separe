// audio-field: the audio field (Field showcase › Content › Audio). Upload a WAV made in the test (a 1 s tone, unique per
// test so the library does not deduplicate it), play, pause, change the speed and seek with the keyboard, set the title,
// a cover and a chapter, remove it; pick a file from the media library; the library's asset page plays it and lists
// where it is used; and the same input at 375 px.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid, studio, PID } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

/** A 1 s 8 kHz 16-bit mono WAV with a 440 Hz tone; `salt` changes one sample so each test gets its own file. */
function wav(salt: string): Buffer {
  const rate = 8000, n = rate
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'latin1')
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36, 'latin1'); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), 44 + i * 2)
  for (let i = 0; i < salt.length; i++) b.writeInt16LE(salt.charCodeAt(i), 44 + i * 2)
  return b
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

async function uploadWav(api: APIRequestContext, name: string) {
  const res = await api.post(`/p/${PID}/v1/assets/files/production?filename=${encodeURIComponent(name)}`, { data: wav(name), headers: { 'content-type': 'audio/wav' } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).document as { _id: string; url: string }
}

const noHorizontalScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)

test('audio: upload, play controls, speed, keyboard seek, title, cover, chapter, remove', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Content')
  const field = page.locator('[data-path="episode"]')
  const value = draft(api, id, '.episode')
  await expect(field.getByText('Drag an audio file here')).toBeVisible()

  const name = `${uid('tone-')}.wav`
  await field.locator('input[type=file][accept="audio/*"]').setInputFiles({ name, mimeType: 'audio/wav', buffer: wav(name) })
  await poll(async () => (await value())?.asset?._ref ?? '').toMatch(/^file-.+-wav$/)
  // The server read the duration and codec from the header; the field shows them.
  expect(await value()).toMatchObject({ _type: 'audio', mimeType: 'audio/wav', duration: 1, codec: 'pcm' })
  await expect(field.getByTestId('audio-format')).toHaveText('PCM · WAV')
  await expect(field.getByText(name)).toBeVisible()

  // The player: play and pause, the speed menu, keyboard seeking (End jumps to the end).
  const player = field.getByTestId('audio-player')
  await expect(player.getByTestId('audio-duration')).toHaveText('0:01')
  const play = player.getByTestId('audio-play')
  await expect(play).toHaveAttribute('aria-label', /^Play /)
  await play.click()
  await expect(play).toHaveAttribute('aria-pressed', 'true')
  await play.press('k')
  await expect(play).toHaveAttribute('aria-pressed', 'false')
  await player.getByRole('button', { name: 'Playback speed: 1×' }).click()
  await page.getByRole('menuitemradio', { name: '1.5×' }).click()
  await expect(player.getByRole('button', { name: 'Playback speed: 1.5×' })).toBeVisible()
  expect(await field.locator('audio').evaluate((a: HTMLAudioElement) => a.playbackRate)).toBe(1.5)
  const seek = player.getByRole('slider', { name: 'Seek' })
  await seek.focus()
  await seek.press('End')
  await expect.poll(() => field.locator('audio').evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThan(0.9)
  await expect(seek).toHaveAttribute('aria-valuetext', /of 1 second/)

  // Title, cover image and a chapter at the player's current time.
  await field.getByRole('textbox', { name: 'Title' }).fill('Episode 1')
  await field.getByTestId('audio-cover-file').setInputFiles({ name: `${uid('cover-')}.png`, mimeType: 'image/png', buffer: PNG })
  await poll(async () => (await value())?.cover?.asset?._ref ?? '').toMatch(/^image-/)
  await play.press('Home')
  await field.getByRole('button', { name: 'Add chapter at current time' }).click()
  await field.getByRole('textbox', { name: 'Chapter 1 title' }).fill('Intro')
  await poll(async () => { const v = await value(); return [v?.title, v?.chapters?.map((c: any) => [c.start, c.title])] }).toEqual(['Episode 1', [[0, 'Intro']]])
  await field.getByRole('textbox', { name: 'Chapter 1 start' }).fill('0:00.5')
  await poll(async () => (await value())?.chapters?.[0]?.start).toBe(0.5)

  await field.getByRole('button', { name: 'More audio actions' }).click()
  await page.getByRole('menuitem', { name: 'Remove audio' }).click()
  await poll(value).toBeNull()
  await expect(field.getByText('Drag an audio file here')).toBeVisible()
})

test('audio: choose a file from the media library; its asset page plays it and lists where it is used', async ({ page, api }) => {
  const name = `${uid('library-')}.wav`
  const asset = await uploadWav(api, name)
  const id = await openShowcase(page, api, 'Content')
  const field = page.locator('[data-path="episode"]')
  const value = draft(api, id, '.episode')

  await field.getByRole('button', { name: 'Choose from library' }).click()
  const picker = page.getByRole('dialog', { name: 'Select a file' })
  await picker.getByRole('searchbox', { name: 'Search assets' }).fill(name)
  await picker.getByRole('button', { name: new RegExp(`^${name}`) }).click()
  await expect(picker).toHaveCount(0)
  await poll(async () => { const v = await value(); return [v?.asset?._ref, v?.duration] }).toEqual([asset._id, 1])
  await expect(field.getByTestId('audio-player')).toBeVisible()

  // The library: the asset page has the same player, the duration and format, and the document under Usage.
  await page.goto(studio(`/media/${asset._id}`))
  const preview = page.getByTestId('asset-preview')
  await expect(preview).toHaveAttribute('data-kind', 'audio')
  await expect(preview.getByTestId('audio-facts')).toContainText('PCM')
  await expect(preview.getByTestId('audio-facts')).toContainText('0:01')
  await expect(preview.getByTestId('audio-play')).toBeEnabled()
  await page.getByRole('tab', { name: /^Usage/ }).click()
  await expect(page.getByText(/Used by 1 document/)).toBeVisible()
})

test.describe('at 375 px', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  test('audio: the player, details and the empty state fit a phone', async ({ page, api }) => {
    const asset = await uploadWav(api, `${uid('phone-')}.wav`)
    const id = await openShowcase(page, api, 'Content', { episode: { _type: 'audio', asset: { _type: 'reference', _ref: asset._id }, title: 'On the go', duration: 1, chapters: [{ _key: 'c1', start: 0, title: 'Start' }] } })
    const field = page.locator('[data-path="episode"]')
    await field.scrollIntoViewIfNeeded()
    await expect(field.getByTestId('audio-player')).toBeVisible()
    await expect(field.getByTestId('audio-play')).toHaveAttribute('aria-label', 'Play On the go')
    await expect(field.getByRole('textbox', { name: 'Chapter 1 title' })).toHaveValue('Start')
    await noHorizontalScroll(page)
    await field.getByRole('button', { name: 'More audio actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove audio' }).click()
    await poll(draft(api, id, '.episode')).toBeNull()
    await expect(field.getByRole('button', { name: 'Choose from library' })).toBeVisible()
    await noHorizontalScroll(page)
  })
})
