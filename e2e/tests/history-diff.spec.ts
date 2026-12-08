// TES-482 (N4): the History view compares rich text block by block (added, removed and changed blocks with the words
// that changed), and restores one field or one block of a revision into the draft. Desktop and 375 px.
import { test, expect, createDoc, openDoc, seeded, PID } from '../support/fixtures.ts'
import { request, type Page } from '@playwright/test'

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('history: rich text diff by block and word; restore a block and a field', async ({ page, api }) => {
  const id = await createDoc(api, 'post', { title: 'Diff page', body: [block('a', 'Writes about cities and trains.'), block('b', 'Lives in Lisbon.'), block('c', 'Speaks three languages.')] })
  const first = (await (await api.get(`/p/${PID}/v1/data/history/production/documents/${id}`)).json()).revisions[0].rev as string
  // A token's edit is agent-tagged, so the store keeps it as a revision of its own (a person's quick edits merge).
  const tok = await api.post(`/v1/projects/${PID}/tokens`, { data: { label: 'e2e history diff', permissions: ['content:read', 'content:write'] } })
  expect(tok.status(), await tok.text()).toBe(201)
  const { token, secret } = await tok.json()
  const agent = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
  const edit = await agent.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id,
    patch: { set: { title: 'Diff page (new)', body: [block('a', 'Writes about cities, ferries and trains.'), block('n', 'New: a weekly newsletter.'), block('c', 'Speaks three languages.')] } } }] } })
  expect(edit.ok(), await edit.text()).toBe(true)
  try {
    await openDoc(page, 'post', id)
    const url = new URL(page.url())
    url.searchParams.set('history', first)
    await page.goto(url.toString())
    const compare = page.getByTestId('history-compare')
    await expect(compare).toHaveAttribute('data-state', 'ready')
    const body = compare.locator('[data-testid="history-field"][data-field="body"]')
    const diff = body.getByTestId('pt-diff')
    await expect(diff.getByTestId('pt-diff-summary')).toHaveText('1 added · 1 removed · 1 changed')
    const changed = diff.locator('[data-testid="pt-diff-block"][data-status="changed"]')
    await expect(changed.locator('ins')).toHaveText(', ferries')
    await expect(diff.locator('[data-testid="pt-diff-block"][data-status="removed"]')).toContainText('Lives in Lisbon.')
    await expect(diff.locator('[data-testid="pt-diff-block"][data-status="added"]')).toContainText('New: a weekly newsletter.')
    await noOverflow(page)
    // Restore the removed block: it comes back after the block before it, the rest stays.
    await diff.locator('[data-testid="pt-diff-block"][data-status="removed"]').getByTestId('pt-diff-restore-block').click()
    await expect(page.getByText('Block restored in the draft')).toBeVisible()
    await expect.poll(async () => {
      const r = await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()
      return r.documents[0]?.body?.map((b: { _key: string }) => b._key).join(',')
    }).toBe('a,b,n,c')
    // Restore one field: confirm, and only that field changes.
    await compare.locator('[data-testid="history-field"][data-field="title"]').getByTestId('history-restore-field').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore field' }).click()
    await expect(page.getByText('Field restored in the draft')).toBeVisible()
    await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents[0]?.title).toBe('Diff page')
    const draft = (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents[0]
    expect(draft.body[0].children[0].text).toBe('Writes about cities, ferries and trains.')
  } finally {
    await agent.dispose()
    await api.delete(`/v1/projects/${PID}/tokens/${token.id}`)
    await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
  }
})
