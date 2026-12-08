// 0.17: Sanity's choices: a string with options.list (dropdown, radio, a horizontal radio as a segmented group), an
// array of strings with options.list (checkboxes) and tags (an array of strings with layout "tags").
import { test, expect } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

test('string lists, checkboxes and tags', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Choice')
  const values = draft(api, id, '{size, align, format, features, keywords}')

  await page.getByRole('combobox', { name: 'Size' }).click()
  await page.getByRole('option', { name: 'Large' }).click()
  await page.getByRole('radiogroup', { name: 'Align' }).getByRole('radio', { name: 'Right' }).click()
  await page.getByRole('radiogroup', { name: 'Format' }).getByRole('radio', { name: /^Online/ }).check()
  const features = page.locator('[data-path="features"]')
  await features.getByRole('checkbox').nth(1).check() // parking
  await features.getByRole('checkbox').nth(3).check() // recording
  const tags = page.locator('[data-path="keywords"]').getByRole('textbox', { name: 'Add tag' })
  await tags.fill('design')
  await tags.press('Enter')
  await tags.fill('accessibility')
  await tags.press('Enter')

  await poll(values).toEqual({ size: 'lg', align: 'right', format: 'online', features: ['parking', 'recording'], keywords: ['design', 'accessibility'] })
})
