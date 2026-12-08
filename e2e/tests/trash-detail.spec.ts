// The Trash item page (owner request 2026-11-16): a deleted item opens on /trash/<id> instead of a preview sheet. The
// header has the deletion facts and the actions; the body shows the deleted version read-only, with references
// resolved to their titles (a link while the document exists, "Missing document" when not). The back link keeps the
// list's filters, a reload stays on the page, an unknown id is a not-found state, media files get a preview. Desktop
// and 375 px.
import { test, expect, createDoc, studio, uid, PID } from '../support/fixtures.ts'
import { png } from '../support/png.ts'
import type { APIRequestContext, Page } from '@playwright/test'

const act = (api: APIRequestContext, actions: unknown[]) => api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions } })
const del = (api: APIRequestContext, id: string) => act(api, [{ actionType: 'sanity.action.document.delete', publishedId: id }])
const versions = async (api: APIRequestContext, id: string) => {
  const pub = ((await (await api.get(`/p/${PID}/v1/data/doc/production/${id}`)).json()).documents as unknown[]).filter(Boolean).length > 0
  const draft = ((await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents as unknown[]).filter(Boolean).length > 0
  return { pub, draft }
}
const ref = (id: string, key?: string) => ({ _type: 'reference', _ref: id, ...(key ? { _key: key } : {}) })
const block = (key: string, text: string, extra: Record<string, unknown> = {}) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }], ...extra })
/** An action of the item: a button in the header, or on a phone an item of the "More actions" menu (TES-730). */
const press = async (page: Page, testId: string) => {
  await page.locator('[data-testid=trash-detail][data-state=ready]').getByTestId('trash-actions').waitFor()
  const more = page.getByTestId('trash-more')
  if (await more.isVisible()) await more.click()
  await page.getByTestId(testId).click()
}
const toast = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text })
const noOverflow = async (page: Page) => {
  const over = await page.evaluate(() => {
    const el = document.querySelector('[data-testid=trash-detail]')
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, el ? el.scrollWidth - el.clientWidth : 0)
  })
  expect(over).toBeLessThanOrEqual(1)
}

