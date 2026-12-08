// WS-K Languages & URLs: the URL preview follows the strategy; a permalink conflict blocks publishing.
import { test, expect, uid, groq, createDoc, openDoc, studio, PID } from '../support/fixtures.ts'

test('Languages & URLs: changing the URL strategy updates the live URL preview', async ({ page }) => {
  await page.goto(studio('/settings/languages'))
  await expect(page.getByRole('heading', { name: 'Languages & URLs', level: 1 })).toBeVisible()
  const preview = page.getByRole('region', { name: 'URL preview' })
  const strategy = page.getByRole('radiogroup', { name: 'URL strategy' })
  await expect(strategy.getByRole('radio', { name: /^Prefix other languages/ })).toBeChecked()
  // The front page row: the default language has a clean root, the others their prefix.
  const home = preview.getByRole('row', { name: /^Home/ }).getByRole('cell')
  await expect(home).toHaveText(['/', '/de', '/cs'])
  const post = preview.getByRole('row', { name: /^Blog post/ }).getByRole('cell').first()
  await expect(post).toHaveText(/^\/blog\//)

  // Working copy only: nothing is saved, so other specs are unaffected.
  await strategy.getByRole('radio', { name: /^Prefix every language/ }).click()
  await expect(home).toHaveText(['/en', '/de', '/cs'])
  await expect(post).toHaveText(/^\/en\/blog\//)
  await strategy.getByRole('radio', { name: /^Prefix other languages/ }).click()
  await expect(home).toHaveText(['/', '/de', '/cs'])
})

test('permalink conflict: publishing a second post with the same URL is blocked', async ({ page, api }) => {
  const slug = uid('same-url-')
  const base = { publishedAt: '2026-11-02T09:00:00Z', author: 'ada-lovelace', _lang: 'en', _sites: ['main'], slug }
  await createDoc(api, 'post', { ...base, title: uid('First ') }, { publish: true })
  const second = await createDoc(api, 'post', { ...base, title: uid('Second ') })

  await openDoc(page, 'post', second)
  const footer = page.getByTestId('editor-footer')
  // The Studio shows the conflict as a validation error and blocks Publish.
  await expect(footer.getByRole('button', { name: 'Publish' })).toBeDisabled()
  await page.getByRole('button', { name: /^Validation: 1 error/ }).click()
  const issues = page.getByRole('dialog').filter({ hasText: 'Click an issue' })
  await expect(issues).toContainText(`URL /blog/${slug} (main) is already used by post`)
  await expect(issues).toContainText('slug.current')

  // The server enforces it too: publishing through the API fails with 409 path_conflict.
  const res = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: second }] } })
  expect(res.status()).toBe(409)
  expect((await res.json()).error.code).toBe('path_conflict')
  expect(await groq(api, `*[_id == $id][0]._id`, 'published', { id: second })).toBeNull()
})
