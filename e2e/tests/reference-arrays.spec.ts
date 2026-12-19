// 0.44 (TES-423, TES-424): arrays of references and the primary item. A project of its own: a post's `categories` (an
// array of references to a plain `category` type, the shape of a Sanity schema) with options.primary; the demo's
// categories are a taxonomy, whose field is the term picker (taxonomy.spec.ts). "Add" opens the picker as a pending row
// (cancelling removes it, nothing is stored and nothing fails validation), documents already in the list are shown as
// added and cannot be picked twice, the star moves the primary category, and removing the primary row moves it to the
// first remaining one. Desktop and 375 px.
import { test, expect, uid } from '../support/fixtures.ts'
import type { APIRequestContext, Locator, Page } from '@playwright/test'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
const row = (field: Locator, i: number) => field.locator(`[data-path="categories[${i}]"]`)

const SCHEMA = { types: [
  { name: 'category', type: 'document', title: 'Category', fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
  { name: 'post', type: 'document', title: 'Post', fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }], validation: { max: 3 }, options: { primary: true } },
  ] },
] }

/** A project with the schema above, the published categories News and Guides, and a post in News; its id and a query helper. */
async function project(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Reference arrays ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const create = (id: string, attributes: Record<string, unknown>) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes })
  const actions = [create('news', { _type: 'category', title: 'News' }), create('guides', { _type: 'category', title: 'Guides' }),
    { actionType: 'sanity.action.document.publish', publishedId: 'news' }, { actionType: 'sanity.action.document.publish', publishedId: 'guides' },
    create('p1', { _type: 'post', title: uid('Categories '), categories: [{ _type: 'reference', _ref: 'news', _key: 'n1' }] })]
  const a = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions } })
  expect(a.ok(), await a.text()).toBeTruthy()
  const groq = async (query: string) => {
    const r = await api.get(`/p/${pid}/v1/data/query/production?${new URLSearchParams({ query, perspective: 'raw' })}`)
    expect(r.ok(), await r.text()).toBeTruthy()
    return (await r.json()).result
  }
  return { pid, groq }
}

test('reference arrays: pick, no duplicate offered, cancel the new row, mark primary, remove the primary', async ({ page, api }) => {
  const { pid, groq } = await project(api)
  const id = 'p1'
  await page.goto(`/admin/p/${pid}/production/content/post/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  const field = page.locator('[data-path="categories"]').first()
  await field.scrollIntoViewIfNeeded()
  await expect(row(field, 0)).toContainText('News')
  // The only category is the primary one (filled in on write).
  await expect(row(field, 0).getByRole('button', { name: 'Primary category' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => groq(`*[_id == "drafts.${id}"][0].primaryCategory._ref`)).toBe('news')

  // Add opens the picker at once; News is already in the list, so it is marked and cannot be picked.
  await field.getByRole('button', { name: /^Add / }).click()
  await expect(field.locator('[data-pending-row]')).toBeVisible()
  const news = page.getByRole('option', { name: /News/ })
  await expect(news).toContainText('Added')
  await expect(news).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByRole('option', { name: /Guides/ })).toBeVisible()
  await noOverflow(page)

  // Cancelling removes the pending row: nothing stored, no raw validation message, the counter is unchanged.
  await page.keyboard.press('Escape')
  await expect(field.locator('[data-pending-row]')).toHaveCount(0)
  await expect(field).toContainText('1 / 3')
  await expect(page.getByText('Expected {"_type":"reference"')).toHaveCount(0)
  expect(await groq(`count(*[_id == "drafts.${id}"][0].categories)`)).toBe(1)

  // Pick Guides: a second row; News stays primary.
  await field.getByRole('button', { name: /^Add / }).click()
  await page.getByRole('option', { name: /Guides/ }).click()
  await expect(row(field, 1)).toContainText('Guides')
  await expect(field).toContainText('2 / 3')
  await saved(page)
  await expect.poll(() => groq(`*[_id == "drafts.${id}"][0]{ "c": categories[]._ref, "p": primaryCategory._ref }`)).toEqual({ c: ['news', 'guides'], p: 'news' })

  // The star makes Guides the primary category.
  await row(field, 1).getByRole('button', { name: 'Make primary category' }).click()
  await expect(row(field, 1).getByRole('button', { name: 'Primary category' })).toHaveAttribute('aria-pressed', 'true')
  await expect(row(field, 0).getByRole('button', { name: 'Make primary category' })).toHaveAttribute('aria-pressed', 'false')
  await saved(page)
  await expect.poll(() => groq(`*[_id == "drafts.${id}"][0].primaryCategory._ref`)).toBe('guides')
  await noOverflow(page)

  // Removing the primary row moves the primary to the first remaining row.
  await row(field, 1).getByRole('button', { name: /^Actions for/ }).click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await expect(row(field, 1)).toHaveCount(0)
  await expect(row(field, 0).getByRole('button', { name: 'Primary category' })).toHaveAttribute('aria-pressed', 'true')
  await saved(page)
  await expect.poll(() => groq(`*[_id == "drafts.${id}"][0]{ "c": categories[]._ref, "p": primaryCategory._ref }`)).toEqual({ c: ['news'], p: 'news' })
  await expect(page.getByText('Pick a document or remove this row')).toHaveCount(0)
})
