// TES-742: the cells of a table view show references by the referenced document's title: the built-in primary item
// (`primaryCategory`, a hidden field the Properties menu leaves out) and a list of taxonomy terms (`topics`), not the
// reference's JSON or "2 items".
import { test, expect, uid, studio, PID } from '../support/fixtures.ts'

test('table cells: a primary item and taxonomy terms show their titles', async ({ api, page }) => {
  const id = uid('cells-')
  const views = `/v1/views/documents/${id}?scope=project:${PID}&dataset=production`
  const saved = await api.put(views, { data: { type: 'post', name: uid('Cells '), kind: 'table', columns: ['primaryCategory', 'topics'] } })
  expect(saved.ok(), await saved.text()).toBe(true)
  try {
    await page.goto(studio(`/content/collections/post?view=${id}`))
    // Other specs create posts in the full run, so find the post by search instead of expecting it on the first page.
    await page.getByRole('textbox', { name: 'Search documents' }).fill('Hello world')
    const row = page.getByTestId('view-title-cell').filter({ hasText: 'Hello world' }).first().locator('xpath=..')
    const primary = row.locator('[data-testid=view-cell][data-field=primaryCategory]')
    await expect(primary).toHaveText(/News/)
    await expect(primary).not.toContainText('_ref')
    const topics = row.locator('[data-testid=view-cell][data-field=topics]')
    await expect(topics).not.toContainText(/\d+ items?/)
    await expect(topics).not.toHaveText('')
  } finally {
    await api.delete(views)
  }
})
