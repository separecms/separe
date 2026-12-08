// Reference picker: search for a document of the target type and pick it; the draft stores a reference.
// TES-569: the field showcase's Author is the demo's single reference (a post's author is a byline: byline.spec.ts).
import { test, expect, uid, groq, createDoc, openDoc } from '../support/fixtures.ts'

test('reference picker: search, pick, open and clear', async ({ page, api }) => {
  const authorName = uid('Grace ')
  const authorId = await createDoc(api, 'author', { name: authorName }, { publish: true })
  const docId = await createDoc(api, 'fieldShowcase', { title: uid('Ref showcase ') })

  await openDoc(page, 'fieldShowcase', docId)
  const tab = page.getByRole('tab', { name: /^Relations/ })
  await expect(async () => { await tab.click(); await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 1000 }) }).toPass({ timeout: 10_000 })
  const picker = page.getByRole('combobox', { name: 'Author', exact: true })
  await picker.click()
  await page.getByPlaceholder(/^Search Author/).fill(authorName)
  await page.getByRole('option', { name: new RegExp(authorName) }).click()
  await expect(picker).toContainText(authorName)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${docId}"][0].author._ref`, 'raw')).toBe(authorId)

  // The link opens the referenced document.
  const field = picker.locator('xpath=..')
  await expect(field.getByRole('link', { name: 'Open referenced document' })).toHaveAttribute('href', new RegExp(`/author/${authorId}$`))

  await field.getByRole('button', { name: 'Clear reference' }).click()
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${docId}"][0].author`, 'raw')).toBeNull()
})
