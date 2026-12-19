// 0.54 (TES-443, TES-449): the page editor of Notion-style document types (editor.mode "document"). Each run creates
// its own project with a live schema: a `note` type with a page tree, an icon and a cover (TES-650: every property is a
// field of the type; "+ New property" adds one with schema:write), a
// localized `guide` page type, a classic `memo` type and a `person` type to link to. Runs at desktop width and at
// 375 px (the mobile project): pickers are bottom sheets there and the page never scrolls sideways.
import { fileURLToPath } from 'node:url'
import { test, expect, uid, adminApi, type APIRequestContext } from '../support/fixtures.ts'
import type { Page, Locator } from '@playwright/test'

const PHOTO = fileURLToPath(new URL('../fixtures/e2e-photo.jpg', import.meta.url))
const DS = 'production'

const noteType = {
  name: 'note', type: 'document', title: 'Note', tree: { maxDepth: 4 },
  editor: { mode: 'document', icon: true, cover: true },
  fieldsets: [{ name: 'links', title: 'Links' }],
  fields: [
    { name: 'title', type: 'string', title: 'Title', validation: [{ required: true }] },
    { name: 'subtitle', type: 'string', title: 'Subtitle' },
    { name: 'status', type: 'string', title: 'Status', options: { list: ['Idea', 'Draft', 'Review', 'Done'] } },
    { name: 'owner', type: 'reference', title: 'Owner', to: [{ type: 'person' }] },
    { name: 'tags', type: 'array', title: 'Tags', of: [{ type: 'string' }], options: { layout: 'tags' } },
    { name: 'due', type: 'date', title: 'Due' },
    { name: 'remind', type: 'datetime', title: 'Remind' },
    { name: 'done', type: 'boolean', title: 'Done' },
    { name: 'score', type: 'number', title: 'Score', validation: [{ max: 10 }] },
    { name: 'link', type: 'url', title: 'Link', fieldset: 'links' },
    { name: 'related', type: 'array', title: 'Related', fieldset: 'links', of: [{ type: 'reference', to: [{ type: 'note' }] }] },
    { name: 'summary', type: 'text', title: 'Summary' },
    { name: 'slug', type: 'slug', title: 'Slug', options: { source: 'title' } },
    { name: 'image', type: 'image', title: 'Image', options: { hotspot: true } },
    { name: 'place', type: 'geopoint', title: 'Place' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
  ],
}
const schema = { types: [
  { name: 'person', type: 'document', title: 'Person', fields: [{ name: 'name', type: 'string', title: 'Name' }] },
  noteType,
  { name: 'guide', type: 'document', title: 'Guide', editor: { mode: 'document', properties: ['level'] }, fields: [
    { name: 'title', type: 'string', title: 'Title', localized: true },
    { name: 'level', type: 'string', title: 'Level', options: { list: ['Basic', 'Advanced'] } },
    { name: 'body', type: 'array', title: 'Body', localized: true, of: [{ type: 'block' }] },
  ] },
  { name: 'memo', type: 'document', title: 'Memo', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'text', type: 'text', title: 'Text' }] },
] }

const block = (key: string, text: string, style = 'normal') => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: key + 's', text, marks: [] }] })

let PID = ''
let api: APIRequestContext

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Pages ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const lang = await api.patch(`/v1/projects/${PID}/i18n`, { data: { i18n: { languages: [
    { id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', flag: 'us', enabled: true },
    { id: 'sk', tag: 'sk-SK', title: 'Slovak', nativeName: 'Slovenčina', flag: 'sk', enabled: true },
  ] } } })
  expect(lang.ok(), await lang.text()).toBe(true)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
  await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'ada', attributes: { _type: 'person', name: 'Ada Lovelace' } },
    { actionType: 'sanity.action.document.create', publishedId: 'grace', attributes: { _type: 'person', name: 'Grace Hopper' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'ada' },
    { actionType: 'sanity.action.document.publish', publishedId: 'grace' },
    { actionType: 'sanity.action.document.create', publishedId: 'roadmap', attributes: { _type: 'note', title: 'Roadmap' } },
  ])
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

