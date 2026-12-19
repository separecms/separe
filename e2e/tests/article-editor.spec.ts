// The article layout (`editor.mode: "article"`, src/editor/layout.ts) on the demo's blog posts, and the type builder's
// Editor layout section. Desktop only.
//  - a post opens on its writing canvas (the title as a heading, the excerpt as the lead, the text); the sidebar has the
//    summary and the sidebar panels; the panels below the article fold; a field edited in the sidebar saves;
//  - next to the list (1440 px) the sidebar waits as a rail and the desk keeps its panes; Show makes the room;
//  - the sidebar's collapse button (aria-expanded), the rail that opens it again, remembered across a reload;
//  - the SEO tab is a form, All fields the plain form with every field;
//  - the builder writes the layout an agent would send: mode Article, a panel below the article.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid, groq, createDoc, openDoc } from '../support/fixtures.ts'

const para = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const newPost = (api: APIRequestContext) => createDoc(api, 'post', {
  title: uid('Article '), excerpt: 'A short lead for the article.', slug: { current: uid('article-') }, _lang: 'en',
  body: [{ ...para('h', 'A heading'), style: 'h2' }, para('p1', 'The first paragraph of the article has eight words.')],
})
const sidebar = (page: Page) => page.getByTestId('editor-sidebar')
const toggle = (page: Page) => page.getByTestId('editor-sidebar-toggle')

test('a blog post opens on its writing canvas, with the summary and panels in the sidebar and below', async ({ page, api }) => {
  const id = await newPost(api)
  await openDoc(page, 'post', id)
  const canvas = page.getByTestId('article-canvas')
  await expect(canvas).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Content', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(canvas.getByTestId('page-title')).toHaveValue(/^Article /)
  await expect(canvas.getByTestId('article-lead')).toHaveValue('A short lead for the article.')
  await expect(canvas.locator('[data-testid=pt-page-editor] [contenteditable=true]')).toContainText('The first paragraph')
  await expect(canvas.getByTestId('page-words')).toHaveText(/\d+ words/)

  // Next to the list there is no room for the text and the sidebar: it waits as the rail, and the list stays.
  await expect(page.getByTestId('editor-sidebar-rail')).toBeVisible()
  await expect(page.getByTestId('desk-list')).toBeVisible()
  await toggle(page).click() // Show: the desk folds the list for it
  // The sidebar: the summary, then the panels; none of their fields is repeated in the canvas.
  await expect(sidebar(page)).toHaveAttribute('data-mode', 'docked')
  await expect(sidebar(page).getByTestId('summary-status')).toContainText('Draft')
  await expect(sidebar(page).getByTestId('summary-words')).toContainText('words')
  for (const name of ['post', 'byline', 'organize']) await expect(sidebar(page).locator(`[data-panel="${name}"]`)).toBeVisible()
  await expect(canvas.locator('[data-path="slug"]')).toHaveCount(0)

  // Below the article: folded panels that open with their button.
  const seo = page.getByTestId('article-below').locator('[data-panel="seo"]')
  const seoToggle = seo.getByTestId('editor-panel-toggle')
  await expect(seoToggle).toHaveAttribute('aria-expanded', 'false')
  await seoToggle.click()
  await expect(seoToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(seo.locator('[data-path="seo"]')).toBeVisible()

  // A field in the sidebar saves like any other.
  const planned = sidebar(page).locator('[data-panel="post"] [data-path="plannedFor"] input').first()
  await planned.fill('2027-03-04')
  await planned.press('Tab')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].plannedFor`, 'raw')).toBe('2027-03-04')

  // The lead and the title are inputs of their own: typing saves them.
  await canvas.getByTestId('article-lead').fill('A new lead.')
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].excerpt`, 'raw'), { timeout: 15_000 }).toBe('A new lead.')

  // The SEO tab is a form with its fields; All fields is the plain form (no canvas, no panels).
  await page.getByRole('tab', { name: 'SEO', exact: true }).first().click()
  await expect(page.getByTestId('article-canvas')).toHaveCount(0)
  await expect(page.locator('form [data-path="seo"]')).toBeVisible()
  await page.getByRole('tab', { name: 'All fields', exact: true }).click()
  await expect(page.locator('form [data-path="slug"]')).toBeVisible()
  await expect(page.locator('form [data-path="body"]')).toBeVisible()
  await expect(sidebar(page).locator('[data-panel]')).toHaveCount(0)
})

