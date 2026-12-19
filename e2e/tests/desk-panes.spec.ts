// TES-415: desk panes give the editor room. Older panes collapse to strips so the editor keeps its target width (the
// form's 768 px plus a scrollbar); the list next to the editor stays while the editor keeps 600 px; every pane has a
// collapse button, a strip expands on click or Enter, the editor header shows the collapsed list again, and the desk
// never scrolls sideways (the owner's 1140 px screenshot pushed the editor off screen). Phone width: one pane at a time.
// TES-793, TES-822: the structure panes left of a list fold into the breadcrumb (no pane, no strip); a crumb shows one.
import { test, expect, studio } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const DOC = '/content/collections/post/hello-world'
const EDITOR_TARGET = 784
const EDITOR_MIN = 480
const isMobile = () => test.info().project.name === 'mobile'

/** The desk's layout: no sideways scroll, the editor inside the window, its width. */
async function desk(page: Page) {
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  // The width transition (200 ms) has ended: no running transition in the desk, and the editor's width holds over two
  // frames (a transition that has not started yet would change it).
  await expect.poll(() => page.getByTestId('desk').evaluate(async (el) => {
    const width = () => el.querySelector('[data-desk-pane="flex"]')!.getBoundingClientRect().width
    const a = width()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return a === width() && !el.getAnimations({ subtree: true }).some((x) => x.playState === 'running')
  })).toBe(true)
  return page.getByTestId('desk').evaluate((el) => {
    const editor = el.querySelector('[data-desk-pane="flex"]')!.getBoundingClientRect()
    return {
      scrolls: el.scrollWidth > el.clientWidth || document.documentElement.scrollWidth > document.documentElement.clientWidth,
      editorWidth: Math.round(editor.width),
      editorRight: Math.round(editor.right),
      windowWidth: window.innerWidth,
    }
  })
}
const strip = (page: Page, title: string) => page.getByRole('button', { name: `Expand ${title}`, exact: true })
const collapseButton = (page: Page, title: string) => page.getByRole('button', { name: `Collapse ${title}`, exact: true })
const folded = (page: Page) => page.locator('[data-desk-pane][data-folded]')
const crumb = (page: Page, title: string) => page.getByTestId('structure-crumb').filter({ hasText: title })
/** Shows or hides a folded pane from its crumb; a narrow breadcrumb keeps the middle crumbs in "Show N more levels". */
async function toggleCrumb(page: Page, title: string) {
  const c = crumb(page, title)
  if (await c.isVisible()) return c.click()
  await page.getByRole('button', { name: /^Show \d+ more levels?$/ }).click()
  await page.getByRole('menuitem', { name: new RegExp(`^(Hide )?${title}$`) }).click()
}

