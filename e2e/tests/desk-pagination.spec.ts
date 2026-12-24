// TES-199: desk lists load pages of 50 from the server (count, search, order, load more, infinite scroll).
// TES-017: duplicating a document gives the copy a unique slug. Runs in the desktop and the 375 px mobile project.
import { test, expect, uid, openDoc, createDoc, groq } from '../support/fixtures.ts'

test('desk list: pages of 50, load more, infinite scroll, server search, sort and selection', async ({ page, api }) => {
  const tag = uid('pg')
  // A project of its own with one plain type and 120 documents, so other specs' documents never change the counts.
  const created = await api.post('/v1/projects', { data: { name: uid('Pagination ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  const schema = { types: [{ name: 'item', type: 'document', title: 'Item', fields: [{ name: 'title', type: 'string' }] }] }
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const actions = Array.from({ length: 120 }, (_, i) => ({ actionType: 'sanity.action.document.create', publishedId: `${tag}-${i}`, attributes: { _type: 'item', title: `${tag} item ${String(i).padStart(3, '0')}` } }))
  const res = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions } })
  expect(res.ok(), await res.text()).toBeTruthy()

  // TES-822: on desktop a type's list alone opens wide; beside an open document it is the pane.
  const phone = (page.viewportSize()?.width ?? 0) < 1024
  await page.goto(`/admin/p/${pid}/production/content/item${phone ? '' : `/${tag}-119`}`)
  const desk = page.getByTestId('desk-list')
  const list = desk.getByTestId('doc-list')
  const rows = list.locator('[data-desk-item]')
  await expect(rows).toHaveCount(50)
  const count = desk.getByTestId('list-count')
  await expect(count).toHaveAttribute('title', '120 documents')
  await expect(list.getByText('Showing 50 of 120')).toBeVisible()

  // Server search: the tag matches all 120.
  const search = desk.getByRole('textbox', { name: 'Search documents' })
  await search.fill(tag)
  await expect(count).toHaveAttribute('title', '120 documents')
  await expect(rows).toHaveCount(50)
  await expect(list.getByText('Showing 50 of 120')).toBeVisible()
  // "Load more" by its own click (keyboard users), then by scrolling it into view (infinite scroll). click() would scroll
  // to it first, and the infinite scroll could load every page and take the button away before the click lands.
  await list.getByTestId('load-more').dispatchEvent('click')
  await expect(rows).toHaveCount(100)
  // The observer may have loaded the last page already (the button is then gone); the count below checks it either way.
  await list.getByTestId('load-more').scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {})
  await expect(rows).toHaveCount(120)
  await expect(list.getByTestId('list-end')).toHaveText('All 120 shown')
  await expect(list.getByTestId('load-more')).toHaveCount(0)

  // Sort by title runs on the server too: the first row is item 000, the last loaded page ends at item 049.
  // TES-822: the sort is in the list's Display.
  await desk.getByTestId('list-display').click()
  await page.getByTestId('content-list-sort').click()
  await page.getByRole('option', { name: 'Title', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('list-display-panel')).toHaveCount(0)
  await expect(rows.first()).toContainText(`${tag} item 000`)
  await expect(rows).toHaveCount(50)
  await expect(rows.nth(49)).toContainText(`${tag} item 049`)

  // A narrower search keeps working with the sort; no matches shows the empty state.
  await search.fill(`${tag} 007`)
  await expect(rows).toHaveCount(1)
  await search.fill(`${tag}zzz`)
  await expect(page.getByTestId('no-matches')).toBeVisible()

  // Selection: opening a row marks it as current (desktop keeps the list visible next to the editor).
  await search.fill(tag)
  await expect(rows).toHaveCount(50)
  await rows.nth(3).click()
  await expect(page).toHaveURL(new RegExp(`/${tag}-3(\\?|$)`)) // the list's search and sort stay in the URL
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(`${tag} item 003`)
  if ((page.viewportSize()?.width ?? 0) >= 1024) await expect(list.locator('[aria-current="page"]')).toContainText(`${tag} item 003`)

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
})

test('duplicate: the copy is a new draft with a unique slug', async ({ page, api }) => {
  const slug = uid('dup-')
  const id = await createDoc(api, 'post', { title: `Duplicate me ${slug}`, slug: { _type: 'slug', current: slug } })
  await openDoc(page, 'post', id)
  await page.getByRole('button', { name: 'Document actions and panels' }).click()
  await page.getByRole('menuitem', { name: 'Duplicate' }).click()
  await expect(page.getByText('Duplicated as a new draft')).toBeVisible()
  await expect(page).not.toHaveURL(new RegExp(`/${id}$`))
  const copyId = decodeURIComponent(page.url().split('/').pop()!)
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(`Duplicate me ${slug}`)
  const copy = await groq(api, '*[_id == $id][0]{"slug": slug.current}', 'raw', { id: `drafts.${copyId}` })
  expect(copy.slug).toBe(`${slug}-copy`)
})
