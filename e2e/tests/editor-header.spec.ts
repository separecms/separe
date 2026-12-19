// TES-335: the editor header after the 0.20 screenshot pass. Plugin panels are grouped by kind (one SEO menu when
// several plugins add SEO panels, and the AI panels inside the AI assist menu), so the toolbar stays on one line at 1280 and 1440 px and stays usable at
// 375 px. Date-time fields show one locale-aware format, with UTC only in a tooltip. TES-350: the title's room.
// TES-792, TES-822: the other panels (History, Referenced by, the plugin panels such as SEO insights) are items of the
// header's Document panels menu.
import { test, expect, studio, createDoc, uid, editorControl, allFields } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const DOC = '/content/collections/post/hello-world'

/** The vertical spread of the visible items of the toolbar and of the header around it (0 when they share one line). */
async function spread(page: Page) {
  return page.getByTestId('editor-toolbar').evaluate((el) => {
    const mid = (els: Element[]) => {
      const ys = els.map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => r.top + r.height / 2)
      return Math.max(...ys) - Math.min(...ys)
    }
    return { toolbar: mid([...el.children]), header: mid([...el.parentElement!.children]) }
  })
}

for (const width of [1280, 1440]) {
  test(`editor header: the toolbar stays on one line at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(studio(DOC))
    const bar = page.getByTestId('editor-toolbar')
    await expect(bar.getByTestId('editor-panels-menu')).toBeVisible()
    await expect(bar.getByRole('button', { name: 'History' })).toHaveCount(0)
    await expect(bar.getByRole('button', { name: 'SEO insights', exact: true })).toHaveCount(0)
    // Badges and fonts settle after the first paint: measure once the layout is stable.
    await expect.poll(async () => (await spread(page)).toolbar).toBeLessThanOrEqual(4)
    await expect.poll(async () => (await spread(page)).header).toBeLessThanOrEqual(4) // the breadcrumb shares the line
    await expect(page.locator('header').filter({ has: bar }).getByText('Hello world')).toBeVisible() // the title is not squeezed out
    // TES-517: the SEO plugin has no header button (its analysis is the SEO analysis tab); the AI panels stay inside
    // the AI menu.
    await expect(bar.getByRole('button', { name: 'SEO', exact: true })).toHaveCount(0)
    await expect(bar.getByRole('button', { name: 'AI readiness' })).toHaveCount(0)
  })
}

// TES-350: in the default desk (Content collapsed, Content collections, Blog posts, editor) the title used to get about
// nine characters next to the trail. It now has a line of its own under the trail and at least 10rem.
for (const width of [1280, 1440]) {
  test(`editor header: the title has room in the default desk at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(studio('/content/post/type-for-long-articles'))
    const block = page.getByTestId('editor-title-block')
    const title = block.getByTestId('editor-title')
    await expect(title).toHaveText('Readable type for long articles')
    // The block keeps 10rem and the title gets all of it. The SEO score is in the SEO analysis tab (0.43), so the
    // demo's header has no plugin badges at all.
    expect((await block.boundingBox())!.width).toBeGreaterThanOrEqual(160)
    expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(160)
    await expect(block.getByTestId('document-badge')).toHaveCount(0)
    await expect(page.getByTestId('view-tab-seo.seo').getByTestId('view-tab-badge')).toBeVisible()
    await expect(block.getByRole('link', { name: 'Blog posts' })).toBeVisible() // the trail keeps the list
    await expect.poll(async () => (await spread(page)).header).toBeLessThanOrEqual(4) // still one row with the toolbar
  })
}

test('editor header: a wide trail shows every crumb, and Back goes one level above the list beside the document', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(studio('/content/post/type-for-long-articles'))
  const block = page.getByTestId('editor-title-block')
  await expect(block.getByTestId('structure-crumb').filter({ hasText: 'Content collections' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Show \d+ more levels?$/ })).toBeHidden()
  const back = page.getByTestId('editor-back')
  await expect(back).toHaveAccessibleName('Back to Content collections')
  await back.click()
  await expect(page).toHaveURL(/\/content\/collections$/)
  await expect(page.getByRole('navigation', { name: 'Content collections' })).toBeVisible()
})

