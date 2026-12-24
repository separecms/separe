// Taxonomy: add a child term in the tree manager, then tag a post with it through the terms field; the demo's two-level
// categories with the primary star.
import { test, expect, uid, groq, createDoc, openDoc, studio, allFields } from '../support/fixtures.ts'

test('taxonomy: add a nested term in the tree, then pick it in a terms field', async ({ page, api }) => {
  const term = uid('Colour theory ')

  await page.goto(studio('/content/collections/topic'))
  const tree = page.getByRole('tree', { name: 'Topic terms' })
  await tree.getByRole('button', { name: 'Add a term inside Design', exact: true }).click()
  await page.getByRole('textbox', { name: 'New term title' }).fill(term)
  await page.keyboard.press('Enter')
  const item = tree.getByRole('treeitem', { name: new RegExp(term) })
  await expect(item).toBeVisible()
  await expect(item).toHaveAttribute('aria-level', '2')
  await page.keyboard.press('Escape')

  await expect.poll(() => groq(api, `*[_type == "topic" && title.en == $t][0]{ _id, "parent": parent->slug.current }`, 'published', { t: term }))
    .toMatchObject({ parent: 'design' })
  const termId: string = (await groq(api, `*[_type == "topic" && title.en == $t][0]._id`, 'published', { t: term }))

  // Terms field on a post: pick the new term; the chip shows its path.
  const postId = await createDoc(api, 'post', { title: uid('Tagged '), publishedAt: '2026-11-02T09:00:00Z', _lang: 'en' })
  await openDoc(page, 'post', postId)
  await allFields(page) // the plain form (the post is an article: its other fields are in a sidebar)
  await page.getByRole('combobox', { name: 'Topics', exact: true }).click()
  await page.getByPlaceholder(/Search or create/).fill(term)
  await page.getByRole('option', { name: new RegExp(term) }).first().click()
  await page.keyboard.press('Escape')
  const remove = page.getByRole('button', { name: `Remove ${term}` })
  await expect(remove).toBeVisible()
  await expect(remove.locator('..')).toContainText(new RegExp(`Design\\s*/\\s*${term}`))
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${postId}"][0].topics[]._ref`, 'raw')).toEqual([termId])
})

test('taxonomy: a large taxonomy loads one level at a time and filters on the server', async ({ page }) => {
  // Above 1000 terms the Studio asks for the roots only; make the seeded taxonomy count as large by lowering fullUpTo.
  const levels: string[] = []
  await page.route(/\/taxonomies\/production\/topic\?/, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.has('fullUpTo')) url.searchParams.set('fullUpTo', '1')
    levels.push(url.search)
    await route.continue({ url: url.toString() })
  })
  await page.goto(studio('/content/collections/topic'))
  const tree = page.getByRole('tree', { name: 'Topic terms' })
  await expect(tree.locator('[role="treeitem"][aria-level="1"]').first()).toBeVisible()
  await expect(tree.locator('[role="treeitem"][aria-level="2"]')).toHaveCount(0)
  expect(levels.some((q) => q.includes('fullUpTo=1'))).toBe(true)
  await expect(page.getByTestId('taxonomy-lazy-note')).toBeVisible()
  // Opening a term loads its children.
  await tree.getByRole('button', { name: 'Expand Design', exact: true }).click()
  await expect(tree.locator('[role="treeitem"][aria-level="2"]').first()).toBeVisible()
  expect(levels.some((q) => !!new URLSearchParams(q).get('parent'))).toBe(true)
  // The filter searches every term on the server and shows the matches with their parents.
  await page.getByRole('textbox', { name: 'Filter terms' }).fill('design')
  await expect.poll(() => levels.some((q) => q.includes('q=design'))).toBe(true)
  await expect(tree.locator('[role="treeitem"]').first()).toContainText(/Design/)
})

