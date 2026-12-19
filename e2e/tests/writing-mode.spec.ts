// 0.28 W1: writing mode for Portable Text fields: open it from the toolbar or with ⌘↵ (Ctrl+Enter), write with Markdown
// shortcuts and the slash menu, format a selection, watch the counts, close it with Escape or Back, and the text is saved.
// Runs on desktop and at 375 px.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid, groq, createDoc, openDoc, studio } from '../support/fixtures.ts'

const para = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

async function newPost(api: APIRequestContext) {
  return createDoc(api, 'post', { title: uid('Writing '), publishedAt: '2026-11-02T09:00:00Z', _lang: 'en', body: [para('p1', 'Hello world from the first paragraph.')] })
}
const layer = (page: Page) => page.getByTestId('writing-mode')
const text = (page: Page) => layer(page).locator('[data-testid=pt-writing-editor] [contenteditable=true]')
const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

test('writing mode: shortcuts, slash menu, selection toolbar, counts, Escape, saved', async ({ page, api }) => {
  const id = await newPost(api)
  await openDoc(page, 'post', id)
  await page.getByTestId('page-writing-mode').click() // a post is an article: the bar above its text opens writing mode
  await expect(layer(page)).toBeVisible()
  await expect(page).toHaveURL(/[?&]write=body(&|$)/)
  await expect(text(page)).toBeFocused()
  await expect(layer(page).getByTestId('writing-title')).toHaveValue(/^Writing /)
  await expect(layer(page).getByTestId('writing-words')).toHaveText('6 words')
  expect(await noHorizontalScroll(page)).toBe(true)

  // "## " makes a heading.
  await text(page).locator('[data-block-key="p1"]').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('## Section one')
  await expect(text(page).locator('[data-style="h2"]')).toHaveText('Section one')

  // "/" opens the slash menu; Escape closes the menu, not writing mode.
  await page.keyboard.press('Enter')
  await page.keyboard.type('/zzz')
  const menu = page.getByTestId('pt-slash-menu')
  await expect(menu).toContainText('No matches')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(layer(page)).toBeVisible()
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')

  // The menu filters as you type and turns the line into a heading…
  await page.keyboard.type('/h3')
  await expect(menu.getByRole('option')).toHaveCount(1)
  await expect(menu.getByRole('option', { name: /Heading 3/ })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await page.keyboard.type('Sub')
  await expect(text(page).locator('[data-style="h3"]')).toHaveText('Sub')

  // …or inserts one of the field's block types.
  await page.keyboard.press('Enter')
  await page.keyboard.type('/call')
  await expect(menu.getByRole('option', { name: /Callout/ })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(text(page).locator('[data-pt-block="object"]')).toHaveCount(1)
  // 0.30 (TES-351): a block inserted from the slash menu opens its panel, like "+ Insert".
  await expect(page.getByTestId('pt-block-sheet')).toBeVisible()
  await page.getByTestId('pt-block-sheet').getByRole('button', { name: 'Done' }).click()
  await expect(page.getByTestId('pt-block-sheet')).toBeHidden()

  // The outline lists the headings (a panel on wide screens, a sheet on narrow ones).
  // (open by default from 1280 px; a sheet below).
  const outline = page.getByTestId('writing-outline')
  if (page.viewportSize()!.width < 1280) await layer(page).getByRole('button', { name: 'Outline' }).click()
  await expect(outline.getByRole('button')).toHaveText(['Section one', 'Sub'])
  await outline.getByRole('button', { name: 'Sub' }).click()
  await expect(page.getByRole('dialog', { name: 'Outline' })).toBeHidden()

  // A selection gets the floating toolbar.
  // (On phones the outline sheet hands focus back as it closes, which can clear a selection made during its exit animation.)
  const bar = page.getByTestId('pt-selection-toolbar')
  await expect(async () => {
    await text(page).locator('[data-block-key="p1"]').dblclick({ position: { x: 12, y: 12 } })
    await expect(bar).toBeVisible({ timeout: 1_500 })
  }).toPass({ timeout: 10_000 })
  await bar.getByRole('button', { name: /^Bold/ }).click()
  await expect(text(page).locator('[data-block-key="p1"] strong')).toHaveText('Hello')

  // Counts follow the text: 6 + 2 + 1 words.
  await expect(layer(page).getByTestId('writing-words')).toHaveText('9 words')
  await expect(layer(page).getByTestId('writing-stats')).toContainText('1 min read')

  // Escape closes writing mode (after the selection is gone) and returns to the form.
  await text(page).locator('[data-style="h3"]').click()
  await page.keyboard.press('Escape')
  await expect(layer(page)).toBeHidden()
  await expect(page).not.toHaveURL(/[?&]write=/)
  await expect(page.locator('[data-path="body"] [contenteditable=true]')).toContainText('Section one')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })

  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].body`, 'raw'), { timeout: 15_000 })
    .toEqual(expect.arrayContaining([expect.objectContaining({ style: 'h2' }), expect.objectContaining({ style: 'h3' }), expect.objectContaining({ _type: 'callout' })]))
  const saved = await groq(api, `*[_id == "drafts.${id}"][0].body`, 'raw') as any[]
  expect(saved[0].children.find((c: any) => c.text === 'Hello')?.marks).toEqual(['strong'])

  // Reload shows the saved text.
  await page.reload()
  await expect(page.locator('[data-path="body"] [contenteditable=true]')).toContainText('Sub')
})

test('writing mode: ⌘↵ opens it, reload keeps it, Back closes it; fields, preview and 375 px', async ({ page, api }) => {
  const id = await newPost(api)
  await openDoc(page, 'post', id)
  await page.locator('[data-path="body"] [contenteditable=true]').click()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(layer(page)).toBeVisible()
  await expect(page).toHaveURL(/[?&]write=body(&|$)/)

  // The URL keeps it open.
  await page.reload()
  await expect(layer(page)).toBeVisible()
  await expect(text(page)).toContainText('Hello world')

  // The title is the large H1 and edits the document's title.
  const title = layer(page).getByTestId('writing-title')
  await title.fill('A new headline')
  await expect(layer(page).locator('header')).toContainText('A new headline')

  // Fields: the document's other fields; Escape closes the sheet (narrow screens) before writing mode.
  await layer(page).getByRole('button', { name: 'Fields' }).click()
  const fields = page.locator('[data-writing-fields]')
  await expect(fields).toBeVisible()
  await expect(fields.getByText('Excerpt', { exact: true })).toBeVisible()
  const sheet = page.getByRole('dialog', { name: 'Fields' })
  if (await sheet.isVisible()) {
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(layer(page)).toBeVisible()
  }
  expect(await noHorizontalScroll(page)).toBe(true)

  // Preview: the website when it has the page, and the plain text render of the field.
  await layer(page).getByRole('button', { name: 'Preview' }).click()
  const preview = layer(page).getByTestId('writing-preview')
  await expect(preview).toBeVisible()
  const textTab = preview.getByRole('radio', { name: 'Text' })
  await expect(preview.locator('iframe[title="Website preview"]').or(preview.getByRole('article'))).toBeVisible()
  if (await textTab.isVisible()) await textTab.click()
  await expect(preview.getByRole('article')).toContainText('Hello world from the first paragraph.')
  await expect(preview.getByRole('heading', { level: 1 })).toHaveText('A new headline')
  expect(await noHorizontalScroll(page)).toBe(true)
  await layer(page).getByRole('button', { name: 'Preview' }).click()
  await expect(preview).toBeHidden()

  // Opened from a link (the reload): closing drops the parameter.
  await layer(page).getByTestId('writing-close').click()
  await expect(layer(page)).toBeHidden()
  await expect(page).not.toHaveURL(/[?&]write=/)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].title`, 'raw')).toBe('A new headline')

  // Opened from the form: browser Back closes it.
  await page.getByTestId('page-writing-mode').click() // a post is an article: the bar above its text opens writing mode
  await expect(layer(page)).toBeVisible()
  await page.goBack()
  await expect(layer(page)).toBeHidden()
  await expect(page.getByTestId('editor-footer')).toBeVisible()
})

