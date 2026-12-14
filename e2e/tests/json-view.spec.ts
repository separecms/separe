// 0.44 (TES-420): the JSON view of every document. TES-517: it is Inspect in the document menu (not a tab of the
// editor's tab strip), next to How to get. The document as the API returns it, for the draft and the published
// version; the tree (search, select a node, copy its path, keyboard), the raw text, the API URL and the link to the
// query playground; Ctrl/⌘+Alt+I opens and closes it. Desktop and 375 px.
import { test, expect, uid, createDoc, openDoc, openInspect, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

test('JSON tab: the draft and the published version as the API returns them, tree and raw, search, path, API URL', async ({ page, api }) => {
  const title = uid('Json ')
  const id = await createDoc(api, 'page', { title: { en: title }, slug: { current: title.toLowerCase().replace(/\s+/g, '-') }, _sites: ['main'], seo: { metaTitle: { en: 'A meta title in English' } } }, { publish: true })
  // A draft on top of the published version.
  const edit = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', draftId: `drafts.${id}`, publishedId: id, patch: { set: { 'title.en': `${title} draft` } } }] } })
  expect(edit.ok(), await edit.text()).toBe(true)
  await openDoc(page, 'page', id)

  // The shortcut opens it; it starts with the version the form shows (the draft).
  await page.keyboard.press('ControlOrMeta+Alt+KeyI')
  const view = page.getByTestId('json-view')
  await expect(view).toBeVisible()
  await expect(page.locator('[data-editor-form] form')).toHaveCount(0)
  await expect(page.getByTestId('view-tab-json')).toHaveAttribute('data-state', 'active')
  const tree = view.getByTestId('json-tree')
  await expect(tree).toContainText(`"_id": "drafts.${id}"`)
  await expect(tree).toContainText(`${title} draft`)
  await expect(view.getByTestId('json-api-url')).toContainText(`/data/doc/production/drafts.${id}`)
  await noOverflow(page)

  // Search opens and marks the matches; selecting a node shows its path in GROQ form.
  await view.getByTestId('json-search').fill('meta title in')
  await expect(view.getByTestId('json-matches')).toHaveText('1 match')
  await tree.locator('[data-json-path="seo.metaTitle.en"]').click()
  await expect(view.getByTestId('json-selection')).toContainText('seo.metaTitle.en')
  // Keyboard: ← goes to the parent, ↑ to the node above.
  await page.keyboard.press('ArrowLeft')
  await expect(view.getByTestId('json-selection')).toContainText('seo.metaTitle')
  await expect(tree.locator('[data-json-path="seo.metaTitle"]')).toBeFocused()

  // Raw text marks the matching lines.
  await view.getByTestId('json-mode-raw').click()
  await expect(view.getByTestId('json-raw')).toContainText('"metaTitle": {')
  await expect(view.getByTestId('json-matches')).toHaveText('1 matching line')
  await view.getByRole('button', { name: 'Clear the search' }).click()

  // The published version, and the link to the query playground.
  await view.getByRole('combobox', { name: 'Version' }).click()
  await page.getByRole('option', { name: 'Published' }).click()
  await expect(view.getByTestId('json-raw')).toContainText(`"_id": "${id}"`)
  await expect(view.getByTestId('json-raw')).not.toContainText(`${title} draft`)
  await expect(view.getByTestId('json-api-url')).toContainText(`/data/doc/production/${id}`)
  const link = view.getByTestId('json-open-query')
  await expect(link).toHaveAttribute('href', /\/query\?query=/)
  await noOverflow(page)

  // The shortcut again brings the form back.
  await page.keyboard.press('ControlOrMeta+Alt+KeyI')
  await expect(view).toHaveCount(0)
  await expect(page.locator('[data-editor-form] form')).toHaveCount(1)
})

test('Inspect: the document menu opens JSON and How to get; the tab strip holds no developer tabs', async ({ page }) => {
  await openDoc(page, 'author', 'ada-lovelace')
  await expect(page.getByRole('tab', { name: 'Editor' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'JSON' })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'How to get' })).toHaveCount(0)
  await openInspect(page)
  await expect(page.getByTestId('view-tab-json')).toHaveAttribute('data-state', 'active')
  // How to get is the other Inspect view; Close brings the form back.
  await page.getByTestId('view-tab-access').click()
  await expect(page.getByTestId('access-view')).toBeVisible()
  await page.getByTestId('inspect-close').click()
  await expect(page.getByTestId('inspect-bar')).toHaveCount(0)
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Ada Lovelace')
  await openInspect(page)
  await expect(page.getByTestId('json-tree')).toContainText('"name": "Ada Lovelace"')
  await page.getByRole('tab', { name: 'Editor' }).click()
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Ada Lovelace')
  await noOverflow(page)
})

// 2026-12-01: a Radix menu keeps its content (and its outside-press listener) while it plays its exit animation, and
// returns focus to its button only when that ends. A click on the button in that time opened the menu and closed it at
// once (most likely how the spec above failed once in a full run on a busy machine, where the exit takes longer), and
// focus moved elsewhere in that time went back to the button. Animations run at a tenth of their speed here, so the 100 ms exit takes a second.
test('the document menu opens again while it fades out, and keeps the focus where the person put it', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page)
  await openDoc(page, 'author', 'ada-lovelace')
  await cdp.send('Animation.enable')
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 })
  const trigger = page.getByTestId('editor-panels-menu') // TES-792: Inspect is in the Document panels menu
  const box = (await trigger.boundingBox())!
  const closing = page.locator('[role=menu][data-state=closed]')

  // Inspect, then a click on the menu button while the menu still fades out: the menu opens and stays open.
  await trigger.click()
  await page.getByTestId('inspect-item').click()
  await expect(closing).toHaveCount(1)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByTestId('inspect-item')).toBeVisible()
  await expect(closing).toHaveCount(0)
  await page.waitForTimeout(1500)
  await expect(page.getByTestId('inspect-item')).toBeVisible()
  // Escape closes it and puts the focus on its button, so the keyboard can open it again at once.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('inspect-item')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)

  // Inspect, then a click into the JSON search while the menu fades out: the search keeps the focus.
  await page.getByTestId('inspect-close').click()
  await trigger.click()
  await page.getByTestId('inspect-item').click()
  await expect(closing).toHaveCount(1)
  await page.getByTestId('json-search').click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.waitForTimeout(300)
  await expect(page.getByTestId('json-search')).toBeFocused()
  await page.keyboard.type('Ada')
  await expect(page.getByTestId('json-search')).toHaveValue('Ada')
})
