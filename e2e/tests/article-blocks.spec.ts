// TES-351 (0.30): the article blocks in the Portable Text editor. In writing mode the slash menu lists the field's
// blocks under headings and inserts a gallery, code and a table, each opening its own editor in the side panel; the
// text preview renders them. Images dropped on the editor become a gallery (and more dropped on it are added), and a
// link pasted on an empty line becomes an embed that one undo turns back into the link. TES-391 (0.41): a video block
// from the slash menu (a link entered in its panel), and code blocks highlighted in the editor and the preview. Each
// test uses its own project. Desktop and 375 px.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

const SCHEMA = { types: [{ name: 'article', type: 'document', fields: [
  { name: 'title', type: 'string' },
  { name: 'body', type: 'array', of: [
    { type: 'block' },
    { type: 'image', name: 'figure', fields: [{ name: 'alt', type: 'string' }] },
    { type: 'gallery' }, { type: 'code' }, { type: 'table' }, { type: 'embed' }, { type: 'video', options: { external: true } },
    { type: 'object', name: 'callout', fields: [{ name: 'tone', type: 'string', options: { list: ['info', 'warning'] } }, { name: 'text', type: 'text' }] },
  ] },
] }] }

const para = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

async function setup(api: APIRequestContext, body: unknown[]) {
  const res = await api.post('/v1/projects', { data: { name: uid('Article blocks ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const id = uid('article-')
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'article', title: 'Blocks', body } }] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  const blocks = async () => {
    const qs = new URLSearchParams({ query: `coalesce(*[_id == "drafts.${id}"][0], *[_id == "${id}"][0]).body`, perspective: 'raw' })
    return ((await (await api.get(`/p/${pid}/v1/data/query/production?${qs}`)).json()).result ?? []) as Record<string, any>[]
  }
  return { pid, id, blocks }
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
/** Image files as a DataTransfer in the page (drops and pastes). */
const imageTransfer = (page: Page, count: number) => page.evaluateHandle(async (images) => {
  const dt = new DataTransfer()
  images.forEach((b64, i) => dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], `photo-${i}.png`, { type: 'image/png' })))
  return dt
}, Array.from({ length: count }, () => png(40, 30).toString('base64')))