test.describe('desktop', () => {
  test.skip(() => isMobile(), 'desktop layout')

  test('1140 px: the panes collapse and the editor stays fully visible at its target width (owner screenshot)', async ({ page }) => {
    await page.setViewportSize({ width: 1140, height: 900 })
    await page.goto(studio(DOC))
    const d = await desk(page)
    expect(d.scrolls).toBe(false)
    expect(d.editorRight).toBeLessThanOrEqual(d.windowWidth)
    expect(d.editorWidth).toBeGreaterThanOrEqual(EDITOR_TARGET)
    await expect(folded(page)).toHaveCount(2) // Content and Content collections, in the breadcrumb
    await expect(strip(page, 'Blog posts')).toBeVisible()
    // The editor header shows the collapsed list again; the editor keeps at least its minimum and nothing scrolls.
    await page.getByRole('button', { name: 'Show Blog posts' }).click()
    await expect(page.getByTestId('desk-list').getByRole('textbox', { name: 'Search documents' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Show Blog posts' })).toHaveCount(0)
    await expect(collapseButton(page, 'Blog posts')).toBeFocused()
    const shown = await desk(page)
    expect(shown.scrolls).toBe(false)
    expect(shown.editorWidth).toBeGreaterThanOrEqual(EDITOR_MIN)
    // Opening another document in the same list keeps the list open.
    await page.getByRole('link', { name: /Readable type for long articles/ }).first().click()
    await expect(page.getByTestId('editor-title')).toHaveText('Readable type for long articles')
    await expect(page.getByTestId('desk-list').getByRole('textbox', { name: 'Search documents' })).toBeVisible()
  })

  test('1714 px: the structure is folded into one strip, the list next to the editor stays', async ({ page }) => {
    await page.setViewportSize({ width: 1714, height: 1000 })
    await page.goto(studio(DOC))
    const d = await desk(page)
    expect(d.scrolls).toBe(false)
    expect(d.editorWidth).toBeGreaterThanOrEqual(EDITOR_TARGET)
    await expect(folded(page)).toHaveCount(2)
    await expect(page.getByRole('button', { name: /^Expand / })).toHaveCount(1) // the folded structure's one strip
    // The strip opens the nearest folded pane and goes away; the pane's Collapse folds it back and the strip returns.
    await page.getByTestId('desk-fold-strip').getByRole('button', { name: 'Expand Content collections' }).click()
    await expect(page.getByRole('navigation', { name: 'Content collections' })).toBeVisible()
    await expect(page.getByTestId('desk-fold-strip')).toHaveCount(0)
    await collapseButton(page, 'Content collections').click()
    await expect(page.getByTestId('desk-fold-strip')).toBeVisible()
    await expect(collapseButton(page, 'Blog posts')).toBeVisible()
  })

  test('1280 px: the list stays while the editor keeps 600 px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(studio(DOC))
    const d = await desk(page)
    expect(d.scrolls).toBe(false)
    expect(d.editorWidth).toBeGreaterThanOrEqual(600)
    await expect(collapseButton(page, 'Blog posts')).toBeVisible()
  })

  test('a crumb shows a folded pane: the editor keeps its minimum and nothing scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 1140, height: 900 })
    await page.goto(studio(DOC))
    await desk(page)
    await toggleCrumb(page, 'Content collections')
    await expect(page.getByRole('navigation', { name: 'Content collections' })).toBeVisible()
    const d = await desk(page)
    expect(d.scrolls).toBe(false)
    expect(d.editorWidth).toBeGreaterThanOrEqual(EDITOR_MIN)
    await expect(folded(page)).toHaveCount(1) // Content stays in the breadcrumb
    await toggleCrumb(page, 'Content collections')
    await expect(page.getByRole('navigation', { name: 'Content collections' })).toHaveCount(0)
  })

  test('a plugin panel docked next to the form takes its room from the panes, and gives it back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(studio(DOC))
    await desk(page)
    await expect(collapseButton(page, 'Blog posts')).toBeVisible()
    await page.getByTestId('editor-panels-menu').click() // TES-792: plugin panels are items of the Document panels menu
    await page.getByRole('menuitemcheckbox', { name: /^SEO insights/ }).click()
    await expect(page.getByRole('complementary', { name: 'SEO insights' })).toBeVisible()
    await expect(strip(page, 'Blog posts')).toBeVisible()
    const d = await desk(page)
    expect(d.scrolls).toBe(false)
    expect(d.editorWidth).toBeGreaterThanOrEqual(600 + 320) // the form keeps at least 600 px next to the panel
    await page.getByRole('button', { name: 'Close panel' }).click()
    await expect(collapseButton(page, 'Blog posts')).toBeVisible()
  })

  test('collapse by hand: stays collapsed when there is room, survives a reload, Enter expands it', async ({ page }) => {
    await page.setViewportSize({ width: 2560, height: 1000 })
    await page.goto(studio(DOC))
    await desk(page)
    await expect(collapseButton(page, 'Blog posts')).toBeVisible() // everything fits at 2560 px
    await collapseButton(page, 'Blog posts').click()
    await expect(strip(page, 'Blog posts')).toBeFocused()
    await page.reload()
    await desk(page)
    await expect(strip(page, 'Blog posts')).toBeVisible()
    await strip(page, 'Blog posts').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('desk-list')).toBeVisible()
    await expect(collapseButton(page, 'Blog posts')).toBeFocused()
  })
})

test('375 px: one pane at a time with back links, no collapse buttons', async ({ page }) => {
  test.skip(!isMobile(), 'phone layout')
  await page.goto(studio(DOC))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await expect(page.locator('[data-pane-collapse]')).toHaveCount(0)
  await expect(page.getByTestId('desk-show-previous')).toHaveCount(0)
  await page.getByRole('link', { name: 'Back to list' }).click()
  await expect(page.getByRole('textbox', { name: 'Search documents' })).toBeVisible()
  await expect(page.getByTestId('editor-footer')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
})
