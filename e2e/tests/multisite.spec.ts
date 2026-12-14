// Multisite switcher filters the desk by site; document-level translation creates a linked language version.
import { test, expect, uid, groq, createDoc, openDoc, studio } from '../support/fixtures.ts'

test('site switcher filters the desk to one site', async ({ page }) => {
  await page.goto(studio('/content/collections/post'))
  // Other specs add posts to the shared demo project, so a seeded post need not be on the list's first page: search for
  // it, and wait until the search has run (the table is not busy) before reading the rows. TES-822: the type's list
  // opens wide, a table.
  const table = page.getByTestId('view-table')
  const search = page.getByTestId('content-list-toolbar').getByRole('textbox', { name: 'Search documents' })
  const find = async (words: string) => {
    await search.fill(words)
    await expect(search).toHaveValue(words)
    await expect(page).toHaveURL(new RegExp(`[?&]q=${encodeURIComponent(words).replace(/%20/g, '(\\+|%20)')}`))
    await expect(table).not.toHaveAttribute('aria-busy', 'true')
  }
  const agent = table.getByTestId('view-title-cell').getByRole('link', { name: /^Connect an AI agent/ })
  const hello = table.getByTestId('view-title-cell').getByRole('link', { name: /^Hello world/ })
  await find('Connect an AI agent')
  await expect(agent).toBeVisible()

  await page.getByRole('button', { name: /^Site:/ }).click()
  await page.getByRole('menuitem', { name: /^Separe Demo/ }).click()
  await expect(page.getByRole('button', { name: /^Site: Separe Demo/ })).toBeVisible()
  // "Connect an AI agent" is only on the blog site.
  await find('Connect an AI agent')
  await expect(agent).toHaveCount(0)
  await find('Hello world')
  await expect(hello).toBeVisible()

  await page.getByRole('button', { name: /^Site:/ }).click()
  await page.getByRole('menuitem', { name: /^Separe Journal/ }).click()
  await find('Connect an AI agent')
  await expect(agent).toBeVisible()

  await page.getByRole('button', { name: /^Site:/ }).click()
  await page.getByRole('menuitem', { name: 'All sites' }).click()
  await expect(page.getByRole('button', { name: /^Site: All sites/ })).toBeVisible()
  await find('Connect an AI agent')
  await expect(agent).toBeVisible()
})

test('document translation: create the Czech version of a post', async ({ page, api }) => {
  const title = uid('Translate me ')
  const id = await createDoc(api, 'post', { title, slug: uid('translate-'), publishedAt: '2026-11-02T09:00:00Z', _lang: 'en', _sites: ['main'] })
  await openDoc(page, 'post', id)

  await page.getByRole('button', { name: /^Language en/ }).click()
  const menu = page.getByRole('menu', { name: /^Language en/ })
  await expect(menu.getByRole('menuitem', { name: /^en .* this$/ })).toBeDisabled()
  await menu.getByRole('menuitem', { name: /^cs Czech Create/ }).click()

  await expect(page.getByRole('button', { name: /^Language cs/ })).toBeVisible()
  await expect.poll(() => groq(api, `*[_translationOf._ref == $id || _translationOf == $id]{ _lang }`, 'raw', { id })).toEqual([{ _lang: 'cs' }])
  // The source now lists the Czech version.
  await openDoc(page, 'post', id)
  await page.getByRole('button', { name: /^Language en/ }).click()
  await expect(page.getByRole('menu', { name: /^Language en/ }).getByRole('menuitem', { name: /^cs / })).not.toContainText('Create')
})