test('writing mode: the slash menu inserts a gallery, code and a table; the text preview renders them', async ({ page, api }) => {
  const { pid, id, blocks } = await setup(api, [para('p1', 'Intro paragraph.')])
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  await page.locator('[data-path="body"]').getByTestId('pt-expand').click()
  const layer = page.getByTestId('writing-mode')
  const editor = layer.locator('[data-testid=pt-writing-editor] [contenteditable=true]')
  await expect(editor).toBeFocused()
  const sheet = page.getByTestId('pt-block-sheet')
  const menu = page.getByTestId('pt-slash-menu')
  /** Put the caret on an empty line at the end (the editor keeps one after a block). */
  const newLine = async () => {
    const last = editor.locator('[data-slot="pt-block"]').last()
    await last.click()
    await page.keyboard.press('End')
    if ((await last.innerText()).replace(/[\s\u200b\ufeff]/g, '')) await page.keyboard.press('Enter')
    await expect(editor).toBeFocused()
    await page.waitForTimeout(250) // the editor takes the new caret from the browser's selectionchange; typing at once can beat it
  }
  /** Open the slash menu on the current line and pick a block by typing its name. */
  const slash = async (word: string) => {
    // On a loaded machine the "/" can land before the editor has the caret; take it back and type it again. Only take
    // back a "/" that is on the line: a Backspace on the empty line after a block deletes that block.
    const lastLine = async () => (await editor.locator('[data-slot="pt-block"]').last().innerText()).replace(/[\s​﻿]/g, '')
    await expect(async () => {
      if (await menu.isVisible()) return
      await page.keyboard.type('/')
      try { await expect(menu).toBeVisible({ timeout: 1500 }) } catch (e) {
        if ((await lastLine()) === '/') await page.keyboard.press('Backspace')
        else if (!(await menu.isVisible())) await newLine()
        throw e
      }
    }).toPass({ timeout: 10_000 })
    await page.keyboard.type(word)
    await expect(menu.getByRole('option').first()).toContainText(new RegExp(word, 'i'))
    await page.keyboard.press('Enter')
  }

  // The slash menu groups blocks under headings, with descriptions; "photos" finds the gallery.
  await editor.locator('[data-block-key="p1"]').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  await expect(menu.getByRole('group', { name: 'Media' })).toContainText('Gallery')
  await expect(menu.getByRole('group', { name: 'Basic blocks' })).toContainText('Table') // TES-722: Notion's order
  await page.keyboard.type('photos')
  await expect(menu.getByRole('option')).toHaveCount(1)
  await expect(menu.getByRole('option')).toContainText('Several images as a grid or a carousel')
  await page.keyboard.press('Enter')

  // TES-722: the gallery comes through the chooser: two images uploaded in one step; then its editor shows them as a carousel.
  const chooser = page.getByTestId('pt-media-chooser')
  await expect(chooser).toHaveAttribute('data-kind', 'gallery')
  await chooser.getByTestId('pt-media-file-input').setInputFiles([1, 2].map((n) => ({ name: `p${n}.png`, mimeType: 'image/png', buffer: png(40, 30) })))
  await expect(chooser).toBeHidden({ timeout: 15_000 })
  await expect(editor.getByTestId('pt-gallery-preview')).toHaveAttribute('data-count', '2')
  await editor.getByTestId('pt-block').filter({ has: page.getByTestId('pt-gallery-preview') }).getByRole('button', { name: /^Edit/ }).click()
  await expect(sheet.getByTestId('gallery-count')).toHaveText('2 images')
  await sheet.getByRole('radio', { name: 'Show as a carousel' }).click()
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(sheet).toBeHidden()
  const gallery = editor.getByTestId('pt-gallery-preview')
  await expect(gallery).toHaveAttribute('data-count', '2')
  await expect(gallery).toHaveAttribute('data-display', 'carousel')
  await expect(gallery.locator('img')).toHaveCount(2)

  // Code: a monospace editor; Tab indents.
  await newLine()
  await slash('code')
  const code = sheet.getByTestId('code-editor')
  await expect(code).toBeVisible()
  // On a loaded machine the sheet can still be settling when typing starts and keys get lost: type again until it holds.
  await expect(async () => {
    await code.fill('')
    await code.click()
    await expect(code).toBeFocused()
    await page.keyboard.type('if (a) {')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('go()')
    await expect(code).toHaveValue('if (a) {\n  go()', { timeout: 1500 })
  }).toPass({ timeout: 15_000 })
  await sheet.getByRole('combobox', { name: 'Language' }).click()
  await page.getByRole('option', { name: 'TypeScript', exact: true }).click()
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(sheet).toBeHidden()
  await expect(editor.getByTestId('pt-code-preview')).toContainText('go()')
  await expect(editor.getByTestId('pt-code-preview')).toContainText('typescript')

  // Table: create, type, paste cells from a spreadsheet (the table grows), header row.
  await newLine()
  await slash('table')
  await sheet.getByRole('button', { name: 'Create table' }).click()
  const cell = (r: number, c: number) => sheet.locator(`[data-cell="${r}:${c}"]`)
  await expect(cell(0, 0)).toBeFocused()
  await page.keyboard.type('Plan')
  await page.keyboard.press('ArrowRight')
  await expect(cell(0, 1)).toBeFocused()
  await page.keyboard.type('Price')
  await cell(1, 0).focus()
  await cell(1, 0).evaluate((el) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', 'Basic\t9 €\nPro\t19 €\nTeam\t49 €\n')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect(sheet.getByTestId('table-size')).toHaveText('4 × 3')
  await expect(cell(3, 1)).toHaveValue('49 €')
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(sheet).toBeHidden()
  const table = editor.getByTestId('pt-table-preview')
  await expect(table.locator('th').first()).toHaveText('Plan')
  await expect(table).toContainText('19 €')

  await expect.poll(async () => (await blocks()).filter((b) => b._type !== 'block').map((b) => b._type), { timeout: 15_000 }).toEqual(['gallery', 'code', 'table'])
  // Autosave may still be on its way: wait for the last edits to be stored.
  const savedTable = async () => (await blocks()).find((b) => b._type === 'table')
  await expect.poll(async () => (await savedTable())?.rows?.map((r: any) => r.cells), { timeout: 15_000 })
    .toEqual([['Plan', 'Price', ''], ['Basic', '9 €', ''], ['Pro', '19 €', ''], ['Team', '49 €', '']])
  expect((await savedTable())!.headerRow).toBe(true)
  expect((await blocks()).find((b) => b._type === 'code')).toMatchObject({ code: 'if (a) {\n  go()', language: 'typescript' })

  // The text preview renders the blocks.
  await layer.getByRole('button', { name: 'Preview' }).click()
  const preview = layer.getByTestId('writing-preview')
  await expect(preview.locator('[data-pt-block="gallery"] img')).toHaveCount(2)
  await expect(preview.locator('[data-pt-block="code"]')).toContainText('go()')
  await expect(preview.locator('[data-pt-block="table"] thead th')).toHaveText(['Plan', 'Price', ''])
  expect(await noHorizontalScroll(page)).toBe(true)
})

test('TES-391: code blocks are highlighted; the slash menu inserts a video block from a link; the preview plays it', async ({ page, api }) => {
  const code = { _type: 'code', _key: 'c1', language: 'typescript', highlightedLines: [2], code: 'const a = 1\nconst b = "two"' }
  const { pid, id, blocks } = await setup(api, [para('p1', 'Intro paragraph.'), code])
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  await page.locator('[data-path="body"]').getByTestId('pt-expand').click()
  const layer = page.getByTestId('writing-mode')
  const editor = layer.locator('[data-testid=pt-writing-editor] [contenteditable=true]')
  await expect(editor).toBeFocused()
  const sheet = page.getByTestId('pt-block-sheet')
  const menu = page.getByTestId('pt-slash-menu')

  // The code preview loads the highlighter for its language and tints the highlighted line.
  const snippet = editor.getByTestId('pt-code-preview').locator('code')
  await expect(snippet).toHaveAttribute('data-highlight', 'ready')
  await expect(snippet.locator('.hljs-keyword').first()).toHaveText('const')
  await expect(snippet.locator('[data-highlighted]')).toHaveText('const b = "two"')

  // A new line after the paragraph, then /video: the chooser takes a link; the block's panel then takes its alt text.
  await editor.locator('[data-block-key="p1"]').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250) // the editor takes the new caret from the browser's selectionchange
  await page.keyboard.type('/')
  await expect(menu.getByRole('group', { name: 'Media' })).toContainText('Video')
  await page.keyboard.type('video')
  await expect(menu.getByRole('option').first()).toContainText('Upload, choose from the library or paste a link')
  await page.keyboard.press('Enter')
  const chooser = page.getByTestId('pt-media-chooser')
  await chooser.getByTestId('pt-media-link').click()
  await chooser.getByRole('textbox', { name: 'Video link' }).fill('https://cdn.example.com/clip.mp4')
  await chooser.getByRole('textbox', { name: 'Video link' }).press('Enter')
  await expect(chooser).toBeHidden()
  await editor.getByTestId('pt-block').filter({ has: page.getByTestId('pt-video-preview') }).getByRole('button', { name: /^Edit/ }).click()
  await sheet.getByRole('textbox', { name: 'Alternative text' }).fill('A short clip')
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(sheet).toBeHidden()
  const video = editor.getByTestId('pt-video-preview')
  await expect(video).toHaveAttribute('data-source', 'url')
  await expect(video).toContainText('A short clip')
  await expect.poll(async () => (await blocks()).filter((b) => b._type === 'video').map((b) => [b.url, b.provider, b.alt]), { timeout: 15_000 })
    .toEqual([['https://cdn.example.com/clip.mp4', 'url', 'A short clip']])

  // The text preview: the player and the highlighted code.
  await layer.getByRole('button', { name: 'Preview' }).click()
  const preview = layer.getByTestId('writing-preview')
  await expect(preview.locator('[data-pt-block="video"] video')).toHaveAttribute('src', 'https://cdn.example.com/clip.mp4')
  await expect(preview.locator('[data-pt-block="code"] code')).toHaveAttribute('data-highlight', 'ready')
  await expect(preview.locator('[data-pt-block="code"] [data-highlighted]')).toHaveText('const b = "two"')
  expect(await noHorizontalScroll(page)).toBe(true)
})

