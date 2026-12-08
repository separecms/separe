// WS-I 0.15: auto-registered dictionary strings. Keys a website registers (POST /p/:pid/v1/i18n/dictionary/missing) show
// under Content → Dictionary → New with a badge; saving with "Mark reviewed" clears it. Desktop and 375 px.
import type { Page } from '@playwright/test'
import { test, expect, uid, studio, PID } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('Dictionary: auto-registered strings show under “New” and leave it once reviewed', async ({ page, api }) => {
  const prefix = `e2e.${uid('n')}`
  const title = `${prefix}.title`
  const cta = `${prefix}.cta`
  const r = await api.post(`/p/${PID}/v1/i18n/dictionary/missing`, { data: { keys: [{ key: title, defaultValue: 'Fresh title' }, { key: cta, defaultValue: 'Buy now' }] } })
  expect(r.ok(), await r.text()).toBe(true)
  expect((await r.json()).created).toEqual([title, cta])

  await page.goto(studio('/translations/dictionary'))
  await expect(page.getByRole('heading', { name: 'Dictionary', level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  const newTab = page.getByTestId('dictionary-filter-new')
  await expect(newTab.getByLabel(/\d+ new/)).toBeVisible() // the count
  await newTab.click()
  await page.getByLabel('Search the dictionary').fill(prefix)
  const row = page.getByText(title, { exact: true }).filter({ visible: true }).first()
  await expect(row).toBeVisible()
  await expect(page.getByText(cta, { exact: true }).filter({ visible: true }).first()).toBeVisible()
  await expect(page.getByText('new', { exact: true }).filter({ visible: true }).first()).toBeVisible()
  await noHorizontalScroll(page)

  // Open it with the keyboard: the key has a page of its own (0.55; it was a side sheet). Translate it and save:
  // "Mark reviewed when saving" is on by default.
  await row.locator('xpath=ancestor-or-self::a[1]').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/translations/dictionary/${title.replace(/\./g, '\\.')}\\?`))
  const key = page.getByTestId('dictionary-key-page')
  await expect(key).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect(key.getByText('New string')).toBeVisible()
  await expect(key.getByText(/Registered by your website/)).toBeVisible()
  await expect(key.getByRole('checkbox', { name: 'Mark reviewed when saving' })).toBeChecked()
  await expect(key.getByRole('textbox', { name: /^en English/ })).toHaveValue('Fresh title')
  // The address survives a reload, and the back link keeps the list's search and filter.
  await page.reload()
  await expect(key.getByRole('textbox', { name: /^en English/ })).toHaveValue('Fresh title')
  await expect(page.getByTestId('dictionary-back')).toHaveAttribute('href', /filter=new/)
  await key.getByRole('textbox', { name: /^de Deutsch/ }).fill('Frischer Titel')
  await noHorizontalScroll(page)
  await key.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('dictionary-page')).toBeVisible()
  await expect(page.getByLabel('Search the dictionary')).toHaveValue(prefix)

  // Reviewed: gone from "New", still there under "All".
  await expect(page.getByText(title, { exact: true }).filter({ visible: true })).toHaveCount(0)
  await expect(page.getByText(cta, { exact: true }).filter({ visible: true }).first()).toBeVisible()
  await page.getByRole('tab', { name: /^All/ }).click()
  await expect(page.getByText(title, { exact: true }).filter({ visible: true }).first()).toBeVisible()

  const list = await (await api.get(`/v1/projects/${PID}/i18n/dictionary?prefix=${encodeURIComponent(prefix)}`)).json()
  const by = Object.fromEntries(list.entries.map((e: { key: string }) => [e.key, e]))
  expect(by[title]).toMatchObject({ status: 'reviewed', source: 'auto', messages: { en: 'Fresh title', de: 'Frischer Titel' } })
  expect(by[cta]).toMatchObject({ status: 'new' })
  await api.put(`/v1/projects/${PID}/i18n/dictionary`, { data: { entries: { [title]: null, [cta]: null } } })
})

test('Dictionary: an unknown key says so and leads back to the list', async ({ page }) => {
  await page.goto(studio(`/translations/dictionary/no.such.${uid('k')}`))
  await expect(page.getByTestId('dictionary-key-page')).toHaveAttribute('data-state', 'not-found')
  await expect(page.getByText('Key not found')).toBeVisible()
  await noHorizontalScroll(page)
  await page.getByRole('link', { name: 'Back to the dictionary' }).click()
  await expect(page.getByTestId('dictionary-page')).toBeVisible()
})

test('Dictionary: the “New” filter has an empty state', async ({ page }) => {
  await page.goto(studio('/translations/dictionary'))
  await page.getByTestId('dictionary-filter-new').click()
  await page.getByLabel('Search the dictionary').fill(`nothing-${uid()}`)
  await expect(page.getByText('Nothing matches')).toBeVisible()
  await noHorizontalScroll(page)
})
