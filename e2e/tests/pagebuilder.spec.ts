// Page builder: section picker with variants, duplicate a section, hide and unhide it.
import { test, expect, uid, groq, createDoc, openDoc } from '../support/fixtures.ts'

test('page builder: add a section variant, duplicate, hide and unhide', async ({ page, api }) => {
  const id = await createDoc(api, 'page', { title: { en: uid('Builder ') }, slug: uid('builder-'), _sites: ['main'] })
  await openDoc(page, 'page', id)
  const sections = () => groq(api, `*[_id == "drafts.${id}"][0].sections[]{_type, _key, variant, _hidden}`, 'raw')
  const saved = page.getByTestId('save-indicator')

  // Picker: section type → variant list → "Split".
  await page.getByRole('button', { name: 'Add section' }).click()
  const picker = page.getByRole('dialog', { name: 'Add section' })
  await expect(picker.getByRole('tablist', { name: 'Categories' })).toBeVisible()
  await picker.getByRole('option', { name: /^Hero/ }).click()
  const variants = page.getByRole('dialog', { name: 'Add section / Hero' })
  await expect(variants.getByRole('listbox', { name: 'Hero options' })).toBeVisible()
  await variants.getByRole('option', { name: /^Split/ }).click()
  await expect(variants).toBeHidden()
  await expect(page.getByRole('button', { name: /^Hero Split/ })).toBeVisible()
  await expect(saved).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(sections).toMatchObject([{ _type: 'hero', variant: 'split' }])

  // Duplicate.
  await page.getByRole('button', { name: 'Actions for Hero' }).click()
  await page.getByRole('menuitem', { name: /Duplicate/ }).click()
  await expect(page.getByRole('button', { name: 'Hide Hero' })).toHaveCount(2)
  await expect.poll(async () => (await sections())?.length).toBe(2)
  const [a, b] = await sections()
  expect(b).toMatchObject({ _type: 'hero', variant: 'split' })
  expect(b._key).not.toBe(a._key)

  // Hide the second one, then show it again.
  await page.getByRole('button', { name: 'Hide Hero' }).nth(1).click()
  await expect(page.getByRole('button', { name: 'Show Hero' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await sections()).map((s: { _hidden?: boolean }) => !!s._hidden)).toEqual([false, true])
  await page.getByRole('button', { name: 'Show Hero' }).click()
  await expect(page.getByRole('button', { name: 'Hide Hero' })).toHaveCount(2)
  await expect.poll(async () => (await sections()).map((s: { _hidden?: boolean }) => !!s._hidden)).toEqual([false, false])
})
