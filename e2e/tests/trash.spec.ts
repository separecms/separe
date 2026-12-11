// 0.40 (TES-387): the Trash. Deleting in the editor says "Moved to Trash" with Undo; the Trash screen finds items by
// title, opens an item on its own page (trash-detail.spec.ts), restores one or several, and deletes permanently after a confirmation
// dialog (never window.confirm). TES-649: deleted notes and discussions on their own tabs (comments: comments.spec.ts);
// TES-660: Delete forever for notes and discussions.
// Runs on desktop and at 375 px.
import { test, expect, createDoc, openDoc, studio, uid, PID } from '../support/fixtures.ts'

const del = (api: import('@playwright/test').APIRequestContext, id: string) =>
  api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
const exists = async (api: import('@playwright/test').APIRequestContext, id: string) =>
  ((await (await api.get(`/p/${PID}/v1/data/doc/production/${id},drafts.${id}`)).json()).documents as unknown[]).filter(Boolean).length > 0

test('editor: deleting moves the document to the Trash, and Undo brings it back published', async ({ page, api }) => {
  const name = `Trash undo ${uid()}`
  const id = await createDoc(api, 'author', { name }, { publish: true })
  try {
    await openDoc(page, 'author', id)
    await page.getByTestId('publish-menu').click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('You can restore it from the Trash')
    await dialog.getByRole('button', { name: 'Delete document' }).click()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Moved to Trash' })
    await expect(toast).toBeVisible()
    await expect.poll(() => exists(api, id)).toBe(false)
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Document restored' })).toBeVisible()
    await expect.poll(async () => ((await (await api.get(`/p/${PID}/v1/data/doc/production/${id}`)).json()).documents[0]?.name)).toBe(name)
  } finally { await del(api, id) }
})

// TES-389: the server side (recording, moving back, moved-since checks) is covered by test/trash-followups.test.ts; the
// demo has no tree type, so this adds child pages to the real answers and checks what the item page and the toast say.
test('Trash item page: a tree page lists the child pages its deletion moved up; Restore says how many moved back', async ({ page, api }) => {
  const name = `Trash children ${uid()}`
  const id = await createDoc(api, 'author', { name }, { publish: true })
  expect((await del(api, id)).ok()).toBe(true)
  const children = [{ id: 'kid-a', title: 'Getting started', state: 'back' }, { id: 'kid-b', title: 'Moved elsewhere', state: 'moved' }]
  await page.route(`**/v1/trash/production/${id}`, async (route) => {
    const r = await route.fetch()
    await route.fulfill({ response: r, json: { ...(await r.json()), children } })
  })
  await page.route('**/v1/trash/production/restore', async (route) => {
    const r = await route.fetch()
    await route.fulfill({ response: r, json: { ...(await r.json()), children: { movedBack: ['kid-a'], skipped: [{ id: 'kid-b', reason: 'moved' }] } } })
  })
  try {
    await page.goto(studio('/trash'))
    await page.getByRole('textbox', { name: 'Search the Trash' }).fill(name)
    await expect(page).toHaveURL(/[?&]q=/) // the search is applied (a late update would replace the item's navigation)
    await page.getByTestId('trash-row').filter({ hasText: name }).getByRole('button', { name: /More actions/ }).click()
    await page.getByRole('menuitem', { name: 'Open' }).click()
    const detail = page.locator('[data-testid=trash-detail][data-state=ready]')
    const kids = detail.getByTestId('trash-children')
    await expect(kids.getByRole('heading', { name: 'Child pages moved up when it was deleted' })).toBeVisible()
    await expect(kids.getByRole('listitem')).toHaveCount(2)
    await expect(kids.getByRole('listitem').first()).toContainText('Moves back on restore')
    await expect(kids.getByRole('listitem').last()).toContainText('Moved since: stays')
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(over).toBeLessThanOrEqual(1)
    await detail.getByTestId('trash-restore').click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '1 child page moved back' })).toBeVisible()
    await expect.poll(() => exists(api, id)).toBe(true)
  } finally { await del(api, id) }
})