test('dropping images makes a gallery (and adds to it); a pasted link becomes an embed that undo turns back', async ({ page, api }) => {
  const { pid, id, blocks } = await setup(api, [para('p1', 'First paragraph.'), para('p2', '')])
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  const field = page.locator('[data-path="body"]')
  const editor = field.locator('[contenteditable=true]')
  await expect(editor).toBeVisible()

  // Two images dropped on a paragraph: one gallery block after it.
  const two = await imageTransfer(page, 2)
  // Below the middle of the paragraph: the gallery goes after it.
  const box = (await editor.locator('[data-block-key="p1"]').boundingBox())!
  const at = { clientX: box.x + 20, clientY: box.y + box.height - 2 }
  await editor.locator('[data-block-key="p1"]').dispatchEvent('dragover', { dataTransfer: two, ...at })
  await editor.locator('[data-block-key="p1"]').dispatchEvent('drop', { dataTransfer: two, ...at })
  const gallery = editor.getByTestId('pt-gallery-preview')
  await expect(gallery).toHaveAttribute('data-count', '2', { timeout: 15_000 })
  await expect.poll(async () => (await blocks()).map((b) => b._type), { timeout: 15_000 }).toEqual(['block', 'gallery', 'block'])

  // One more dropped on the gallery block is added to it.
  const one = await imageTransfer(page, 1)
  await gallery.dispatchEvent('dragover', { dataTransfer: one })
  await gallery.dispatchEvent('drop', { dataTransfer: one })
  await expect(gallery).toHaveAttribute('data-count', '3', { timeout: 15_000 })
  await expect.poll(async () => (await blocks()).find((b) => b._type === 'gallery')?.images?.length, { timeout: 15_000 }).toBe(3)

  // A lone link pasted on the empty last line becomes an embed block; undo brings the link text back.
  const url = 'https://media.example.invalid/talk'
  await editor.locator('[data-block-key="p2"]').click()
  await page.keyboard.press('End') // the editor has taken the caret (a synthetic paste right after a click can beat it)
  await page.waitForTimeout(300)
  await editor.locator('[data-block-key="p2"]').evaluate((el, u) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', u)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, url)
  const embed = editor.getByTestId('pt-embed-preview')
  await expect(embed).toContainText(url, { timeout: 15_000 })
  await expect.poll(async () => (await blocks()).find((b) => b._type === 'embed')?.url, { timeout: 15_000 }).toBe(url)
  // Undo (what ⌘Z / Ctrl+Z sends; headless Chromium on macOS does not turn the shortcut into an edit command).
  await editor.evaluate((el) => el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true })))
  await expect(embed).toHaveCount(0)
  await expect(editor).toContainText(url)
  expect(await noHorizontalScroll(page)).toBe(true)
})

