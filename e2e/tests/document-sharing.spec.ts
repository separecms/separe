// TES-556: a document shared with chosen people. The admin restricts a post in the People part of the editor's Share
// dialog (TES-888: one dialog with the preview link), adds a
// member with the people picker at a level, the header and the list show Restricted, a member who is not invited gets
// nothing (404, no list row, no count), the invited member opens it and sees the list read-only, and Open to all
// members (a confirmation dialog, never window.confirm) lifts it. Keyboard: the dialog opens and adds with keys.
import type { Browser, Page } from '@playwright/test'
import { test, expect, uid, createDoc, openDoc, seeded, studio, PID } from '../support/fixtures.ts'

// TES-918: Enter on the Share button right after the page loads once opened nothing, and 40 runs with a slow browser and API
// answers in random order did not repeat it. A failure here keeps its trace (test-results/), which shows what had the focus.
test.use({ trace: 'retain-on-failure' })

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
  // Keyboard: focus the Share button and open the dialog with Enter. A document open to the project opens on its
  // Preview link part where the post has one; the People tab is next to it.
  await page.getByTestId('share-button').focus()
  await page.keyboard.press('Enter')
  const pop = page.getByTestId('share-dialog')
  await expect(pop).toBeVisible()
  if (await pop.getByTestId('share-tab-people').count()) await pop.getByTestId('share-tab-people').click()
  await expect(pop).toHaveAttribute('data-part', 'people')
  await expect(pop.getByTestId('share-open')).toBeVisible()
  await pop.getByTestId('share-restrict').click()
  await expect(pop.getByTestId('share-restricted')).toBeVisible()
  await expect(page.getByTestId('restricted-badge')).toBeVisible()
  // The admin is on the list with full access, then the row that says project admins always have it.
  const listed = (p: Page) => p.getByTestId('share-dialog').getByRole('list', { name: 'People with access' }).getByTestId('share-person')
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
  const miraPop = mira.getByTestId('share-dialog')
  await expect(miraPop).toHaveAttribute('data-part', 'people') // restricted: People first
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

// TES-852: Lock editing. The admin locks a page from the editor's document menu (a confirmation dialog), the header says
// who may edit, the Share dialog shows General access (Can view) and adds Mira with Can edit. Leo (a contributor not on
// the list) still reads it everywhere (the list marks it), but his editor is read-only with the reason, and a save over
// the API is refused with document_locked and its hint. Unlock says who edits again, then the lock is gone.
test('lock editing: the menu locks, the badge says who edits, others read it read-only, unlock gives editing back', async ({ page, api, browser }) => {
  const tag = uid('lck')
  const id = await createDoc(api, 'post', { title: `${tag} travel policy`, author: 'ada-lovelace', _sites: ['main'] }, { publish: true })

  await openDoc(page, 'post', id)
  await expect(page.getByTestId('locked-badge')).toHaveCount(0)
  await page.getByTestId('editor-panels-menu').click()
  await page.getByTestId('menu-lock').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Everyone keeps reading')
  await dialog.getByRole('button', { name: 'Lock editing' }).click()
  await expect(page.getByTestId('locked-badge')).toContainText('Locked · Only you can edit')

  // The Share dialog opens on People (the document is locked): General access is Can view; add Mira with Can edit.
  await page.getByTestId('share-button').click()
  const pop = page.getByTestId('share-dialog')
  await expect(pop).toHaveAttribute('data-part', 'people')
  await expect(pop.getByTestId('share-locked')).toBeVisible()
  await expect(pop.getByTestId('share-general-access')).toContainText('Can view')
  await expect(pop.getByTestId('share-general-hint')).toContainText('Everyone in the project can open it')
  await expect(pop.getByTestId('share-level').last()).toContainText('Can edit') // the picker's level on a locked document
  await pop.getByTestId('share-search').fill('mira')
  await pop.getByRole('button', { name: /^Add Mira/ }).click()
  await expect(pop.getByRole('list', { name: 'People with access' }).getByTestId('share-person').filter({ hasText: 'Mira' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('locked-badge')).toContainText('Locked · You and 1 other can edit')

  // Leo reads it (the list marks it), but may not change it.
  const leo = await signIn(browser, 'leo@example.com')
  expect(await countAs(leo, id)).toBeGreaterThan(0)
  await openDoc(leo, 'post', id)
  await expect(leo.getByTestId('locked-badge')).toContainText(/and 1 other can edit/)
  await expect(leo.getByTestId('editor-read-only')).toContainText('Locked: only')
  await expect(leo.getByTestId('editor-read-only')).toContainText('Ask someone with full access')
  const csrf = (await (await leo.request.get('/v1/auth/me')).json()).csrfToken as string
  const save = await leo.request.post(`/p/${PID}/v1/data/actions/production`, { headers: { 'x-csrf-token': csrf }, data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { title: 'Leo was here' } } }] } })
  expect(save.status()).toBe(403)
  const err = (await save.json()).error
  expect(err.code).toBe('document_locked')
  expect(err.hint).toMatch(/full access/)
  const desk = leo.getByTestId('desk-list')
  await desk.getByRole('textbox', { name: 'Search documents' }).fill(tag)
  await expect(desk.getByTestId('row-locked')).toHaveCount(1)
  await leo.context().close()

  // Unlock: the confirmation names who edits again; then the badge is gone.
  await page.getByTestId('editor-panels-menu').click()
  await page.getByTestId('menu-unlock').click()
  await expect(dialog).toContainText('can change it again:')
  await dialog.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.getByTestId('locked-badge')).toHaveCount(0)
})
