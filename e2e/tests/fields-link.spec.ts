// L2: link picker: external URL with text and new tab, email validation, internal page.
import { test, expect } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

test('link: external, email and internal kinds', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Relations')
  const cta = page.locator('[data-path="cta"]')
  const value = draft(api, id, '.cta')
  const kinds = cta.getByRole('radiogroup', { name: 'Link type' })

  await kinds.getByRole('radio', { name: 'URL' }).click()
  await cta.getByRole('textbox', { name: 'URL' }).fill('https://example.com/tickets')
  await cta.getByLabel('Link text').fill('Buy tickets')
  await cta.getByRole('switch', { name: 'Open in a new tab' }).click()
  await poll(value).toEqual({ _type: 'link', kind: 'external', href: 'https://example.com/tickets', text: 'Buy tickets', newTab: true })

  // Switching kind keeps the text, drops the URL; bad input shows a hint.
  await kinds.getByRole('radio', { name: 'Email' }).click()
  await cta.getByRole('textbox', { name: 'Email' }).fill('not-an-email')
  await expect(cta.getByText('Use an email address like name@example.com')).toBeVisible()
  await cta.getByRole('textbox', { name: 'Email' }).fill('hello@example.com')
  await poll(value).toEqual({ _type: 'link', kind: 'email', href: 'hello@example.com', text: 'Buy tickets' })

  // Internal: pick a page from the document search.
  await kinds.getByRole('radio', { name: 'Page' }).click()
  await cta.getByRole('combobox', { name: 'Call to action' }).click()
  await page.getByPlaceholder('Search a document…').fill('About')
  await page.locator('[data-radix-popper-content-wrapper]').getByRole('option', { name: /^About/ }).first().click()
  await poll(async () => (await value())?.reference?._ref).toBe('about')
  expect((await value()).kind).toBe('internal')
})