test('files pasted from the clipboard become blocks: an image below the line, a refusal for a file the field has no block for', async ({ page, api }) => {
  const { pid, id, blocks } = await setup(api, [para('p1', 'First paragraph.'), para('p2', '')])
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  const editor = page.locator('[data-path="body"] [contenteditable=true]')
  await expect(editor).toBeVisible()
  const paste = async (key: string, files: { name: string; type: string }[]) => {
    await editor.locator(`[data-block-key="${key}"]`).click()
    await page.keyboard.press('End')
    await page.waitForTimeout(300)
    await editor.locator(`[data-block-key="${key}"]`).evaluate((el, { list, b64 }) => {
      const dt = new DataTransfer()
      for (const f of list) dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, { list: files, b64: png(40, 30).toString('base64') })
  }

  // A screenshot pasted in a line with text: an image block with its asset, below that line (the sentence stays whole).
  await paste('p1', [{ name: 'screenshot.png', type: 'image/png' }])
  await expect.poll(async () => (await blocks()).map((b) => b._type), { timeout: 15_000 }).toEqual(['block', 'figure', 'block'])
  const figure = (await blocks())[1]
  expect(figure.asset?._ref).toMatch(/^image-/)
  expect((await blocks())[0].children[0].text).toBe('First paragraph.')

  // The field has no file block: a pasted PDF is refused with a message, and nothing is added.
  await paste('p2', [{ name: 'notes.pdf', type: 'application/pdf' }])
  await expect(page.getByText('1 file not added')).toBeVisible()
  expect((await blocks()).map((b) => b._type)).toEqual(['block', 'figure', 'block'])
  expect(await noHorizontalScroll(page)).toBe(true)
})
