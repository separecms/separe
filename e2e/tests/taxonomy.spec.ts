// Taxonomy: add a child term in the tree manager, then tag a post with it through the terms field.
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