test('desk: narrowing the documents list keeps the folded structure folded; the search box keeps its room (TES-350)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(studio('/content/post/type-for-long-articles'))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  // TES-793: the structure left of the list is folded into the breadcrumb (no pane, no strip).
  const folded = page.locator('[data-desk-pane][data-folded]')
  await expect(folded).toHaveCount(2)
  const handle = page.getByRole('separator', { name: 'Resize Blog posts' })
  await handle.focus()
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft') // 340 → 260 px, the minimum
  await expect(handle).toHaveAttribute('aria-valuenow', '260')
  await expect(folded).toHaveCount(2)
  // At 260 px Filter and Display show as icons, so the search box keeps its room (TES-517: one row).
  const toolbar = page.getByTestId('desk-list').getByTestId('content-list-toolbar')
  const search = toolbar.getByRole('textbox', { name: 'Search documents' })
  expect((await search.boundingBox())!.width).toBeGreaterThanOrEqual(120)
  await expect(toolbar.getByTestId('add-filter')).toBeVisible()
  expect((await toolbar.getByTestId('add-filter').boundingBox())!.width).toBeLessThanOrEqual(34)
  // A crumb still shows a folded pane by hand (a narrow breadcrumb keeps the middle ones in "Show N more levels").
  const crumb = page.getByTestId('structure-crumb').filter({ hasText: 'Content collections' })
  if (await crumb.isVisible()) {
    await crumb.click()
    await expect(crumb).toHaveAttribute('aria-expanded', 'true')
  } else {
    await page.getByRole('button', { name: /^Show \d+ more levels?$/ }).click()
    await page.getByRole('menuitem', { name: 'Content collections' }).click()
  }
  await expect(page.getByRole('navigation', { name: 'Content collections' })).toBeVisible()
})

test('editor header: plugin panels open from the Document panels menu and the AI menu; one row at 375 px', async ({ page }) => {
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 812 })
    await page.goto(studio(DOC))
    const bar = page.getByTestId('editor-toolbar')
    if (width === 375) {
      // TES-517: one header row on a phone.
      expect((await spread(page)).header).toBeLessThanOrEqual(4)
    }
    // History and links are items of the Document panels menu; release and validation too, unless the document is in a
    // release or has issues (other specs can put it in one), when they are header buttons (TES-792).
    for (const id of ['open-history', 'referenced-by']) await expect(bar.getByTestId(id)).not.toBeVisible()
    {
      await editorControl(page, 'links')
      await expect(page.getByTestId('referenced-by-popover')).toBeVisible()
      await page.keyboard.press('Escape')
      await editorControl(page, 'validation')
      await expect(page.getByRole('dialog').filter({ hasText: /No issues|Click an issue/ })).toBeVisible()
      await page.keyboard.press('Escape')
      await editorControl(page, 'release')
      await expect(page.getByRole('menuitemradio', { name: 'Published' })).toBeVisible() // TES-820: a published document's main version
      await page.keyboard.press('Escape')
    }
    await page.getByTestId('editor-panels-menu').click()
    await page.getByRole('menuitemcheckbox', { name: /^SEO insights/ }).click()
    await expect(page.getByRole('complementary', { name: 'SEO insights' })).toBeVisible()
    await page.getByRole('button', { name: 'Close panel' }).click()

    await bar.getByRole('button', { name: 'AI assist', exact: true }).click()
    const ai = page.getByRole('menuitemcheckbox', { name: 'AI readiness' })
    await expect(ai).toBeVisible()
    await ai.click()
    await expect(page.getByRole('complementary', { name: 'AI readiness' })).toBeVisible()
    // The open panel is checked in its menu; choosing it again closes the panel.
    await bar.getByRole('button', { name: 'AI assist', exact: true }).click()
    await expect(page.getByRole('menuitemcheckbox', { name: 'AI readiness' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('menuitemcheckbox', { name: 'AI readiness' }).click()
    await expect(page.getByRole('complementary', { name: 'AI readiness' })).toHaveCount(0)
    const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
    expect(noScroll).toBe(true)
  }
})

test.describe('date-time fields', () => {
  test.use({ locale: 'en-GB', timezoneId: 'Europe/Bratislava' })

  test('show one locale-aware format; UTC only in the tooltip', async ({ page, api }) => {
    // TES-826: the publish date lives in the footer, so the form's own date-time field is updatedAt.
    const title = uid('Dates ')
    const id = await createDoc(api, 'post', { title, author: 'ada-lovelace', _lang: 'en', updatedAt: '2026-11-01T09:00:00Z' })
    await page.goto(studio(`/content/collections/post/${id}`))
    await allFields(page) // the plain form (the post is an article)
    const field = page.locator('[data-path="updatedAt"]')
    // TES-821: the Studio's date and time inputs, in the browser's format (en-GB: day first, 24-hour clock).
    await expect(field.locator('input').first()).toHaveValue('1 Nov 2026')
    await expect(field.getByLabel('Time', { exact: true })).toHaveValue('10:00') // 09:00 UTC is 10:00 CET
    await expect(field).not.toContainText(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/) // no ISO string next to the input
    const zone = field.getByTestId('date-zone')
    await expect(zone).toHaveText(/^(CET|GMT\+1)$/)
    await zone.focus()
    const tip = page.getByTestId('date-zone-tooltip')
    await expect(tip).toContainText('Europe/Bratislava')
    await expect(tip).toContainText('1 Nov 2026, 09:00 UTC')
  })
})