test('Trash screen: search, selection, bulk restore and delete permanently', async ({ page, api }) => {
  const tag = uid('tr')
  const [a, b, c] = await Promise.all(['Alpha', 'Beta', 'Gamma'].map((n) => createDoc(api, 'author', { name: `${tag} ${n}` }, { publish: true })))
  for (const id of [a, b, c]) expect((await del(api, id)).ok()).toBe(true)
  try {
    await page.goto(studio('/trash'))
    await expect(page.getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible()
    await page.getByRole('textbox', { name: 'Search the Trash' }).fill(tag)
    const rows = page.getByTestId('trash-row')
    await expect(rows).toHaveCount(3)

    // TES-468: the shared DataTable selection. Shift-click selects the range from the last row clicked; the header box
    // selects and clears the page; selected rows are highlighted.
    const selection = page.getByTestId('trash-selection')
    await rows.nth(0).getByRole('checkbox').click()
    await rows.nth(2).getByRole('checkbox').click({ modifiers: ['Shift'] })
    await expect(selection).toContainText('3 selected')
    await expect(rows.nth(1)).toHaveAttribute('data-state', 'selected')
    const all = page.getByRole('checkbox', { name: 'Select all on this page' })
    await expect(all).toBeChecked()
    await all.uncheck()
    await expect(selection).toHaveCount(0)
    await rows.nth(1).getByRole('checkbox').check()
    await expect(all).toHaveAttribute('data-state', 'indeterminate')
    await all.check()
    await expect(selection).toContainText('3 selected')
    await selection.getByRole('button', { name: 'Clear' }).click()
    await expect(selection).toHaveCount(0)

    // Bulk: select two, restore them; then delete the third permanently (shadcn alert dialog). The item's page, its
    // Restore and the way back to the filtered list: trash-detail.spec.ts.
    await rows.filter({ hasText: `${tag} Alpha` }).getByRole('checkbox').check()
    await rows.filter({ hasText: `${tag} Beta` }).getByRole('checkbox').check()
    await expect(page.getByTestId('trash-selection')).toContainText('2 selected')
    await page.getByTestId('trash-selection').getByRole('button', { name: 'Restore' }).click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '2 items restored' })).toBeVisible()
    await expect(rows).toHaveCount(1)
    await expect.poll(() => exists(api, a)).toBe(true)
    await expect.poll(() => exists(api, b)).toBe(true)

    await rows.first().getByRole('button', { name: /More actions/ }).click()
    await page.getByRole('menuitem', { name: 'Delete permanently' }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('cannot be undone')
    await confirm.getByRole('button', { name: 'Delete permanently' }).click()
    await expect(page.getByText('The Trash is empty').or(page.getByText('Nothing matches these filters'))).toBeVisible()
    expect((await api.get(`/p/${PID}/v1/trash/production/${c}`)).status()).toBe(404)
    expect((await (await api.get(`/p/${PID}/v1/data/history/production/documents/${c}`)).json()).revisions).toEqual([])

    // The page fits the screen (375 px project).
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(over).toBeLessThanOrEqual(1)
  } finally {
    for (const id of [a, b]) await del(api, id)
  }
})