async function actions(list: unknown[]) {
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: list } })
  expect(r.ok(), await r.text()).toBe(true)
}
async function newNote(attributes: Record<string, unknown> = {}, type = 'note') {
  const id = uid(type + '-')
  await actions([{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } }])
  return id
}
const draft = async (id: string) => {
  const r = await api.get(`/p/${PID}/v1/data/doc/${DS}/drafts.${id}`)
  return (await r.json()).documents?.[0] ?? null
}
async function open(page: Page, id: string, type = 'note') {
  await page.goto(`/admin/p/${PID}/${DS}/content/${type}/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
const row = (page: Page, name: string) => page.getByTestId(`property-${name}`)
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1000) < 640
/** The open picker: a popover on desktop, a bottom sheet on phones. */
const picker = (page: Page): Locator => page.locator('[data-slot=popover-content], [data-slot=sheet-content]').last()

test('the page: title autosaves, properties show their values, empty ones hide behind Add property', async ({ page }) => {
  const id = await newNote({ title: 'Launch plan', status: 'Draft', tags: ['launch'], owner: { _type: 'reference', _ref: 'ada' }, score: 12,
    body: [block('h', 'Goals', 'h2'), block('p', 'Ship the page editor.')] })
  await open(page, id)
  const pageEl = page.getByTestId('document-page')
  await expect(pageEl).toBeVisible()
  await expect(page.getByRole('tab', { name: /Page/ })).toHaveAttribute('data-state', 'active')
  await expect(page.getByTestId('page-title')).toHaveValue('Launch plan')

  // Filled properties show; empty ones do not.
  await expect(row(page, 'status')).toContainText('Draft')
  await expect(row(page, 'owner')).toContainText('Ada Lovelace')
  await expect(row(page, 'tags')).toContainText('launch')
  await expect(row(page, 'score').locator('input')).toHaveValue('12')
  for (const name of ['subtitle', 'due', 'done', 'link', 'summary', 'image', 'place']) await expect(row(page, name)).toHaveCount(0)

  // Validation shows on the row: the score is over its maximum.
  await expect(row(page, 'score')).toContainText('Must be at most 10')

  // The title is a large input that autosaves.
  await page.getByTestId('page-title').fill('Launch plan v2')
  await saved(page)
  expect((await draft(id)).title).toBe('Launch plan v2')

  // + Add property lists the empty ones; picking one shows it with the focus in its input.
  await page.getByTestId('add-property').click()
  await picker(page).getByRole('option', { name: 'Subtitle' }).click()
  await expect(row(page, 'subtitle')).toBeVisible()
  await expect(row(page, 'subtitle').locator('input')).toBeFocused()
  await page.keyboard.type('For the 0.54 release')
  await page.keyboard.press('Enter')
  await expect(row(page, 'subtitle').locator('input')).not.toBeFocused()
  await saved(page)
  expect((await draft(id)).subtitle).toBe('For the 0.54 release')

  // A body with the word count.
  await expect(page.getByTestId('page-words')).toContainText('5 words')
  await noSideScroll(page)

  // Reload: everything is still there.
  await page.reload()
  await expect(page.getByTestId('page-title')).toHaveValue('Launch plan v2')
  await expect(row(page, 'subtitle').locator('input')).toHaveValue('For the 0.54 release')
})

test('compact property inputs: text, long text, number, checkbox, dates, select, references, tags, URL, slug, image, other types', async ({ page }) => {
  const id = await newNote({ title: 'All the inputs', score: 12 })
  await open(page, id)
  // A property just added takes the focus: its input, or its picker or sheet opens.
  const add = async (title: string) => {
    await page.getByTestId('add-property').click()
    await picker(page).getByRole('option', { name: title, exact: true }).click()
  }

  // Text: Escape restores the value it had when focused, Enter keeps it.
  await add('Subtitle')
  const subtitle = row(page, 'subtitle').locator('input')
  await subtitle.fill('Kept')
  await subtitle.press('Enter')
  await subtitle.click()
  await subtitle.fill('Thrown away')
  await subtitle.press('Escape')
  await expect(subtitle).toHaveValue('Kept')

  // Number: the row's validation message goes when the value is valid.
  const score = row(page, 'score').locator('input')
  await expect(row(page, 'score')).toContainText('Must be at most 10')
  await score.fill('7')
  await score.press('Enter')
  await saved(page)
  await expect(row(page, 'score')).not.toContainText('Must be at most 10')

  // Long text.
  await add('Summary')
  await row(page, 'summary').locator('textarea').fill('Line one')
  // Checkbox.
  await add('Done')
  await row(page, 'done').getByRole('checkbox').click()
  // Date and date & time.
  await add('Due')
  await row(page, 'due').locator('input').first().fill('2026-12-01') // TES-821: the Studio's date input reads ISO too
  await add('Remind')
  await row(page, 'remind').locator('input').first().fill('2026-12-01T09:30')

  // Select: pills and a picker.
  await add('Status')
  await picker(page).getByRole('option', { name: 'Review' }).click()
  await expect(row(page, 'status').getByTestId('option-pill')).toHaveText('Review')

  // Reference: a chip that links to the document.
  await add('Owner')
  await picker(page).getByRole('option', { name: /Grace Hopper/ }).click()
  await expect(row(page, 'owner').getByTestId('ref-chip')).toContainText('Grace Hopper')

  // Array of references (inside the "Links" fieldset, a property section).
  await add('Related')
  await picker(page).getByRole('option', { name: /Roadmap/ }).click()
  await page.keyboard.press('Escape') // the multi-select picker stays open for more
  await expect(page.getByRole('group', { name: 'Links' })).toBeVisible()
  await expect(row(page, 'related').getByTestId('ref-chip')).toContainText('Roadmap')

  // Tags: Enter adds, Escape leaves.
  await add('Tags')
  const tag = row(page, 'tags').getByRole('textbox')
  await expect(tag).toBeFocused()
  await tag.fill('beta')
  await tag.press('Enter')
  await tag.fill('gamma')
  await tag.press('Escape')
  await expect(row(page, 'tags')).toContainText('beta')
  await expect(row(page, 'tags')).not.toContainText('gamma')

  // URL, and the slug: the server filled it from the title on the first save; Generate makes it again.
  await add('Link')
  await row(page, 'link').locator('input').fill('https://example.com/spec')
  // Enter commits it; the slug is typed only once the link is stored (in the 0.107.0 full run the slug's "x" once
  // landed in the link input, which still had the focus while its save came back).
  await row(page, 'link').locator('input').press('Enter')
  await expect(row(page, 'link').locator('input')).not.toBeFocused()
  await expect.poll(async () => (await draft(id)).link, { timeout: 15_000 }).toBe('https://example.com/spec')
  const slug = row(page, 'slug').locator('input')
  await expect(slug).toHaveValue('all-the-inputs')
  // The slug is locked (it follows the title until the first publish): Edit opens it without a question.
  await expect(slug).toHaveAttribute('readonly', '')
  await row(page, 'slug').hover()
  await row(page, 'slug').getByRole('button', { name: 'Edit slug' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(slug).toBeFocused()
  await slug.fill('x')
  await slug.press('Enter')
  await row(page, 'slug').hover()
  await row(page, 'slug').getByRole('button', { name: 'Generate from title' }).click()
  await expect(slug).toHaveValue('all-the-inputs')

  // Image and other types open their normal input in a side sheet.
  await add('Image')
  await expect(page.getByTestId('property-sheet')).toBeVisible() // a property just added opens its sheet
  await expect(page.getByTestId('property-sheet').getByRole('button', { name: 'Upload' })).toBeVisible()
  await page.getByTestId('property-sheet').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('property-sheet')).toHaveCount(0)
  await add('Place')
  await expect(page.getByTestId('property-sheet')).toBeVisible()
  await page.getByTestId('property-sheet').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('property-sheet')).toHaveCount(0)

  await saved(page)
  await noSideScroll(page)
  await expect.poll(async () => {
    const d = await draft(id)
    return [d.subtitle, d.score, d.summary, d.done, d.due, typeof d.remind, d.status, d.owner?._ref, d.related?.map((r: any) => r._ref).join(), d.tags?.join(), d.link, d.slug?.current]
  }, { timeout: 15_000 }).toEqual(['Kept', 7, 'Line one', true, '2026-12-01', 'string', 'Review', 'grace', 'roadmap', 'beta', 'https://example.com/spec', 'all-the-inputs'])

  // Reload: the values (and so the rows) are back.
  await page.reload()
  await expect(row(page, 'status')).toContainText('Review')
  await expect(row(page, 'related')).toContainText('Roadmap')
  await expect(row(page, 'due').locator('input').first()).toHaveValue('Dec 1, 2026')
  await expect(row(page, 'done').getByRole('checkbox')).toBeChecked()
})

// TES-523: at 375 px a tap on Add property right after an edit did nothing. The cause was not the save: the previous
// picker's bottom sheet was still closing (its exit animation), and its outside-tap handler, which waits for the
// click on touch screens, dismissed the sheet that the same tap had just opened again. A slow save keeps the edit in
// flight while the tap lands, as on a phone with a slow connection.
test('a tap on Add property right after typing opens the picker, while the edit saves (375 px)', async ({ page }) => {
  test.skip(!isPhone(page), 'pickers are bottom sheets on phones only')
  const id = await newNote({ title: 'Quick taps' })
  await open(page, id)
  await page.route(/\/v1\/data\/(actions|mutate)\//, async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 1_200))
    await route.continue()
  })
  const edits: [string, (p: Page) => Promise<void>][] = [
    ['Summary', (p) => row(p, 'summary').locator('textarea').fill('Line one')],
    ['Due', (p) => row(p, 'due').locator('input').first().fill('2026-12-01')],
    ['Link', (p) => row(p, 'link').locator('input').fill('https://example.com/quick')],
  ]
  await page.getByTestId('add-property').click()
  for (const [title, edit] of edits) {
    // The picker opened by the tap right after the last edit (while it is unsaved or saving) takes the next pick.
    await picker(page).getByRole('option', { name: title, exact: true }).click({ timeout: 3_000 })
    await edit(page)
    await page.getByTestId('add-property').click()
  }
  await picker(page).getByRole('option', { name: 'Done', exact: true }).click({ timeout: 3_000 })
  await row(page, 'done').getByRole('checkbox').click()
  await saved(page)
  await expect.poll(async () => { const d = await draft(id); return [d.summary, d.due, d.link, d.done] }, { timeout: 15_000 }).toEqual(['Line one', '2026-12-01', 'https://example.com/quick', true])
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('icon and cover: pick, change and remove the icon; add, reposition and remove the cover', async ({ page }) => {
  const id = await newNote({ title: 'Pretty page' })
  await open(page, id)
  const head = page.getByTestId('page-head-actions')
  if (!isPhone(page)) await page.getByTestId('page-title').hover()
  await head.getByRole('button', { name: 'Add icon' }).click()
  await expect(page.getByTestId('emoji-picker')).toBeVisible()
  await page.getByLabel('Search emoji').fill('rocket')
  await page.getByTestId('emoji-picker').getByRole('option', { name: /🚀/ }).click()
  await expect(page.getByTestId('page-icon')).toContainText('🚀')
  await expect(page.getByTestId('emoji-picker')).toHaveCount(0)
  await saved(page)
  expect((await draft(id)).icon).toBe('🚀')
  // Change it with the keyboard: Enter picks the first match.
  await page.getByTestId('page-icon').click()
  await page.getByLabel('Search emoji').fill('idea')
  await page.getByLabel('Search emoji').press('Enter')
  await expect(page.getByTestId('page-icon')).toContainText('💡')
  await expect(page.getByTestId('emoji-picker')).toHaveCount(0)
  // Remove.
  await page.getByTestId('page-icon').click()
  await page.getByRole('button', { name: 'Remove icon' }).click()
  await expect(page.getByTestId('page-icon')).toHaveCount(0)
  await saved(page)
  expect((await draft(id)).icon).toBeUndefined()

  // Cover: upload, reposition (the focal point), remove.
  if (!isPhone(page)) await page.getByTestId('page-title').hover()
  await head.getByRole('button', { name: 'Add cover' }).click()
  await page.getByRole('menuitem', { name: 'Upload image' }).click()
  await page.getByTestId('cover-file').setInputFiles(PHOTO)
  await expect(page.getByTestId('page-cover-image')).toBeVisible({ timeout: 15_000 })
  await saved(page)
  expect((await draft(id)).cover?.asset?._ref).toMatch(/^image-/)
  await page.getByTestId('page-cover').hover()
  await page.getByTestId('cover-actions').getByRole('button', { name: 'Reposition' }).click()
  const canvas = page.getByTestId('hotspot-canvas')
  await canvas.focus()
  for (let i = 0; i < 3; i++) await canvas.press('Shift+ArrowUp')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByTestId('page-cover-image')).toHaveAttribute('style', /object-position: 50% (19\.\d+|20)%/)
  await saved(page)
  expect((await draft(id)).cover?.hotspot?.y).toBeCloseTo(0.2, 2)
  // The media of the page are listed under it, and the list follows the document.
  const media = page.getByTestId('page-media')
  await expect(media.getByTestId('page-media-summary')).toHaveText('1 image')
  await expect(media.getByTestId('page-media-item')).toContainText('e2e-photo')
  await expect(media.getByRole('link', { name: /in the media library/ })).toHaveAttribute('href', /\/media\/image-/)
  // A click on an image opens it large; Escape closes.
  await media.getByTestId('page-media-item').getByRole('button').click()
  await expect(page.getByTestId('page-media-lightbox').locator('img')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('page-media-lightbox')).toHaveCount(0)
  await noSideScroll(page)
  await page.reload()
  await expect(page.getByTestId('page-cover-image')).toBeVisible()
  await page.getByTestId('page-cover').hover()
  await page.getByTestId('cover-actions').getByRole('button', { name: 'Remove cover' }).click()
  await expect(page.getByTestId('page-cover')).toHaveCount(0)
  await saved(page)
  expect((await draft(id)).cover).toBeUndefined()
  await expect(page.getByTestId('page-media')).toHaveCount(0)
})

test('New property: adds a field for every page on a live schema; explains otherwise; hidden without schema:write', async ({ page }) => {
  const id = await newNote({ title: 'Schema change' })
  await open(page, id)
  await page.getByTestId('new-property').click()
  const dialog = page.getByTestId('new-property-dialog')
  await expect(dialog).toContainText('New property for every Note')
  await dialog.getByLabel('Name').fill('Review date')
  await expect(dialog).toContainText('reviewDate')
  await dialog.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: 'Date', exact: true }).click()
  await dialog.getByRole('button', { name: 'Add property' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(row(page, 'reviewDate')).toBeVisible()
  await expect(row(page, 'reviewDate').locator('input').first()).toBeFocused()
  const t = (await (await api.get(`/v1/projects/${PID}/schema/types/note`)).json()).type
  expect(t.fields.find((f: any) => f.name === 'reviewDate')).toMatchObject({ type: 'date', title: 'Review date' })

  // A code-owned schema: the dialog explains where the field is added, and adds nothing (a page has only its type's fields).
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'code' } })).status()).toBe(200)
  try {
    await page.reload()
    await expect(page.getByTestId('document-page')).toBeVisible()
    await page.getByTestId('new-property').click()
    await expect(page.getByTestId('new-property-blocked')).toContainText('managed in code')
    await expect(dialog.getByLabel('Name')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Add property' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close' }).first().click()
    await expect(dialog).toHaveCount(0)
  } finally {
    expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  }

  // Without schema:write there is no New property (the project's answer without the permission).
  await page.route(`**/v1/projects/${PID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const real = await (await route.fetch()).json()
    await route.fulfill({ json: { ...real, permissions: (real.permissions as string[]).filter((x) => x !== 'schema:write' && x !== 'admin') } })
  })
  await page.reload()
  await expect(page.getByTestId('document-page')).toBeVisible()
  await expect(page.getByTestId('new-property')).toHaveCount(0)
  await page.getByTestId('add-property').click()
  await expect(picker(page).getByRole('option', { name: 'New property…' })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('the body: slash menu, outline, writing mode; the footer publishes', async ({ page }) => {
  const id = await newNote({ title: 'Body', body: [block('p1', 'First paragraph.')] })
  await open(page, id)
  const editor = page.getByTestId('pt-page-editor').locator('[contenteditable=true]')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/head')
  await expect(page.getByTestId('pt-slash-menu')).toBeVisible()
  await page.getByTestId('pt-slash-menu').getByRole('option', { name: /Heading 2/ }).click()
  await page.keyboard.type('Second section')
  await saved(page)
  await expect(page.getByTestId('page-words')).toContainText('4 words')
  await page.getByTestId('page-outline-toggle').click()
  await expect(page.getByTestId('page-outline')).toContainText('Second section')
  // Beside the text when the editor is wide enough, else a sheet.
  if (await page.locator('[data-slot=sheet-content]').count()) await page.keyboard.press('Escape')
  expect((await draft(id)).body.map((b: any) => b.style)).toEqual(['normal', 'h2'])

  // Writing mode opens on the same text and closes back to the page.
  await page.getByTestId('page-writing-mode').click()
  await expect(page.getByTestId('writing-mode')).toBeVisible()
  await page.getByTestId('writing-close').click()
  await expect(page.getByTestId('document-page')).toBeVisible()

  // The footer works as for every document.
  await page.getByTestId('publish-button').click()
  await expect(page.getByTestId('editor-footer')).toContainText('Published')
  const pub = await api.get(`/p/${PID}/v1/data/doc/${DS}/${id}`)
  expect((await pub.json()).documents[0].body).toHaveLength(2)
  await noSideScroll(page)
})

// TES-724: a page has no fixed toolbar; Paste Markdown is a button of the body's bar and opens the toolbar's dialog.
test('the body: Paste Markdown appends or replaces the text', async ({ page }) => {
  const id = await newNote({ title: 'Pasted', body: [block('p1', 'Written by hand.')] })
  await open(page, id)
  const paste = async (markdown: string, button: 'Append' | 'Replace all') => {
    await page.getByTestId('page-paste-markdown').click()
    const dialog = page.getByRole('dialog', { name: 'Paste Markdown' })
    await dialog.getByRole('textbox').fill(markdown)
    await expect(dialog).toContainText(/\d+ blocks?/)
    await dialog.getByRole('button', { name: button }).click()
    await expect(dialog).toHaveCount(0)
  }
  await paste('## Next steps\n\n- one\n- [ ] check the **links**', 'Append')
  const editor = page.getByTestId('pt-page-editor')
  await expect(editor.locator('[data-slot=pt-block][data-style=h2]')).toHaveText('Next steps')
  await expect(editor.locator('[data-slot=pt-block][data-list-item=todo]')).toContainText('check the links')
  await saved(page)
  await expect.poll(async () => (await draft(id)).body.map((b: any) => b.listItem ?? b.style)).toEqual(['normal', 'h2', 'bullet', 'todo'])
  await paste('Only this.', 'Replace all')
  await expect.poll(async () => (await draft(id)).body.map((b: any) => b.children.map((c: any) => c.text).join(''))).toEqual(['Only this.'])
  await noSideScroll(page)
})

test('a localized page edits the chosen language; a classic type keeps the form', async ({ page }) => {
  const id = await newNote({ title: { en: 'Getting started' }, level: 'Basic' }, 'guide')
  await open(page, id, 'guide')
  await expect(page.getByTestId('page-title')).toHaveValue('Getting started')
  await expect(page.getByRole('tab', { name: /Page/ })).toBeVisible()
  await page.getByRole('combobox', { name: 'Editing locale' }).click()
  await page.getByRole('option', { name: /Slovak/ }).click()
  await expect(page.getByTestId('page-title')).toHaveValue('')
  await page.getByTestId('page-title').fill('Začíname')
  await saved(page)
  expect((await draft(id)).title).toEqual({ en: 'Getting started', sk: 'Začíname' })
  await page.getByRole('combobox', { name: 'Editing locale' }).click()
  await page.getByRole('option', { name: /English/ }).click()
  await expect(page.getByTestId('page-title')).toHaveValue('Getting started')
  await expect(row(page, 'level')).toContainText('Basic')
  await noSideScroll(page)

  const memo = await newNote({ title: 'Plain memo' }, 'memo')
  await open(page, memo, 'memo')
  await expect(page.getByTestId('document-page')).toHaveCount(0)
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Plain memo')
  await expect(page.getByLabel('Text', { exact: true })).toBeVisible()
})