test('writing mode: a legacy /content/<type>/<id>?write= link keeps the parameter through the redirect', async ({ page, api }) => {
  const id = await newPost(api)
  await page.goto(studio(`/content/post/${encodeURIComponent(id)}?write=body`))
  await expect(layer(page)).toBeVisible()
  await expect(page).toHaveURL(/[?&]write=body(&|$)/)
  await expect(text(page)).toContainText('Hello world')
})

test('writing mode: the outline highlights the first heading on open (TES-350)', async ({ page, api }) => {
  const head = (key: string, t: string) => ({ ...para(key, t), style: 'h2' })
  const id = await createDoc(api, 'post', { title: uid('Outline '), publishedAt: '2026-11-02T09:00:00Z', _lang: 'en',
    body: [para('p1', 'An introduction before the first heading.'), head('h1', 'First part'), para('p2', 'Text.'), head('h2', 'Second part')] })
  await page.goto(studio(`/content/post/${encodeURIComponent(id)}?write=body`))
  await expect(layer(page)).toBeVisible()
  if (page.viewportSize()!.width < 1280) await layer(page).getByRole('button', { name: 'Outline' }).click()
  const outline = page.getByTestId('writing-outline')
  await expect(outline.getByRole('button', { name: 'First part' })).toHaveAttribute('aria-current', 'location')
  await expect(outline.locator('[aria-current]')).toHaveCount(1)
})
