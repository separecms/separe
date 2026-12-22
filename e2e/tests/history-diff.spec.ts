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
    url.searchParams.set('against', 'current') // the rest of a revision's view: the next test
    await page.goto(url.toString())
    const compare = page.getByTestId('history-compare')
    await expect(compare).toHaveAttribute('data-state', 'ready')
    const body = compare.locator('[data-testid="proposal-change"][data-path="body"]')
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
    await compare.locator('[data-testid="proposal-change"][data-path="title"]').getByTestId('history-restore-field').click()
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

// TES-950: a revision opens with what it changed (against the version before it); the switch compares with the current one.
test('history: what an edit changed, its author once, nested parts by name, a long name, the keyboard', async ({ page, api }) => {
  const id = await createDoc(api, 'post', { title: 'Edit by edit', excerpt: 'First text.', seo: { metaTitle: 'Old meta title', metaDescription: 'Stays the same.' } })
  const label = `Nightly synchronisation of the website content ${'for every region and language '.repeat(3)}`.slice(0, 118).trim()
  const agents: { ctx: Awaited<ReturnType<typeof request.newContext>>; token: string }[] = []
  // Two tokens, so the two edits are entries of their own.
  const edit = async (name: string, set: Record<string, unknown>) => {
    const { token, secret } = await (await api.post(`/v1/projects/${PID}/tokens`, { data: { label: name, permissions: ['content:read', 'content:write'] } })).json()
    const ctx = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
    agents.push({ ctx, token: token.id })
    const r = await ctx.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set } }] } })
    expect(r.ok(), await r.text()).toBe(true)
  }
  try {
    await edit(label, { 'seo.metaTitle': 'New meta title' })
    await edit('e2e history second', { excerpt: 'Second text.' })
    await openDoc(page, 'post', id)
    await page.goto(`${page.url().split('?')[0]}?history=revisions`)
    const view = page.getByTestId('history-view'), compare = view.getByTestId('history-compare')
    const rows = view.getByTestId('history-revision')
    await expect(rows).toHaveCount(3)
    // The newest revision is open; each row names its changed fields.
    await expect(rows.first()).toHaveAttribute('aria-current', 'true')
    await expect(view.getByTestId('history-changed')).toHaveText(['Excerpt', 'SEO', 'The document was created'])
    await expect(compare.getByTestId('history-summary')).toHaveText('1 field changed')
    await expect(compare.getByTestId('history-restore')).toHaveCount(0) // it is the current version
    // The arrow keys move through the revisions; the full name shows on focus.
    await rows.first().focus()
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toBeFocused()
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true')
    await expect(page.getByRole('tooltip')).toContainText(label)
    await expect(compare.getByTestId('history-writer')).toHaveText(label)
    await expect(compare.getByTestId('history-facts')).toContainText('ThroughAPI')
    // Only the changed part of the SEO object, by name, with the words marked.
    const part = compare.getByTestId('field-diff-part')
    await expect(part).toHaveCount(1)
    await expect(part.locator('p').first()).toHaveText('Meta title') // the card is titled SEO
    await expect(part.locator('del')).toHaveText('Old')
    await expect(part.locator('ins')).toHaveText('New')
    await expect(compare.getByText('{')).toHaveCount(0)
    await noOverflow(page)
    // Against the current version the excerpt differs, not the SEO; the switch survives a reload.
    await compare.getByTestId('history-against-current').click()
    await expect(page).toHaveURL(/[?&]against=current/)
    await expect(compare.getByTestId('history-summary')).toHaveText('1 field differs from the current version')
    await expect(compare.getByTestId('proposal-change')).toHaveAttribute('data-path', 'excerpt')
    await page.reload()
    await expect(compare).toHaveAttribute('data-against', 'current')
    // The first revision: restoring one field takes its value, whichever comparison is open.
    await compare.getByTestId('history-against-before').click()
    await rows.last().click()
    await expect(compare.getByTestId('history-header')).toContainText('Created')
    await compare.locator('[data-testid="proposal-change"][data-path="excerpt"]').getByTestId('history-restore-field').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore field' }).click()
    await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents[0]?.excerpt).toBe('First text.')
    expect((await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents[0].seo.metaTitle).toBe('New meta title')
  } finally {
    for (const a of agents) { await a.ctx.dispose(); await api.delete(`/v1/projects/${PID}/tokens/${a.token}`) }
    await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
  }
})

test('history: a reference shows the title of its document, a deleted one its id', async ({ page, api }) => {
  const credit = (id: string) => [{ _key: 'c1', _type: 'bylineCredit', person: { _type: 'reference', _ref: id }, role: 'author' }]
  const act = async (actions: unknown[]) => { const r = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions } }); expect(r.ok(), await r.text()).toBe(true) }
  const person = await createDoc(api, 'author', { name: 'Somebody who leaves' })
  await act([{ actionType: 'sanity.action.document.publish', publishedId: person }])
  const id = await createDoc(api, 'post', { title: 'Two bylines', author: credit(person) })
  try {
    await act([{ actionType: 'sanity.action.document.publish', publishedId: id }]) // so the next edit is an entry of its own
    await act([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { author: credit('ada-lovelace') } } }])
    await openDoc(page, 'post', id)
    await page.goto(`${page.url().split('?')[0]}?history=revisions`)
    const row = page.getByTestId('history-revision').filter({ hasText: 'Byline' }).first()
    await row.click()
    const refs = page.getByTestId('history-compare').locator('[data-testid="proposal-change"][data-path="author"]').getByTestId('field-diff-ref')
    await expect(refs).toHaveText(['Somebody who leaves', 'Ada Lovelace'])
    // Published still refers to the person: publish the new byline, then the person can go.
    await act([{ actionType: 'sanity.action.document.publish', publishedId: id }])
    await act([{ actionType: 'sanity.action.document.delete', publishedId: person }])
    await page.reload()
    await expect(refs).toHaveText([person, 'Ada Lovelace'])
  } finally {
    await act([{ actionType: 'sanity.action.document.delete', publishedId: id }])
  }
})
