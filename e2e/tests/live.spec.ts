// TES-008: live document updates. An edit in a second tab shows in the first (with an "updated by" notice), and a
// remote change that arrives while the first tab has unsaved edits never overwrites them.
import { test, expect, uid, openDoc, createDoc, groq, PID } from '../support/fixtures.ts'

test('live: an edit in a second tab shows in the first; unsaved local edits are kept', async ({ page, context, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Live ') })
  await openDoc(page, 'author', id)
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  const role = page.getByRole('textbox', { name: 'Role', exact: true })

  const second = await context.newPage()
  await openDoc(second, 'author', id)
  const renamed = uid('Edited in tab two ')
  await second.getByRole('textbox', { name: 'Name', exact: true }).fill(renamed)
  await expect(second.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect(second.getByTestId('remote-change')).toHaveCount(0) // a tab is never told about its own edits

  // The first tab follows: the value updates and a quiet notice names who changed it.
  await expect(name).toHaveValue(renamed)
  const notice = page.getByTestId('remote-change')
  await expect(notice).toContainText('updated this document')
  await expect(notice).toContainText('another tab')
  await notice.getByRole('button', { name: 'Dismiss' }).click()
  await expect(notice).toHaveCount(0)
  await second.close()

  // Unsaved local edits: type, and change another field elsewhere before the autosave fires.
  const local = uid('Local role ')
  await role.fill(local)
  const res = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { name: `${renamed} (agent)` } } }] } })
  expect(res.ok()).toBeTruthy()
  await expect(page.getByTestId('remote-change')).toHaveAttribute('data-kept', 'true')
  await expect(role).toHaveValue(local)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  // Both changes survive: the remote name and the local role.
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0]{name, role}`, 'raw')).toEqual({ name: `${renamed} (agent)`, role: local })
  await expect(name).toHaveValue(`${renamed} (agent)`)
})

test('live: typing while a remote change is still loading is kept, on screen and saved (TES-369)', async ({ page, api }) => {
  // The page's clock runs as usual; fastForward below fires the autosave debounce at once instead of waiting for it.
  await page.clock.install()
  const id = await createDoc(api, 'author', { name: uid('Slow ') })
  await openDoc(page, 'author', id)
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  const role = page.getByRole('textbox', { name: 'Role', exact: true })
  await expect(name).toHaveValue(/^Slow /)

  // Hold the editor's reload of the document (a busy server) until the local typing is done and its autosave is due.
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  let held = 0
  await page.route(`**/data/info/production/${id}`, async (route) => { held++; await gate; await route.continue() })
  const renamed = uid('Remote ')
  const res = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { name: renamed } } }] } })
  expect(res.ok()).toBeTruthy()
  await expect.poll(() => held).toBeGreaterThan(0) // the editor saw the change and is reloading

  const local = uid('Typed meanwhile ')
  await role.fill(local)
  await page.clock.fastForward(1_200) // past the 800 ms autosave debounce: the save must wait for the new revision
  release()

  await expect(name).toHaveValue(renamed)
  await expect(role).toHaveValue(local)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0]{name, role}`, 'raw')).toEqual({ name: renamed, role: local })
  await page.unroute(`**/data/info/production/${id}`)
})