test('TES-649: the one Trash holds deleted notes and discussions too, each on its tab, with Restore', async ({ page, api }) => {
  const note = `Trash note ${uid()}`
  const n = await api.post(`/p/${PID}/v1/notes/production`, { data: { title: note, visibility: 'shared' } })
  expect(n.status(), await n.text()).toBe(201)
  const nid = (await n.json()).note.id as string
  expect((await api.delete(`/p/${PID}/v1/notes/production/${nid}`)).ok()).toBe(true)
  const topic = `Trash discussion ${uid()}`
  const d = await api.post(`/v1/projects/${PID}/discussions`, { data: { title: topic, body: 'Soon in the Trash' } })
  expect(d.status(), await d.text()).toBe(201)
  const did = (await d.json()).discussion.id as string
  expect((await api.delete(`/v1/projects/${PID}/discussions/${did}`)).ok()).toBe(true)
  try {
    await page.goto(studio('/trash'))
    await expect(page.getByTestId('trash-kinds')).toBeVisible()
    await page.getByTestId('trash-kind-notes').click()
    await expect(page).toHaveURL(/kind=notes/)
    const noteRow = page.getByTestId('team-trash-row').filter({ hasText: note })
    await expect(noteRow).toHaveAttribute('data-kind', 'note')
    await noteRow.getByTestId('team-trash-restore').click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Note restored' })).toBeVisible()
    await expect(noteRow).toHaveCount(0)
    expect((await api.get(`/p/${PID}/v1/notes/production/${nid}`)).status()).toBe(200)

    await page.getByTestId('trash-kind-discussions').click()
    const discussionRow = page.getByTestId('team-trash-row').filter({ hasText: topic })
    await expect(discussionRow).toHaveAttribute('data-kind', 'discussion')
    await expect(discussionRow.getByTestId('team-trash-purge')).toBeVisible() // TES-660: discussions are deleted for good too
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(over).toBeLessThanOrEqual(1)
    await discussionRow.getByTestId('team-trash-restore').click()
    await expect(discussionRow).toHaveCount(0)
    expect((await api.get(`/v1/projects/${PID}/discussions/${did}`)).status()).toBe(200)
    // TES-799: each kind is a view with the list header: the search in the URL, the count, Group by in Display.
    await expect(page.getByTestId('trash-discussions-header')).toBeVisible()
    await page.getByTestId('list-display').click()
    await page.getByTestId('list-display-group').click()
    await page.getByRole('option', { name: 'Kind' }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/group=kind/)
    // A search that finds nothing says so.
    await page.getByLabel('Search deleted items').fill(`nothing ${uid()}`)
    await expect(page).toHaveURL(/q=nothing/)
    await expect(page.getByText('Nothing matches this search')).toBeVisible()
    await expect(page.getByTestId('list-count')).toHaveText('0 items')
  } finally {
    await api.delete(`/p/${PID}/v1/notes/production/${nid}`)
    await api.delete(`/v1/projects/${PID}/discussions/${did}`)
  }
})

test('TES-660: Delete forever for a deleted note and a deleted discussion, after a confirmation', async ({ page, api }) => {
  const note = `Purge note ${uid()}`
  const n = await api.post(`/p/${PID}/v1/notes/production`, { data: { title: note, visibility: 'shared' } })
  expect(n.status(), await n.text()).toBe(201)
  const nid = (await n.json()).note.id as string
  expect((await api.delete(`/p/${PID}/v1/notes/production/${nid}`)).ok()).toBe(true)
  const topic = `Purge discussion ${uid()}`
  const d = await api.post(`/v1/projects/${PID}/discussions`, { data: { title: topic, body: 'Gone for good soon' } })
  expect(d.status(), await d.text()).toBe(201)
  const did = (await d.json()).discussion.id as string
  expect((await api.delete(`/v1/projects/${PID}/discussions/${did}`)).ok()).toBe(true)

  await page.goto(studio('/trash?kind=notes'))
  const noteRow = page.getByTestId('team-trash-row').filter({ hasText: note })
  await noteRow.getByRole('button', { name: `Delete ${note} forever` }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Delete this note forever?')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(noteRow).toHaveCount(1)
  // Keyboard: the bin button takes Enter.
  await noteRow.getByTestId('team-trash-purge').focus()
  await page.keyboard.press('Enter')
  await confirm.getByRole('button', { name: 'Delete forever' }).click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Note deleted forever' })).toBeVisible()
  await expect(noteRow).toHaveCount(0)
  expect((await api.post(`/p/${PID}/v1/trash/production/restore`, { data: { kind: 'notes', id: nid } })).status()).toBe(404)

  await page.getByTestId('trash-kind-discussions').click()
  const discussionRow = page.getByTestId('team-trash-row').filter({ hasText: topic })
  await discussionRow.getByTestId('team-trash-purge').click()
  await expect(confirm).toContainText('every reply in it')
  await confirm.getByRole('button', { name: 'Delete forever' }).click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Discussion deleted forever' })).toBeVisible()
  await expect(discussionRow).toHaveCount(0)
  expect((await api.get(`/v1/projects/${PID}/discussions/${did}`)).status()).toBe(404)
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(over).toBeLessThanOrEqual(1)
})