test('the sidebar collapses to a rail with its button, opens again and is remembered', async ({ page, api }) => {
  await page.setViewportSize({ width: 1920, height: 1000 }) // room for the list, the text and the sidebar
  const id = await newPost(api)
  await openDoc(page, 'post', id)
  await expect(sidebar(page)).toHaveAttribute('data-mode', 'docked')
  await expect(page.getByTestId('desk-list')).toBeVisible()
  const canvasWidth = async () => (await page.getByTestId('article-canvas').boundingBox())!.width
  const before = await canvasWidth()

  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle(page)).toHaveAccessibleName('Hide sidebar')
  await toggle(page).click()
  await expect(sidebar(page)).toHaveCount(0)
  await expect(page.getByTestId('editor-sidebar-rail')).toBeVisible()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  expect(await canvasWidth()).toBeGreaterThan(before) // the text gets the room

  await page.reload()
  await expect(page.getByTestId('editor-sidebar-rail')).toBeVisible()
  // From the keyboard: the rail's button opens it again.
  await toggle(page).focus()
  await page.keyboard.press('Enter')
  await expect(sidebar(page)).toHaveAttribute('data-mode', 'docked')
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await page.reload()
  await expect(sidebar(page)).toHaveAttribute('data-mode', 'docked')
})

test('the type builder\'s Editor layout writes the article mode and a panel below the article', async ({ page, api }) => {
  const types = [{ name: 'story', type: 'document', title: 'Story', fields: [
    { name: 'title', type: 'string', title: 'Title' }, { name: 'summary', type: 'text', title: 'Summary' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] }, { name: 'notes', type: 'text', title: 'Notes' },
  ] }]
  const created = await api.post('/v1/projects', { data: { name: uid('Layout ') } })
  expect(created.status()).toBe(201)
  const pid = (await created.json()).project.id as string
  try {
    expect((await api.put(`/v1/projects/${pid}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
    expect((await api.put(`/v1/projects/${pid}/schema`, { data: { schema: { types } } })).status()).toBe(200)
    await page.goto(`/admin/p/${pid}/production/schema/story`)
    await page.getByTestId('edit-fields').click()
    const b = page.getByTestId('type-builder')
    await expect(b).toBeVisible()
    await b.getByRole('tab', { name: 'Settings' }).click()
    const section = page.getByTestId('type-option-pages')
    await section.scrollIntoViewIfNeeded()
    await expect(section).toContainText('Editor layout')
    await section.getByTestId('editor-mode').getByRole('radio', { name: /^Article/ }).click()
    await expect(page.getByTestId('type-option-pages-state')).toHaveText('Article')
    await section.getByRole('combobox', { name: 'Lead', exact: true }).click()
    await page.getByRole('option', { name: 'Summary', exact: true }).click()
    await section.getByTestId('add-panel').click()
    const row = section.getByTestId('editor-panel-row').first()
    await row.getByRole('textbox', { name: 'Panel 1: title' }).fill('Notes for editors')
    await row.getByRole('radio', { name: 'Below the article' }).click()
    await expect(row.getByRole('list', { name: /Fields of/ })).toContainText('Notes')
    await expect(page.getByTestId('type-option-pages-state')).toHaveText('Article · 1 panel')
    await page.getByTestId('builder-save').click()
    const review = page.getByRole('dialog', { name: 'Review schema changes' })
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect.poll(async () => {
      const t = ((await (await api.get(`/v1/projects/${pid}/schema`)).json()).schema.types as any[]).find((x) => x.name === 'story')
      return t?.editor
    }, { timeout: 15_000 }).toMatchObject({ mode: 'article', lead: 'summary', panels: [{ title: 'Notes for editors', position: 'below', fields: ['notes'] }] })
  } finally { await api.delete(`/v1/projects/${pid}?confirm=${pid}`) }
})
