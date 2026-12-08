// 0.28 (W2): block objects in Portable Text. An image block shows the image with its caption and the alt text it
// inherits from the media library, a callout reads as its tone, a plugin (e2e/support/plugins/pt-blocks-example)
// previews its YouTube block and a throwing plugin preview falls back to the built-in one. Edit opens the side sheet
// and applies live; Move up/down work from the keyboard; Remove; the insert menu shows the field's groups and grid
// view. Each test runs in a project of its own. Desktop and 375 px.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

const SCHEMA = { types: [{ name: 'article', type: 'document', fields: [
  { name: 'title', type: 'string' },
  { name: 'body', type: 'array', options: { insertMenu: {
    views: [{ name: 'list' }, { name: 'grid' }],
    groups: [{ name: 'media', title: 'Media', of: ['inlineImage', 'youtube'] }, { name: 'notes', title: 'Notes', of: ['callout'] }],
  } }, of: [
    { type: 'block' },
    { type: 'image', name: 'inlineImage', fields: [{ name: 'caption', type: 'string' }, { name: 'alt', type: 'string' }] },
    { type: 'object', name: 'callout', fields: [{ name: 'tone', type: 'string', options: { list: ['info', 'warning', 'success'] } }, { name: 'text', type: 'text' }] },
    { type: 'youtube' },
    { type: 'brokenPreview' },
  ] },
] }] }

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

