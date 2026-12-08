// TES-445: the country field. The showcase's "Host country" is a country with priority SK, CZ, AT; "Audience countries"
// is an array of country (a multi-select with chips). Desktop and the 375 px mobile project. Names are in the browser's
// language (English here).
import type { Page } from '@playwright/test'
import { test, expect, createDoc, openDoc, uid } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('country: priority first, search by code and name, pick with the keyboard, clear', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Relations')
  const values = draft(api, id, '{hostCountry}')
  const field = page.locator('[data-path="hostCountry"]')
  const trigger = field.getByRole('combobox', { name: 'Host country: no country' })
  await expect(trigger).toContainText('Select a country…')
  await trigger.click()
  const picker = page.getByTestId('country-picker')
  await expect(picker).toBeVisible()
  // Priority countries first, in their order, under "Suggested"; the rest sorted by name below.
  const options = picker.getByTestId('country-option')
  await expect(options.nth(0)).toContainText('Slovakia')
  await expect(options.nth(1)).toContainText('Czechia')
  await expect(options.nth(2)).toContainText('Austria')
  await expect(picker.getByText('Suggested')).toBeVisible()
  await expect(picker.getByText('All countries')).toBeVisible()
  await expect(options.nth(3)).toContainText('Afghanistan')

  // An alpha-3 code finds the country; Enter picks the highlighted option.
  const search = picker.getByRole('combobox', { name: 'Search countries' })
  await search.fill('deu')
  await expect(options).toHaveCount(1)
  await expect(options.first()).toContainText('Germany')
  await search.press('Enter')
  await expect(picker).toBeHidden()
  await poll(async () => (await values()).hostCountry).toBe('DE')
  await expect(field.getByRole('combobox', { name: 'Host country: Germany' })).toContainText('DE')

  // A name prefix, accents and case ignored; an alpha-2 code ranks its country first.
  await field.getByRole('combobox').click()
  await search.fill('slov')
  await expect(options).toHaveCount(2)
  await picker.getByRole('option', { name: /Slovenia/ }).click()
  await poll(async () => (await values()).hostCountry).toBe('SI')
  await field.getByRole('combobox').click()
  await search.fill('cz')
  await expect(options.first()).toContainText('Czechia')
  await search.fill('zzz')
  await expect(picker.getByText('No country matches.')).toBeVisible()
  await search.press('Escape')
  await expect(picker).toBeHidden()

  // The keyboard alone: focus the trigger, open, type, pick.
  await field.getByRole('combobox').focus()
  await page.keyboard.press('Enter')
  await expect(picker).toBeVisible()
  await page.keyboard.type('austria')
  await page.keyboard.press('Enter')
  await poll(async () => (await values()).hostCountry).toBe('AT')

  // Not required: a clear button.
  await field.getByRole('button', { name: 'Clear Host country' }).click()
  await poll(async () => (await values()).hostCountry ?? null).toBeNull()
  await expect(field.getByRole('combobox', { name: 'Host country: no country' })).toBeVisible()
  await noHorizontalScroll(page)
})

test('array of country: a multi-select with chips that keeps the picker open', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Relations', { audience: ['SK'] })
  const values = draft(api, id, '{audience}')
  const field = page.locator('[data-path="audience"]')
  await expect(field.getByTestId('country-chip')).toHaveText([/Slovakia$/])
  await field.getByRole('combobox', { name: /Audience countries: 1 selected/ }).click()
  const picker = page.getByTestId('country-picker')
  const search = picker.getByRole('combobox', { name: 'Search countries' })
  await expect(picker.getByRole('option', { name: /Slovakia/ })).toHaveAttribute('data-checked', 'true')
  await search.fill('hun')
  await picker.getByRole('option', { name: /Hungary/ }).click()
  await search.fill('POL')
  await search.press('Enter')
  await expect(picker).toBeVisible() // several picks in one go
  await poll(async () => (await values()).audience).toEqual(['SK', 'HU', 'PL'])
  // Picking a checked country again removes it.
  await search.fill('hu')
  await picker.getByRole('option', { name: /Hungary/ }).click()
  await poll(async () => (await values()).audience).toEqual(['SK', 'PL'])
  await page.keyboard.press('Escape')
  await expect(field.getByTestId('country-chip')).toHaveText([/Slovakia$/, /Poland$/])
  await field.getByRole('button', { name: 'Remove Slovakia' }).click()
  await poll(async () => (await values()).audience).toEqual(['PL'])
  await field.getByRole('button', { name: 'Remove Poland' }).click()
  await poll(async () => (await values()).audience ?? null).toBeNull()
  await expect(field.getByRole('combobox', { name: /none selected/ })).toContainText('Add countries…')
  await noHorizontalScroll(page)
})

test('an unknown stored code is shown as a problem and can be replaced', async ({ page, api }) => {
  // The draft has validation errors, so the tab carries a count ("Relations 2"): open it by hand.
  const id = await createDoc(api, 'fieldShowcase', { title: uid('Showcase '), hostCountry: 'QQ', audience: ['SK', 'QQ'] })
  await openDoc(page, 'fieldShowcase', id)
  const tab = page.getByRole('tab', { name: /^Relations/ })
  await expect(async () => { await tab.click(); await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 1000 }) }).toPass({ timeout: 10_000 })
  const values = draft(api, id, '{hostCountry, audience}')
  await expect(page.locator('[data-path="hostCountry"]').getByText('Unknown code')).toBeVisible()
  const audience = page.locator('[data-path="audience"]')
  await expect(audience.getByTestId('country-chip')).toHaveText([/Slovakia$/, 'Unknown code QQ'])
  await expect(audience.getByText('is not an ISO 3166-1 alpha-2 country code')).toBeVisible()
  await audience.getByRole('button', { name: 'Remove QQ' }).click()
  await poll(async () => (await values()).audience).toEqual(['SK'])
  await page.locator('[data-path="hostCountry"]').getByRole('combobox').click()
  await page.getByTestId('country-picker').getByRole('option', { name: /Slovakia/ }).click()
  await poll(async () => (await values()).hostCountry).toBe('SK')
})