test('a deleted post opens on its own page: deletion facts, resolved references, back keeps the filters, reload, restore as draft and restore', async ({ page, api }) => {
  const tag = uid('td')
  const author = await createDoc(api, 'author', { name: `${tag} Ada` }, { publish: true })
  const [kept, gone] = await Promise.all(['Kept', 'Gone'].map((n) => createDoc(api, 'category', { title: { en: `${tag} ${n}` }, slug: { _type: 'slug', current: `${tag}-${n.toLowerCase()}` } }, { publish: true })))
  const post = await createDoc(api, 'post', {
    title: `${tag} Post`, slug: { _type: 'slug', current: `${tag}-post` }, publishedAt: '2026-11-05T10:00:00Z', _lang: 'en',
    author: ref(author), categories: [ref(kept, 'k1'), ref(gone, 'k2')], tags: ['alpha', 'beta'],
    body: [block('b1', 'A heading in the body', { style: 'h2' }), block('b2', 'First point', { listItem: 'bullet', level: 1 }), block('b3', 'Plain paragraph')],
  }, { publish: true })
  try {
    expect((await del(api, post)).ok()).toBe(true)
    expect((await del(api, gone)).ok(), 'the deleted post no longer holds the category').toBe(true)

    // The list opens the item's page (a link; Enter works), with the filters in the URL.
    await page.goto(studio(`/trash?q=${tag}&type=post`))
    const row = page.getByTestId('trash-row').filter({ hasText: `${tag} Post` })
    await expect(row).toHaveCount(1)
    await row.getByRole('link', { name: `Open ${tag} Post` }).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/trash/${post}\\?`))
    const detail = page.locator('[data-testid=trash-detail][data-state=ready]')
    await expect(detail.getByRole('heading', { level: 1, name: `${tag} Post` })).toBeVisible()

    // Deletion facts.
    await expect(detail.getByTestId('trash-deleted-by')).toContainText('Demo Admin')
    await expect(detail.getByTestId('trash-deleted-at')).toContainText(/just now|seconds? ago|minute/)
    // TES-472: one date format: every date is relative first, with the exact time under it.
    const whens = detail.getByTestId('trash-facts').getByTestId('trash-when')
    expect(await whens.count()).toBeGreaterThanOrEqual(2)
    for (const w of await whens.all()) await expect(w).toHaveText(/ago|^in |now|^next |^last |tomorrow|yesterday/)
    await expect(detail.getByTestId('trash-was')).toContainText('Published')
    await expect(detail.getByTestId('trash-id')).toContainText(post)
    await expect(detail.getByTestId('trash-lang')).toContainText('en')

    // The body: references resolved to titles (links while they exist), a missing one says so; tags as chips; Portable
    // Text with its heading; no raw ids or JSON.
    const preview = detail.getByTestId('trash-preview')
    const authorRow = preview.locator('[data-field=author]')
    await expect(authorRow.getByRole('link', { name: `${tag} Ada` })).toHaveAttribute('href', new RegExp(`/${author}$`))
    const cats = preview.locator('[data-field=categories]')
    await expect(cats.getByRole('link', { name: `${tag} Kept` })).toBeVisible()
    await expect(cats.getByTestId('ref-chip').filter({ hasText: 'Missing document' })).toHaveCount(1)
    await expect(preview.locator('[data-field=tags]')).toContainText('alpha')
    await expect(preview.locator('[data-field=body] [data-style=h2]')).toHaveText('A heading in the body')
    await expect(preview.locator('[data-field=body] [data-list-item=bullet]')).toHaveText('First point')
    await expect(preview).not.toContainText(`→ ${author}`)
    await expect(preview.locator('[data-field=publishedAt]')).not.toContainText('2026-11-05T10:00')
    await noOverflow(page)

    // Reload stays on the page; Back returns to the list with its search and type filter.
    await page.reload()
    await expect(detail.getByRole('heading', { level: 1, name: `${tag} Post` })).toBeVisible()
    await detail.getByTestId('trash-back').click()
    await expect(page.getByTestId('trash-page')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Search the Trash' })).toHaveValue(tag)
    expect(new URL(page.url()).searchParams.get('type')).toBe('post')
    await expect(row).toHaveCount(1)

    // Restore as draft: back on the list, the post exists as a draft only.
    await row.getByRole('link', { name: `Open ${tag} Post` }).click()
    await press(page, 'trash-restore-draft')
    await expect(toast(page, 'Restored as a draft')).toBeVisible()
    await expect(page.getByTestId('trash-page')).toBeVisible()
    expect(new URL(page.url()).searchParams.get('q')).toBe(tag)
    await expect.poll(() => versions(api, post)).toEqual({ pub: false, draft: true })

    // Publish it (without the reference to the deleted category) and delete it again, then Restore: published again.
    const publish = await act(api, [
      { actionType: 'sanity.action.document.edit', publishedId: post, patch: { set: { categories: [ref(kept, 'k1')] } } },
      { actionType: 'sanity.action.document.publish', publishedId: post },
    ])
    expect(publish.ok(), await publish.text()).toBe(true)
    expect((await del(api, post)).ok()).toBe(true)
    await page.goto(studio(`/trash/${post}`))
    await detail.getByTestId('trash-restore').click()
    await expect(toast(page, 'Restored and published')).toBeVisible()
    await expect.poll(() => versions(api, post)).toEqual({ pub: true, draft: false })
  } finally {
    for (const id of [post, kept, author]) await del(api, id)
  }
})

test('TES-620: Restore as draft of a document with both versions says the published version stays in History', async ({ page, api }) => {
  const name = `Trash both ${uid()}`
  const id = await createDoc(api, 'author', { name }, { publish: true })
  try {
    const edit = await act(api, [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { name: `${name} (draft)` } } }])
    expect(edit.ok(), await edit.text()).toBe(true)
    await expect.poll(() => versions(api, id)).toEqual({ pub: true, draft: true })
    expect((await del(api, id)).ok()).toBe(true)
    await page.goto(studio(`/trash/${id}`))
    const detail = page.locator('[data-testid=trash-detail][data-state=ready]')
    await expect(detail).toContainText('Restore as draft brings back the draft only')
    await press(page, 'trash-restore-draft')
    await expect(toast(page, 'Restored as a draft')).toContainText('The published version was not restored')
    await expect.poll(() => versions(api, id)).toEqual({ pub: false, draft: true })
  } finally {
    await del(api, id)
  }
})

test('Delete permanently asks first (the Studio dialog) and leaves for the list; an unknown id is not found', async ({ page, api }) => {
  const name = `Trash purge ${uid()}`
  const id = await createDoc(api, 'author', { name }, { publish: true })
  expect((await del(api, id)).ok()).toBe(true)
  await page.goto(studio(`/trash/${id}`))
  const detail = page.locator('[data-testid=trash-detail][data-state=ready]')
  await expect(detail.getByRole('heading', { level: 1, name })).toBeVisible()
  await press(page, 'trash-purge')
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('cannot be undone')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(detail).toBeVisible()
  await press(page, 'trash-purge')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete permanently' }).click()
  await expect(toast(page, 'Deleted permanently')).toBeVisible()
  await expect(page.getByTestId('trash-page')).toBeVisible()
  expect((await api.get(`/p/${PID}/v1/trash/production/${id}`)).status()).toBe(404)

  await page.goto(studio(`/trash/${id}`))
  const missing = page.locator('[data-testid=trash-detail][data-state=not-found]')
  await expect(missing).toContainText('Not in the Trash')
  await missing.getByRole('link', { name: 'Back to the Trash' }).click()
  await expect(page.getByTestId('trash-page')).toBeVisible()
})

test('a deleted image gets the same page with a preview and the file facts', async ({ page, api }) => {
  const name = `${uid('trash-img-')}.png`
  const up = await api.post(`/p/${PID}/v1/assets/images/production?filename=${name}`, { data: png(48, 32), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  const asset = (await up.json()).document as { _id: string }
  expect((await api.delete(`/p/${PID}/v1/assets/production/${asset._id}`)).ok()).toBe(true)
  try {
    await page.goto(studio(`/trash/${asset._id}`))
    const detail = page.locator('[data-testid=trash-detail][data-state=ready]')
    await expect(detail.getByTestId('trash-was')).toContainText('Media file')
    const img = detail.getByTestId('trash-asset-preview')
    await expect(img).toBeVisible()
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
    await expect(detail.getByTestId('trash-asset')).toContainText(name)
    await expect(detail.getByTestId('trash-asset')).toContainText('48 × 32 px')
    await expect(detail.getByTestId('trash-restore-draft')).toHaveCount(0)
    await noOverflow(page)
  } finally {
    await api.post(`/p/${PID}/v1/trash/production/purge`, { data: { id: asset._id } })
  }
})
