// 0.30 (TES-327): the Studio extension points for the media library and the editor, driven by the fixture plugin
// e2e/support/plugins/studio-points-example: a toolbar media action with a dialog (Dialog, DropdownMenu, Progress from
// @separecms/studio), a selection action that tags images through the asset API, an asset panel, an asset source in the
// image picker, document badges (one of them crashes and renders nothing) and a document view. The built-in SEO plugin
// adds its score badge and its SEO view. Each test runs in a project of its own. Desktop and 375 px.
import { test, expect, uid, type APIRequestContext, openInspect } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

// 0.54: articles have no URL here, so the schema turns SEO on (options.seo) for its view and score tab.
const SCHEMA = { types: [{ name: 'article', type: 'document', options: { seo: true }, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] }

async function setup(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Studio points ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const on = await api.patch(`/v1/projects/${pid}/plugins`, { data: { plugins: { 'studio-points-example': true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const name = `${uid('square-')}.png`
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=${name}`, { data: png(64, 48), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  const asset = (await up.json()).document as { _id: string }
  const id = uid('article-')
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'article', title: 'Hello plugin world' } }] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  return { pid, id, asset, name }
}

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

test('media: a toolbar action with a dialog, a selection action, and an asset panel', async ({ page, api }) => {
  const { pid, asset, name } = await setup(api)
  await page.goto(`/admin/p/${pid}/production/media`)
  await expect(page.getByTestId('media-page')).toBeVisible()

  // Toolbar: the action opens the plugin's dialog; the shared menu and progress bar work inside it.
  await page.getByTestId('media-action-studio-points-example.info').click()
  const dialog = page.getByRole('dialog', { name: 'Library info' })
  await expect(dialog).toContainText(`Project ${pid}, dataset production.`)
  await expect(dialog.getByRole('progressbar', { name: 'Example progress' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Pick one' }).click()
  await page.getByRole('menuitem', { name: 'Pears' }).click()
  await expect(dialog.getByTestId('picked')).toHaveText('Picked pears')
  await noOverflow(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // Selection: the action shows in the bar's ⋯ menu for images and runs against the asset API.
  await page.getByRole('checkbox', { name: `Select ${name}` }).click()
  const bar = page.getByTestId('bulk-bar')
  await bar.getByTestId('bulk-more').click()
  await page.getByRole('menuitem', { name: 'Tag as checked' }).click()
  await expect(page.getByText('Tagged 1 image')).toBeVisible()
  await expect.poll(async () => ((await (await api.get(`/p/${pid}/v1/assets/production/${asset._id}`)).json()).asset?.tags ?? [])).toContain('checked')
  await bar.getByRole('button', { name: 'Clear selection' }).click()

  // Asset panel: a section of the file's page (a tab by default), with the asset document and its kind.
  await page.getByRole('button', { name: new RegExp(`^${name}`) }).click()
  const details = page.getByTestId('asset-page')
  await details.getByTestId('asset-panel-tab-studio-points-example.facts').click()
  await expect(details.getByTestId('facts')).toContainText('Kind: image')
  await expect(details.getByTestId('facts')).toContainText('Type: image/png')
  await expect(details.getByTestId('facts')).toContainText('Mode: editable')
  // placement: 'side' puts a panel in the side column, ordered among the core sections (after Alt text).
  const side = details.getByTestId('asset-side')
  await expect(side.getByTestId('asset-panel-studio-points-example.review').getByTestId('review-note')).toHaveText('Checked by the example plugin (image).')
  const order = await side.locator('[data-testid^="asset-section-"], [data-testid^="asset-panel-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))
  expect(order[order.indexOf('asset-section-alt-text') + 1]).toBe('asset-panel-studio-points-example.review')
  await noOverflow(page)

  // TES-837: the side section's change joins the page's one Save (setPending): the bar is dirty, Reset drops it,
  // ⌘S / Ctrl+S saves it with the core details, and nothing is written before.
  const reviewed = side.getByTestId('review-done')
  const saveBar = details.getByTestId('asset-save-bar')
  const tags = async () => ((await (await api.get(`/p/${pid}/v1/assets/production/${asset._id}`)).json()).asset?.tags ?? []) as string[]
  await expect(saveBar).not.toHaveAttribute('data-dirty')
  await reviewed.click()
  await expect(saveBar).toHaveAttribute('data-dirty', 'true')
  await saveBar.getByRole('button', { name: 'Reset' }).click()
  await expect(reviewed).not.toBeChecked()
  await expect(saveBar).not.toHaveAttribute('data-dirty')
  await reviewed.click()
  // Folding the section hides it and keeps its pending change (it stays mounted).
  const fold = side.getByRole('button', { name: 'Review note' })
  await fold.click()
  await expect(reviewed).toBeHidden()
  await expect(saveBar).toHaveAttribute('data-dirty', 'true')
  await fold.click()
  await expect(reviewed).toBeChecked()
  await details.locator('#asset-title').fill('Reviewed square')
  expect(await tags()).not.toContain('reviewed')
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByText('File details saved')).toBeVisible()
  await expect(saveBar).not.toHaveAttribute('data-dirty')
  await expect.poll(tags).toEqual(expect.arrayContaining(['checked', 'reviewed']))
  expect((await (await api.get(`/p/${pid}/v1/assets/production/${asset._id}`)).json()).asset.title).toBe('Reviewed square')
  // The core Tags field follows the section's save (the form is clean); unticking and Save removes the tag again.
  await expect(side.getByTestId('asset-section-details')).toContainText('reviewed')
  await reviewed.click()
  await saveBar.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(tags).not.toContain('reviewed')
})

test('editor: an asset source in the image picker, badges after the title and a document view', async ({ page, api }) => {
  const { pid, id } = await setup(api)
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()

  // Badges sit after the title; the crashing one renders nothing. SEO's score is in its own tab (0.43), not the header.
  const badges = page.getByTestId('document-badges')
  await expect(badges.locator('[data-badge="studio-points-example.words"]')).toHaveText('3 words')
  await expect(badges.locator('[data-badge="studio-points-example.broken"]')).toHaveCount(0)
  await expect(badges.locator('[data-badge^="seo."]')).toHaveCount(0)
  const seoTabBadge = page.getByTestId('view-tab-seo.seo').getByTestId('view-tab-badge')
  await expect(seoTabBadge).toHaveText(/^(\d+|–)$/)
  const title = page.getByTestId('editor-title') // TES-350: the title has its own line under the trail
  await expect(title).toHaveText('Hello plugin world')
  expect((await title.boundingBox())!.width).toBeGreaterThan(60)
  await noOverflow(page)

  // Typing updates the badge (it sees unsaved edits).
  await page.getByLabel('Title', { exact: true }).fill('Hello')
  await expect(badges.locator('[data-badge="studio-points-example.words"]')).toHaveText('1 words')

  // Views: tabs next to the form; a view replaces the form, the Editor tab brings it back.
  await page.getByRole('tab', { name: 'Outline' }).click()
  await expect(page.getByTestId('outline-view')).toContainText('Hello')
  await expect(page.locator('[data-editor-form] form')).toHaveCount(0)
  // Inspect (the document menu) shows the saved document as the API returns it.
  await openInspect(page)
  await expect(page.getByTestId('json-view')).toContainText('"title": "Hello"')
  await page.getByRole('tab', { name: 'SEO' }).click()
  await expect(page.getByTestId('seo-view')).toBeVisible()
  // The tab badge and the view show the same score (both read the document with its unsaved edits).
  const ring = (await page.getByTestId('seo-view').getByRole('img', { name: /^SEO: / }).getAttribute('aria-label'))!
  await expect(seoTabBadge).toHaveText(ring.slice('SEO: '.length))
  await noOverflow(page)
  await page.getByRole('tab', { name: 'Editor' }).click()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Hello')

  // Asset source: the picker has a tab per source; the source uploads and hands the asset to the field.
  await page.getByRole('button', { name: 'Choose from library' }).click()
  const picker = page.getByRole('dialog', { name: 'Select an image' })
  await picker.getByRole('tab', { name: 'Swatch' }).click()
  await expect(picker.getByText('A blue swatch, saved to the media library.')).toBeVisible()
  await noOverflow(page)
  await picker.getByRole('button', { name: 'Create a swatch' }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByTestId('image-details')).toBeVisible()
  await expect.poll(async () => {
    const qs = new URLSearchParams({ query: `*[_id == "drafts.${id}"][0].cover.asset._ref`, perspective: 'raw' })
    return (await (await api.get(`/p/${pid}/v1/data/query/production?${qs}`)).json()).result ?? ''
  }).toMatch(/^image-/)
})

// TES-803, TES-822: a document panel's own count (useBadge) shows beside its item in the Document panels menu, as a
// quiet number like Validation's, in both looks. Desktop only.
test('editor: a plugin panel shows its own count in the Document panels menu', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop only')
  const { pid, id } = await setup(api)
  await page.addInitScript(() => { if (!sessionStorage.getItem('look-set')) { localStorage.setItem('separe.look', 'calm'); sessionStorage.setItem('look-set', '1') } })
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.getByTestId('editor-panels-menu').click()
  const item = page.getByTestId('panel-toggle-studio-points-example.words')
  await expect(item).toContainText('Title words')
  const count = item.getByTestId('panel-count')
  await expect(count).toHaveText('3') // "Hello plugin world"
  await expect(count).toHaveAttribute('title', 'Words in the title')
  // Quiet, like Validation's count: no border, no fill.
  expect(await count.evaluate((el) => [getComputedStyle(el).borderTopWidth, getComputedStyle(el).backgroundColor])).toEqual(['0px', 'rgba(0, 0, 0, 0)'])
  await item.click()
  await expect(page.getByTestId('words-panel')).toHaveText('3 words in the title.')
  // It follows unsaved edits.
  await page.getByLabel('Title', { exact: true }).fill('Hello')
  await page.getByTestId('editor-panels-menu').click()
  await expect(page.getByTestId('panel-toggle-studio-points-example.words').getByTestId('panel-count')).toHaveText('1')
  await page.keyboard.press('Escape')

  // Classic: the same menu item with its count; no header button.
  await page.evaluate(() => localStorage.setItem('separe.look', 'classic'))
  await page.reload()
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await expect(page.getByTestId('editor-toolbar').getByRole('button', { name: 'Title words' })).toHaveCount(0)
  await page.getByTestId('editor-panels-menu').click()
  await expect(page.getByTestId('panel-toggle-studio-points-example.words').getByTestId('panel-count')).toHaveText(/^\d+$/) // the saved title's words
  await page.keyboard.press('Escape')
})
