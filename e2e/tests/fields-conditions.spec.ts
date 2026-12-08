// L2, TES-517 C8: conditional logic: hidden (any), a required condition and a readOnly condition (the seed showcase).
import { test, expect } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

test('conditions: fields appear, become required and lock with other values', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Logic')
  const form = page.locator('[data-editor-form]')
  const kind = form.locator('[data-path="ctaKind"]')
  const label = form.locator('[data-path="ctaLabel"]')
  await expect(kind).toHaveCount(0)
  await expect(label).toHaveCount(0)

  // hasCta on → Kind appears; Button label only for kind == button, and then it is required.
  await page.getByRole('switch', { name: 'Show a call to action' }).click()
  await expect(kind).toBeVisible()
  await expect(label).toHaveCount(0)
  await kind.getByRole('radio', { name: 'Button' }).click()
  await expect(label).toBeVisible()
  await expect(label.getByLabel('required')).toBeVisible()
  await label.getByRole('textbox').fill('Get a ticket')
  await kind.getByRole('radio', { name: 'Link' }).click()
  await expect(label).toHaveCount(0)

  // Hidden values are kept, not deleted.
  await poll(draft(api, id, '{hasCta, ctaKind, ctaLabel}')).toEqual({ hasCta: true, ctaKind: 'link', ctaLabel: 'Get a ticket' })

  // A readOnly condition: locking makes the notes read-only.
  const notes = form.locator('[data-path="notes"]').getByRole('textbox')
  await expect(notes).toBeEditable()
  await page.getByRole('switch', { name: 'Lock the notes' }).click()
  await expect(notes).not.toBeEditable()
})
