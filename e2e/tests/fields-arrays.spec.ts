// 0.17: Sanity's arrays in the showcase: rows (an array of one named object, max from the validation rule), sections
// (an array of named objects) and several references (an array of reference).
import { test, expect } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

test('arrays of objects: add rows, fill them, the max rule stops adding', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Layout')
  const speakers = page.locator('[data-path="speakers"]')
  const add = speakers.getByRole('button', { name: /^Add Speaker/ })
  for (let i = 0; i < 4; i++) await add.click()
  await page.locator('[data-path="speakers[0].name"]').getByRole('textbox').fill('Ada')
  await poll(draft(api, id, '.speakers[]._type')).toEqual(['speaker', 'speaker', 'speaker', 'speaker'])
  await poll(draft(api, id, '.speakers[0].name')).toBe('Ada')
  await expect(speakers.getByText('4 / 4')).toBeVisible()
  await expect(add).toBeDisabled()
  const keys = await draft(api, id, '.speakers[]._key')()
  expect(new Set(keys).size).toBe(4)
})

test('arrays of named objects: sections of several types', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Layout')
  const sections = page.locator('[data-path="sections"]')
  for (const name of ['Text', 'Quote']) {
    await sections.getByRole('button', { name: /^Add item/ }).click()
    await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click()
  }
  await page.locator('[data-path="sections[0].heading"]').getByRole('textbox').fill('Why attend')
  await poll(draft(api, id, '.sections[]._type')).toEqual(['textBlock', 'quoteBlock'])
  await poll(draft(api, id, '.sections[0].heading')).toBe('Why attend')
})

test('arrays of references: pick documents', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Relations')
  const related = page.locator('[data-path="related"]')
  await related.getByRole('button', { name: /^Add Reference/ }).click() // 0.44 (TES-423): Add opens the picker at once
  await page.getByRole('option', { name: /^Hello world/ }).first().click()
  await poll(draft(api, id, '.related[]._ref')).toEqual(['hello-world'])
})
