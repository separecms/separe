// TES-388: social embeds in the Studio. A pasted post link resolves (mocked here) into a card from the stored snapshot
// (provider, author, handle, date, text) without loading the provider's script, and the snapshot is saved in the draft.
// Settings › Media › Embeds and maps sets and removes the write-only Meta app token in a project of its own.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

const url = 'https://www.instagram.com/p/C1a2b3c4d5e/'
const snapshot = {
  _type: 'embed', url, provider: 'instagram', title: 'Separe CMS on Instagram', text: 'Cards first,\nscripts on click.', authorName: 'Separe CMS',
  authorHandle: 'separe.cms', publishedAt: '2026-11-14T00:00:00.000Z', postId: 'C1a2b3c4d5e', thumbnailUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
  html: '<blockquote class="instagram-media"></blockquote><script async src="https://www.instagram.com/embed.js"></script>', fetchedAt: '2026-11-14T10:00:00.000Z',
}

test('social embed: a pasted post becomes a snapshot card; no provider script loads', async ({ page, api }) => {
  const scripts: string[] = []
  page.on('request', (r) => { if (/instagram\.com|cdninstagram|facebook\.net/.test(r.url())) scripts.push(r.url()) })
  await page.route('**/v1/projects/*/embed/resolve', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ embed: snapshot, cached: false }) }))
  const id = await openShowcase(page, api, 'Content')
  const embed = page.locator('[data-path="video"]')

  await embed.getByRole('textbox').fill(url)
  await embed.getByRole('button', { name: 'Embed' }).click()
  const card = embed.getByTestId('social-embed-card')
  await expect(card).toBeVisible()
  await expect(card).toHaveAttribute('data-provider', 'instagram')
  await expect(card.getByText('Instagram', { exact: true })).toBeVisible()
  await expect(card.getByText('Separe CMS', { exact: true })).toBeVisible()
  await expect(card.getByText('@separe.cms')).toBeVisible()
  await expect(card.getByText(/Cards first,\s*scripts on click\./)).toBeVisible()
  await expect(card.locator('time')).toHaveAttribute('datetime', '2026-11-14T00:00:00.000Z')
  await poll(draft(api, id, '.video{provider, authorHandle, text, postId}')).toEqual({ provider: 'instagram', authorHandle: 'separe.cms', text: 'Cards first,\nscripts on click.', postId: 'C1a2b3c4d5e' })
  expect(scripts, 'the Studio never loads the provider').toEqual([])

  // Keyboard: Remove is reachable and clears the field.
  await card.getByRole('button', { name: 'Remove' }).focus()
  await page.keyboard.press('Enter')
  await poll(draft(api, id, '.video')).toBeNull()
})