test('terms field: a failed load says so and offers no new term until the terms are there', async ({ page, api }) => {
  let fail = true
  const tree = /\/taxonomies\/production\/topic\?/
  await page.route(tree, (route) => (fail ? route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'The server could not read the terms', hint: 'Try again in a moment' } } }) : route.continue()))
  const postId = await createDoc(api, 'post', { title: uid('Offline '), publishedAt: '2026-11-02T09:00:00Z', _lang: 'en', topics: ['design'] })
  await openDoc(page, 'post', postId)
  await allFields(page)
  await page.getByRole('combobox', { name: 'Topics', exact: true }).click()
  await expect(page.getByText('Could not load the topics')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(/^Missing/)).toHaveCount(0) // the picked topic is not called missing
  const search = page.getByPlaceholder(/Search (topics|or create)/)
  await search.fill('Design')
  await expect(page.getByRole('option', { name: /^Create/ })).toHaveCount(0)
  await expect(page.getByText(/No topics yet/)).toHaveCount(0)
  // Retry: the terms are there, an existing name is found and only a new one can be created.
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('option', { name: /Design/ }).first()).toBeVisible()
  await expect(page.getByRole('option', { name: /^Create “Design”/ })).toHaveCount(0)
  await search.fill(uid('Brand new '))
  await expect(page.getByRole('option', { name: /^Create/ })).toBeVisible()
})

test('terms field: a large taxonomy offers a new term only after the server searched all of them', async ({ page, api }) => {
  let mode: 'hold' | 'fail' | 'ok' = 'ok'
  let release = () => {}
  await page.route(/\/taxonomies\/production\/topic\?/, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.has('fullUpTo')) url.searchParams.set('fullUpTo', '1')
    if (url.searchParams.has('q') && mode === 'fail') return route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'The search is down' } } })
    if (url.searchParams.has('q') && mode === 'hold') await new Promise<void>((r) => { release = r })
    await route.continue({ url: url.toString() })
  })
  const postId = await createDoc(api, 'post', { title: uid('Large '), publishedAt: '2026-11-02T09:00:00Z', _lang: 'en' })
  await openDoc(page, 'post', postId)
  await allFields(page)
  await page.getByRole('combobox', { name: 'Topics', exact: true }).click()
  const search = page.getByPlaceholder(/Search or create/)
  mode = 'hold'
  await search.fill(uid('Waiting '))
  await expect(page.getByText('Searching…')).toBeVisible()
  await expect(page.getByRole('option', { name: /^Create/ })).toHaveCount(0)
  mode = 'ok'
  release()
  await expect(page.getByRole('option', { name: /^Create/ })).toBeVisible()
  mode = 'fail'
  await search.fill(uid('Failing '))
  await expect(page.getByText('Could not load the topics')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('option', { name: /^Create/ })).toHaveCount(0)
})

test('categories: a two-level taxonomy; a post\'s categories show their path and the star picks the primary one', async ({ page, api }) => {
  // The tree manager shows the subcategories under their parents.
  await page.goto(studio('/content/collections/category'))
  const tree = page.getByRole('tree', { name: 'Category terms' })
  await expect(tree.getByRole('treeitem', { name: /^Writing/ })).toHaveAttribute('aria-level', '2')
  await expect(tree.getByRole('treeitem', { name: /^Guides/ })).toHaveAttribute('aria-level', '1')

  // Categories written by slug; the first is the primary one until the star picks another.
  const postId = await createDoc(api, 'post', { title: uid('Filed '), publishedAt: '2026-11-02T09:00:00Z', _lang: 'en', categories: ['news', 'writing'] })
  await openDoc(page, 'post', postId)
  await allFields(page)
  const writing = page.getByRole('button', { name: 'Remove Writing' })
  await expect(writing.locator('..')).toContainText(/Guides\s*\/\s*Writing/)
  await expect(page.getByRole('button', { name: 'Primary category: News' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Make Writing the primary category' }).click()
  await expect(page.getByRole('button', { name: 'Primary category: Writing' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${postId}"][0]{ "c": categories[]._ref, "p": primaryCategory._ref }`, 'raw')).toEqual({ c: ['news', 'writing'], p: 'writing' })
})