async function setup(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('PT blocks ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  // The plugin contributes the youtube and brokenPreview types, so it is enabled before the schema uses them.
  const on = await api.patch(`/v1/projects/${pid}/plugins`, { data: { plugins: { 'pt-blocks-example': true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const up = await api.post(`/p/${pid}/v1/assets/images/production?filename=square.png`, { data: png(64, 48), headers: { 'content-type': 'image/png' } })
  expect(up.ok(), await up.text()).toBeTruthy()
  const asset = (await up.json()).document as { _id: string }
  expect((await api.patch(`/p/${pid}/v1/assets/production/${asset._id}`, { data: { altText: 'A coloured square' } })).ok()).toBeTruthy()
  const id = uid('article-')
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'article', title: 'Blocks', body: [
    block('p1', 'Intro paragraph'),
    { _type: 'inlineImage', _key: 'img', asset: { _type: 'reference', _ref: asset._id }, caption: 'Our logo, small' },
    { _type: 'callout', _key: 'note', tone: 'warning', text: 'Mind the gap' },
    { _type: 'youtube', _key: 'yt', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Launch video' },
    { _type: 'brokenPreview', _key: 'broken', label: 'Still editable' },
    block('p2', 'Outro paragraph'),
  ] } }] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  const keys = async () => {
    const qs = new URLSearchParams({ query: `coalesce(*[_id == "drafts.${id}"][0], *[_id == "${id}"][0]).body[]{_key, _type, text, url}`, perspective: 'raw' })
    return ((await (await api.get(`/p/${pid}/v1/data/query/production?${qs}`)).json()).result ?? []) as { _key: string; _type: string; text?: string; url?: string }[]
  }
  return { pid, id, asset, keys }
}

test('block previews, the edit sheet, keyboard moves, remove and the insert menu', async ({ page, api }) => {
  const { pid, id, asset, keys } = await setup(api)
  await page.goto(`/admin/p/${pid}/production/content/article/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  const blockEl = (key: string) => page.locator(`[data-testid="pt-block"][data-pt-key="${key}"]`)

  // An image block shows the image at column width, its caption and the alt text inherited from the media library.
  const img = blockEl('img')
  await expect(img.locator('img')).toHaveAttribute('src', new RegExp(asset._id.split('-')[1]))
  await expect(img.locator('img')).toHaveAttribute('alt', 'A coloured square')
  await expect(img.getByText('Our logo, small')).toBeVisible()
  await expect(img.getByTestId('pt-image-alt')).toContainText('A coloured square · from the media library')

  // A callout reads as its tone; the plugin previews its YouTube block; a crashing plugin preview falls back.
  await expect(blockEl('note').getByTestId('pt-callout-preview')).toHaveAttribute('data-tone', 'warning')
  await expect(blockEl('yt').getByTestId('youtube-preview')).toContainText('Launch video')
  await expect(blockEl('yt').getByTestId('youtube-preview')).toContainText('dQw4w9WgXcQ')
  await expect(blockEl('broken')).toContainText('failed; showing the default preview')
  await expect(blockEl('broken').getByTestId('pt-card-preview')).toContainText('Still editable')

  // Edit opens the member's form in a side sheet; changes apply live.
  await blockEl('note').getByRole('button', { name: 'Edit Callout' }).click()
  const sheet = page.getByTestId('pt-block-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('heading', { name: 'Callout' })).toBeVisible()
  await sheet.getByRole('textbox', { name: 'Text' }).fill('Mind the step')
  await expect(blockEl('note')).toContainText('Mind the step')
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(sheet).toBeHidden()
  await expect.poll(async () => (await keys()).find((b) => b._key === 'note')?.text, { timeout: 15_000 }).toBe('Mind the step')

  // Move up and down from the keyboard: focus the block's actions, open the menu with Enter, pick with the arrows.
  const order = async () => (await keys()).map((b) => b._key)
  const focusedItem = () => page.evaluate(() => (document.activeElement?.getAttribute('role') === 'menuitem' ? document.activeElement.textContent : null))
  const viaKeyboard = async (key: string, item: string) => {
    await blockEl(key).getByRole('button', { name: /actions$/ }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible()
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="menu"]'))).toBe(true)
    // One ArrowDown at a time, waiting for the focus to move, so a slow machine never skips past the item.
    for (let i = 0; i < 6 && (await focusedItem()) !== item; i++) {
      const before = await focusedItem()
      await page.keyboard.press('ArrowDown')
      await expect.poll(focusedItem).not.toBe(before)
    }
    await expect(page.getByRole('menuitem', { name: item })).toBeFocused()
    await page.keyboard.press('Enter')
  }
  await viaKeyboard('yt', 'Move up')
  await expect.poll(order, { timeout: 15_000 }).toEqual(['p1', 'img', 'yt', 'note', 'broken', 'p2'])
  await viaKeyboard('yt', 'Move down')
  await expect.poll(order, { timeout: 15_000 }).toEqual(['p1', 'img', 'note', 'yt', 'broken', 'p2'])

  // Remove.
  await blockEl('broken').getByRole('button', { name: 'Broken preview actions' }).click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await expect(blockEl('broken')).toHaveCount(0)
  await expect.poll(order, { timeout: 15_000 }).toEqual(['p1', 'img', 'note', 'yt', 'p2'])

  // The insert menu: the field's groups as tabs, list and grid views; inserting opens the new block's sheet.
  await page.getByText('Outro paragraph').click()
  await page.getByRole('button', { name: 'Insert block' }).click()
  const menu = page.getByTestId('pt-insert-menu')
  await expect(menu.getByRole('tab')).toHaveText(['All', 'Media', 'Notes'])
  await expect(menu.getByTestId('pt-insert-item')).toHaveCount(4)
  await menu.getByRole('tab', { name: 'Media' }).click()
  await expect(menu.getByTestId('pt-insert-item')).toHaveCount(2)
  await menu.getByRole('radio', { name: 'Grid view' }).click()
  const yt = menu.locator('[data-testid="pt-insert-item"][data-type="youtube"]')
  await expect(yt).toContainText('YouTube video')
  await yt.click()
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('heading', { name: 'YouTube video' })).toBeVisible()
  await sheet.getByRole('textbox', { name: 'Video URL' }).fill('https://youtu.be/aqz-KE-bpKQ')
  await expect(page.locator('[data-testid="youtube-preview"]').filter({ hasText: 'aqz-KE-bpKQ' })).toBeVisible() // applied live
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect.poll(async () => (await keys()).filter((b) => b._type === 'youtube').map((b) => b.url), { timeout: 15_000 })
    .toEqual(expect.arrayContaining(['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/aqz-KE-bpKQ']))

  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
