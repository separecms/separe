// TES-556: a document shared with chosen people. The admin restricts a post from the editor's Share popover, adds a
// member with the people picker at a level, the header and the list show Restricted, a member who is not invited gets
// nothing (404, no list row, no count), the invited member opens it and sees the list read-only, and Open to all
// members (a confirmation dialog, never window.confirm) lifts it. Keyboard: the popover opens and adds with keys.
import type { Browser, Page } from '@playwright/test'
import { test, expect, uid, createDoc, openDoc, seeded, studio, PID } from '../support/fixtures.ts'

async function signIn(browser: Browser, email: string): Promise<Page> {
  const { viewport } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: 'demo' } })
  expect(r.ok(), `sign in as ${email}`).toBeTruthy()
  return ctx.newPage()
}
const countAs = async (page: Page, id: string) => {
  const r = await page.request.get(`/p/${PID}/v1/data/query/production`, { params: { query: `count(*[_id in [$id, "drafts." + $id]])`, $id: JSON.stringify(id), perspective: 'raw' } })
  expect(r.ok(), await r.text()).toBe(true)
  return (await r.json()).result as number
}

test('share a post with chosen people: restrict, add with the picker, badges, outsiders see nothing, open again', async ({ page, api, browser }) => {
  const tag = uid('shr')
  const id = await createDoc(api, 'post', { title: `${tag} pay review`, author: 'ada-lovelace', _sites: ['main'] }, { publish: true })

  await openDoc(page, 'post', id)
  await expect(page.getByTestId('restricted-badge')).toHaveCount(0)
  // Keyboard: focus the Share button and open the popover with Enter.
  await page.getByTestId('share-button').focus()
  await page.keyboard.press('Enter')
  const pop = page.getByTestId('share-popover')
  await expect(pop.getByTestId('share-open')).toBeVisible()
  await pop.getByTestId('share-restrict').click()
  await expect(pop.getByTestId('share-restricted')).toBeVisible()
  await expect(page.getByTestId('restricted-badge')).toBeVisible()
  // The admin is on the list with full access, then the row that says project admins always have it.
  const listed = (p: Page) => p.getByTestId('share-popover').getByRole('list', { name: 'People with access' }).getByTestId('share-person')
  await expect(listed(page)).toHaveCount(2)

  // The people picker: find Mira, add her with the keyboard at the default level (Can view).
  await pop.getByTestId('share-search').fill('mira')
  const add = pop.getByRole('button', { name: /^Add Mira/ })
  await expect(add).toHaveCount(1)
  await add.focus()
  await page.keyboard.press('Enter')
  await expect(listed(page).filter({ hasText: 'Mira' })).toBeVisible()
  await expect(pop.getByTestId('share-search')).toHaveValue('')

  // The list beside the editor marks the row.
  await page.reload()
  const desk = page.getByTestId('desk-list')
  await desk.getByRole('textbox', { name: 'Search documents' }).fill(tag)
  const row = desk.getByTestId('doc-list').locator('[data-desk-item]').filter({ hasText: tag })
  await expect(row).toHaveCount(1)
  await expect(desk.getByTestId('row-restricted')).toHaveCount(1)

  // Leo is not invited: no document, no count, no row.
  const leo = await signIn(browser, 'leo@example.com')
  expect(await countAs(leo, id)).toBe(0)
  expect((await (await leo.request.get(`/p/${PID}/v1/data/doc/production/${id}`)).json()).documents).toEqual([])
  expect((await leo.request.get(`/p/${PID}/v1/access/production/${id}`)).status()).toBe(404)
  // The posts' table view, searched for the post: nothing.
  await leo.goto(studio('/content/post'))
  await expect(leo.getByRole('heading', { name: 'Blog posts' })).toBeVisible()
  await leo.getByRole('textbox', { name: 'Search documents' }).first().fill(tag)
  await expect(leo.getByText(/^0 documents$/)).toBeVisible()
  await expect(leo.getByText(`${tag} pay review`)).toHaveCount(0)
  await leo.context().close()

  // Mira is invited at Can view: she opens it, and sees the list without controls.
  const mira = await signIn(browser, 'mira@example.com')
  expect(await countAs(mira, id)).toBeGreaterThan(0)
  await openDoc(mira, 'post', id)
  await expect(mira.getByTestId('restricted-badge')).toBeVisible()
  await mira.getByTestId('share-button').click()
  const miraPop = mira.getByTestId('share-popover')
  await expect(listed(mira)).toHaveCount(3)
  await expect(miraPop.getByTestId('share-remove')).toHaveCount(0)
  await expect(miraPop.getByTestId('share-search')).toHaveCount(0)
  await mira.context().close()

  // Open to all members: a confirmation dialog, then the badge is gone.
  await openDoc(page, 'post', id)
  await page.getByTestId('share-button').click()
  await pop.getByTestId('share-lift').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Open to all members' }).click()
  await expect(page.getByTestId('restricted-badge')).toHaveCount(0)
})
