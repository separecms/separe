// L2: embed: paste a URL, the server resolves it (mocked here), the preview card shows title and provider.
import { test, expect } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

test('embed: resolve a pasted URL into a preview card', async ({ page, api }) => {
  const url = 'https://www.youtube.com/watch?v=e2e-video'
  await page.route('**/v1/projects/*/embed/resolve', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ embed: { _type: 'embed', url, provider: 'YouTube', title: 'E2E trailer', thumbnailUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', html: '<iframe src="https://www.youtube.com/embed/e2e-video"></iframe>', width: 480, height: 270 } }),
  }))
  const id = await openShowcase(page, api, 'Content')
  const embed = page.locator('[data-path="video"]')

  await embed.getByRole('textbox').fill(url)
  await embed.getByRole('button', { name: 'Embed' }).click()
  await expect(embed.getByText('E2E trailer')).toBeVisible()
  await expect(embed.getByText('YouTube', { exact: true })).toBeVisible()
  await poll(draft(api, id, '.video{url, provider, title}')).toEqual({ url, provider: 'YouTube', title: 'E2E trailer' })

  // Play swaps the thumbnail for the provider's player (our own iframe, https only).
  await embed.getByRole('button', { name: 'Play E2E trailer' }).click()
  await expect(embed.locator('iframe')).toHaveAttribute('src', 'https://www.youtube.com/embed/e2e-video')
  await embed.getByRole('button', { name: 'Remove' }).click()
  await poll(draft(api, id, '.video')).toBeNull()
})
