// Desk/editor smoke test; also runs in the 375 px "mobile" project.
import { test, expect, studio } from '../support/fixtures.ts'

test('desk: navigate structure → list → document and edit it', async ({ page }) => {
  await page.goto(studio('/content'))
  await page.getByRole('navigation', { name: 'Content' }).getByRole('link', { name: 'Content collections' }).click()
  await page.getByRole('navigation', { name: 'Content collections' }).getByRole('link', { name: 'Blog posts' }).click()
  // Other specs create posts in the full run, so find the post by search instead of expecting it on the first page.
  await page.getByRole('textbox', { name: 'Search documents' }).fill('Hello world')
  // TES-822: on desktop the list opens wide (a table, the title is the row's link); on a phone it is the list pane.
  await page.getByRole('link', { name: /^Hello world($| Ada Lovelace)/ }).first().click()
  await expect(page).toHaveURL(/\/content\/collections\/post\/hello-world(\?|$)/) // the list's search stays in the URL
  // The document's own Title field (the audio field has a Title too).
  const title = page.locator('#f-title')
  await expect(title).toHaveValue('Hello world')
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await expect(page.getByTestId('editor-footer').getByRole('button', { name: 'Publish' })).toBeVisible()
  // The editor fits the viewport: no horizontal page scroll (matters at 375 px).
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  // The top bar fits too (the header clips its overflow, so check the last control's edge): the account menu is reachable.
  const account = await page.getByRole('button', { name: /^Account menu for/ }).boundingBox()
  expect(account).not.toBeNull()
  expect(account!.x + account!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
})