// TES-394: the thumbnail is the provider's oEmbed thumbnail, stored with its size; Refresh asks the provider again
// (fresh, past the server's cache) and replaces both.
test('social embed: the card shows the stored thumbnail; Refresh replaces it and its size', async ({ page, api }) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPhfDwAEhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.route('https://thumbs.example.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: png }))
  const pinUrl = 'https://www.pinterest.com/pin/1234567890/'
  const answer = (n: string, w: number, h: number) => ({ embed: { _type: 'embed', url: pinUrl, provider: 'pinterest', title: 'Moodboard', text: 'Editorial layouts', authorName: 'Separe',
    thumbnailUrl: `https://thumbs.example.com/${n}.png`, thumbnailWidth: w, thumbnailHeight: h, fetchedAt: '2026-11-15T10:00:00.000Z' }, cached: false })
  const bodies: Record<string, unknown>[] = []
  let next = answer('first', 236, 354)
  await page.route('**/v1/projects/*/embed/resolve', (route) => { bodies.push(route.request().postDataJSON()); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(next) }) })
  const id = await openShowcase(page, api, 'Content')
  const embed = page.locator('[data-path="video"]')
  await embed.getByRole('textbox').fill(pinUrl)
  await embed.getByRole('button', { name: 'Embed' }).click()
  const thumb = embed.getByTestId('social-embed-card').getByTestId('embed-thumbnail')
  await expect(thumb).toHaveAttribute('src', 'https://thumbs.example.com/first.png')
  await expect(thumb).toHaveAttribute('width', '236')
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  await poll(draft(api, id, '.video{thumbnailUrl, thumbnailWidth, thumbnailHeight}')).toEqual({ thumbnailUrl: 'https://thumbs.example.com/first.png', thumbnailWidth: 236, thumbnailHeight: 354 })
  expect(bodies[0].fresh).toBeUndefined()

  next = answer('second', 474, 708)
  await embed.getByRole('button', { name: 'Refresh' }).click()
  await expect(thumb).toHaveAttribute('src', 'https://thumbs.example.com/second.png')
  await poll(draft(api, id, '.video{thumbnailUrl, thumbnailWidth, thumbnailHeight}')).toEqual({ thumbnailUrl: 'https://thumbs.example.com/second.png', thumbnailWidth: 474, thumbnailHeight: 708 })
  expect(bodies[1].fresh, 'Refresh skips the server cache').toBe(true)

  // A refused refresh keeps the stored snapshot and says so.
  next = { embed: { _type: 'embed', url: pinUrl, provider: 'pinterest' }, cached: false, partial: true, warning: { code: 'embed_provider_refused', message: 'Pinterest refused the request (HTTP 429); saved what the link tells' } } as never
  await embed.getByRole('button', { name: 'Refresh' }).click()
  await expect(embed.getByRole('alert')).toContainText('Pinterest refused the request')
  await expect(thumb).toHaveAttribute('src', 'https://thumbs.example.com/second.png')
  await poll(draft(api, id, '.video.thumbnailUrl')).toBe('https://thumbs.example.com/second.png')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('social embed: a refused resolve keeps the link and explains the error', async ({ page, api }) => {
  await page.route('**/v1/projects/*/embed/resolve', (route) => route.fulfill({ status: 422, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'embed_token_required', message: 'Instagram refused the request without an app token (HTTP 400)', hint: 'Add a Meta app token in Settings › Media › Embeds and maps' } }) }))
  const id = await openShowcase(page, api, 'Content')
  const embed = page.locator('[data-path="video"]')
  await embed.getByRole('textbox').fill(url)
  await embed.getByRole('button', { name: 'Embed' }).click()
  await expect(embed.getByRole('alert')).toContainText('Couldn’t embed this link')
  await embed.getByRole('button', { name: 'Keep the link only' }).click()
  await poll(draft(api, id, '.video.url')).toBe(url)
})

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Embeds ') } })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).project.id as string
}

test('Settings › Media › Embeds and maps: set and remove the Meta app token, no horizontal scroll', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/media/embeds`)
  const section = page.getByTestId('social-embed-settings')
  await expect(section.getByRole('heading', { name: 'Social embeds' })).toBeVisible()
  await expect(section.getByTestId('embed-token-source')).toContainText('No token')
  await expect(page.getByLabel('Default for every project')).toHaveCount(0) // TES-971: Server admin › Site address
  const input = section.getByLabel('This project')
  await input.fill('1234567890|abcdef0123456789')
  await section.getByRole('button', { name: 'Save token' }).first().click()
  await expect(section.getByText('Set 1234…6789')).toBeVisible() // secretHint: the first and last four characters of a long value
  await expect(section.getByTestId('embed-token-source')).toContainText('This project’s token is used')
  await expect(input).toHaveValue('')
  const stored = await (await api.get(`/v1/projects/${pid}/embed/settings`)).json()
  expect(JSON.stringify(stored)).not.toContain('abcdef')
  await section.getByRole('button', { name: 'Remove' }).first().click()
  await expect(section.getByTestId('embed-token-source')).toContainText('No token')
  // The mobile project runs this at phone width.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Server admin › Site address › Social embeds: the default token of every project', async ({ page, api }) => {
  await page.goto('/admin/instance/site#social-embeds')
  const part = page.getByTestId('instance-social-embeds')
  try {
    await part.getByLabel('Default for every project').fill('9876543210|abcdef0123456789')
    await part.getByRole('button', { name: 'Save token' }).click()
    await expect(part.getByText('Set 9876…6789')).toBeVisible()
    await part.getByRole('button', { name: 'Remove' }).click()
    await expect(part.getByText('Not set')).toBeVisible()
  } finally { await api.patch('/v1/instance/embed/settings', { data: { metaToken: null } }) }
})
