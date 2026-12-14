// TES-484: "How to get this content". The editor's "How to get" tab (next to JSON) on a public post (published and
// draft: no token, then a read token; the website address; Open in Query), on a Notion-style handbook page and on the
// private post (both need a token granted the private type), and the "How to get" sheet of a document list, a database
// view and a taxonomy. Desktop and 375 px (no sideways scroll).
import { test, expect, uid, createDoc, openDoc, openInspect, studio, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const openTab = async (page: Page) => {
  await openInspect(page, 'access') // TES-517: Inspect in the document menu
  await expect(page.getByTestId('access-view')).toBeVisible()
  return page.getByTestId('content-access')
}

test('a public post: published needs no token, the draft needs a read token; URL, snippets, MCP and Open in Query', async ({ page, api }) => {
  const title = uid('Access ')
  const slug = title.toLowerCase().replace(/\s+/g, '-')
  const id = await createDoc(api, 'post', { title, slug: { current: slug }, publishedAt: '2026-11-02T09:00:00Z', author: { _type: 'reference', _ref: 'ada-lovelace' }, _lang: 'en', _sites: ['main'] }, { publish: true })
  const edit = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', draftId: `drafts.${id}`, publishedId: id, patch: { set: { title: `${title} draft` } } }] } })
  expect(edit.ok(), await edit.text()).toBe(true)
  await openDoc(page, 'post', id)

  const panel = await openTab(page)
  await expect(page.getByTestId('view-tab-access')).toHaveAttribute('data-state', 'active')
  await expect(page.locator('[data-editor-form] form')).toHaveCount(0)
  await expect(panel).toHaveAttribute('data-access', 'public')
  await expect(panel.getByTestId('access-summary')).toContainText('Your website asks Separe for this blog post with the query below, without a token.')
  await expect(panel.getByTestId('access-who')).toContainText('Public: no token needed')
  await expect(panel.getByTestId('access-query-detail')).toContainText('*[_type == "post" && _id == $id][0]')
  await expect(panel.getByTestId('access-query-detail')).toContainText(`$id = "${id}"`)
  await expect(panel.getByTestId('access-query-list')).toContainText('*[_type == "post"')
  // The website address of the published post.
  await expect(panel.getByTestId('access-urls')).toContainText(slug)
  // Next.js by default; resolveRoute because the post has a URL.
  await expect(panel.getByTestId('access-snippet-next-fetch')).toContainText('separeFetch')
  await expect(panel.getByTestId('access-snippet-next-route')).toContainText('resolveRoute')
  await panel.getByTestId('access-tab-http').click()
  await expect(panel.getByTestId('access-snippet-http-curl')).not.toContainText('Authorization')
  await panel.getByTestId('access-tab-mcp').click()
  await expect(panel.getByTestId('access-snippet-mcp-get-document')).toContainText('"get_document"')
  await expect(panel.getByTestId('access-snippet-mcp-query')).toContainText('"perspective": "published"')
  await noOverflow(page)

  // The draft: drafts are never public.
  await panel.getByRole('combobox', { name: 'Version' }).click()
  await page.getByRole('option', { name: 'Draft' }).click()
  await expect(panel).toHaveAttribute('data-access', 'token')
  await expect(panel).toHaveAttribute('data-perspective', 'drafts')
  await expect(panel.getByTestId('access-who')).toContainText('Drafts are never public.')
  await panel.getByTestId('access-tab-http').click()
  await expect(panel.getByTestId('access-snippet-http-curl')).toContainText('Authorization: Bearer $SEPARE_READ_TOKEN')
  await expect(panel.getByTestId('access-snippet-http-curl')).toContainText('perspective=drafts')

  // Open in Query runs the same query in the playground, drafts perspective.
  await panel.getByTestId('access-open-query-detail').click()
  await expect(page).toHaveURL(/\/query\?query=.*perspective=drafts/)
  await expect(page.getByText(`${title} draft`).first()).toBeVisible()
})

test('a Notion-style handbook page and the private post: a token granted the private type', async ({ page }) => {
  await openDoc(page, 'handbook', 'handbook-start-here')
  let panel = await openTab(page)
  await expect(panel).toHaveAttribute('data-access', 'grant')
  await expect(panel.getByTestId('access-who')).toContainText('Private: needs a token granted this type')
  await expect(panel.getByTestId('access-grant')).toHaveText('types: { read: ["*", "handbook"] }')
  await expect(panel.getByTestId('access-urls')).toHaveCount(0)
  await panel.getByTestId('access-tab-mcp').click()
  await expect(panel.getByTestId('access-snippet-mcp-page-text')).toContainText('"format": "text"')
  await expect(panel.getByTestId('access-snippet-mcp-page-text')).toContainText('"handbook-start-here"')
  await noOverflow(page)

  await openDoc(page, 'post', 'internal-roadmap')
  panel = await openTab(page)
  await expect(panel).toHaveAttribute('data-access', 'grant')
  await expect(panel.getByTestId('access-who')).toContainText('This document is private.')
  await expect(panel.getByTestId('access-grant')).toHaveText('types: { read: ["*", "post"] }')
  await expect(panel.getByTestId('access-notes')).toContainText('Private documents have no URL')
  await expect(panel.getByTestId('access-urls')).toHaveCount(0)
  await noOverflow(page)
})

test('lists: a document list, a database view and a taxonomy open "How to get" in a sheet', async ({ page }) => {
  await page.goto(studio('/content/post/plain-words-for-experts')) // the list in its pane beside a document
  await page.getByTestId('desk-list').getByTestId('list-menu').click()
  await page.getByTestId('doc-list-access').click()
  let sheet = page.getByTestId('access-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('heading', { name: 'How to get this list' })).toBeVisible()
  await expect(sheet.getByTestId('access-query-list')).toContainText('*[_type == "post"')
  await expect(sheet.getByTestId('content-access')).toHaveAttribute('data-access', 'public')
  await expect(sheet.getByTestId('access-notes')).toContainText('Private documents of this type are left out')
  await noOverflow(page)
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  // The handbook's database: the view's own GROQ and query_view.
  await page.goto(studio('/content/handbook'))
  await expect(page.getByTestId('pages-database')).toBeVisible()
  await expect(page.getByTestId('pages-database').getByTestId('list-count')).toContainText('page')
  await page.getByTestId('pages-database').getByTestId('list-menu').click() // the list's ⋯
  await page.getByTestId('view-access').click()
  sheet = page.getByTestId('access-sheet')
  await expect(sheet.getByTestId('access-query-view')).toContainText('*[_type == $type')
  await expect(sheet.getByTestId('content-access')).toHaveAttribute('data-access', 'grant')
  await sheet.getByTestId('access-tab-mcp').click()
  await expect(sheet.getByTestId('access-snippet-mcp-query-view')).toContainText('"query_view"')
  await sheet.getByTestId('access-tab-http').click()
  await expect(sheet.getByTestId('access-snippet-http-view')).toContainText('/views/')
  await noOverflow(page)
  await page.keyboard.press('Escape')

  // A taxonomy: its terms in order, list_terms for agents.
  await page.goto(studio('/content/collections/topic'))
  await page.getByRole('button', { name: 'More taxonomy actions' }).click()
  await page.getByTestId('taxonomy-access').click()
  sheet = page.getByTestId('access-sheet')
  await expect(sheet.getByTestId('access-query-terms')).toContainText('order(order asc)')
  await sheet.getByTestId('access-tab-mcp').click()
  await expect(sheet.getByTestId('access-snippet-mcp-list-terms')).toContainText('"list_terms"')
  await noOverflow(page)
})
