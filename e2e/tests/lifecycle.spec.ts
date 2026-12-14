// create → edit (autosave) → publish → history (the published revision opened five times) → restore
import { test, expect, studio, uid, groq, editorControl } from '../support/fixtures.ts'

test('document lifecycle: create, autosave, publish, restore from history', async ({ page, api }) => {
  const first = uid('Author ')
  const second = `${first} (renamed)`

  await page.goto(studio('/content/collections/author'))
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await expect(page).toHaveURL(/\/content\/collections\/author\/[^/]+$/)
  const id = decodeURIComponent(page.url().split('/').pop()!)

  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  const saved = page.getByTestId('save-indicator')
  await name.fill(first)
  await expect(saved).toHaveText(/Saved/, { timeout: 15_000 })

  // Autosave wrote a draft.
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].name`, 'raw')).toBe(first)

  const footer = page.getByTestId('editor-footer')
  await footer.getByRole('button', { name: 'Publish' }).click()
  await expect(footer.getByText('Published', { exact: true })).toBeVisible()
  await expect.poll(() => groq(api, `*[_id == "${id}"][0].name`)).toBe(first)

  await name.fill(second)
  await expect(saved).toHaveText(/Saved/, { timeout: 15_000 })
  await expect(footer.getByText('Changed', { exact: true })).toBeVisible()

  // History: pick the published revision (the draft's deletion entry of the same publish is disabled) and restore it.
  // Regression (fixed in fb465d4): the published snapshot and the draft-deletion row share the publish transaction's
  // rev; opening a "publish" revision used to show "Revision not found" intermittently. Opened 5 times, then restored.
  const view = page.getByTestId('history-view')
  for (let i = 0; i < 5; i++) {
    await editorControl(page, 'history') // TES-792: an item of the Document panels menu
    await view.locator('[data-testid="history-revision"][data-kind="publish"]:enabled').first().click()
    await expect(page.getByRole('button', { name: 'Restore this version' })).toBeVisible()
    if (i < 4) { await page.keyboard.press('Escape'); await expect(view).toHaveCount(0) } // Escape closes the History view
  }
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click()
  await expect(name).toHaveValue(first)
  await expect(saved).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].name`, 'raw')).toBe(first)
  expect(await groq(api, `*[_id == "${id}"][0].name`)).toBe(first)
  await expect.poll(() => groq(api, `*[_id in [$id, "drafts." + $id]].name`, 'raw', { id })).not.toContain(second)
})
