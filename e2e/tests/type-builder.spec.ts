// TES-480: the type builder (Schema › Edit fields), desktop and 375 px. Each test has its own project with a live
// schema (the demo stays managed in code and shows the read-only builder).
//  - build: add several kinds of field from the palette (search, Enter), nest a field in a list of items, settings in
//    plain words, undo and redo, the live preview, the review dialog, save; the stored type is what the builder showed;
//  - taxonomy: create a hierarchical taxonomy, attach it to a type, find it in the palette;
//  - rename and remove: both say how many documents hold a value; the rename moves values, the removal is undoable;
//  - AI (the proposal route is mocked in the browser; the server path has its own tests): suggest fields for a type,
//    review, discard one, save; describe a new type and save it;
//  - a schema managed in code: read-only, with the reason and the takeover.
// Follow-ups (the second half of the file): a field moves between lists by drag, keyboard and menu; saved fields inside
// groups and list items rename with their values; the type's options in plain words; option forms generated from a
// field type's optionsSchema; a new taxonomy added to a custom Content structure; the warning and the merge when the
// saved type changed under an open draft.
// Layout (the last part of the file): one compact header with the tabs Fields / Settings / Preview /
// Code, fields grouped by tab and fieldset, groups and list items folded with names for people, a filter, the Settings
// tab with its index, the field panel (opened and closed from the keyboard), the read-only state as text, and the bar
// with the staged changes.
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { test, expect, uid, studio, keyboardReorder } from '../support/fixtures.ts'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024

const PERSON = { name: 'person', type: 'document', title: 'Person', fields: [{ name: 'name', type: 'string', title: 'Name' }, { name: 'bio', type: 'text', title: 'Bio' }, { name: 'role', type: 'string', title: 'Role' }] }

async function project(api: APIRequestContext, types: unknown[] = [PERSON]) {
  const created = await api.post('/v1/projects', { data: { name: uid('Builder ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  expect((await api.put(`/v1/projects/${pid}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const saved = await api.put(`/v1/projects/${pid}/schema`, { data: { schema: { types } } })
  expect(saved.status(), await saved.text()).toBe(200)
  return pid
}
const drop = (api: APIRequestContext, pid: string) => api.delete(`/v1/projects/${pid}?confirm=${pid}`)
/** The type as stored (GET …/schema/types/:name answers with the expanded one). */
const typeOf = async (api: APIRequestContext, pid: string, name: string) => ((await (await api.get(`/v1/projects/${pid}/schema`)).json()).schema.types as { name: string; fields: any[]; [k: string]: any }[]).find((t) => t.name === name)!
const builder = (page: Page) => page.getByTestId('type-builder')
const row = (page: Page, name: string) => builder(page).locator(`[data-testid=builder-field][data-field="${name}"]`)

async function open(page: Page, pid: string, type: string) {
  await page.goto(`/admin/p/${pid}/production/schema/${type}`)
  await page.getByTestId('edit-fields').click()
  await expect(builder(page)).toBeVisible()
}

/** Add a field at the top level through the palette's search. */
async function add(page: Page, search: string, kind: string) {
  await builder(page).getByRole('button', { name: 'Add field', exact: true }).click()
  const palette = page.getByTestId('field-palette')
  await palette.getByRole('textbox', { name: 'Search field kinds' }).fill(search)
  await expect(palette.locator('button[data-kind]').first()).toHaveAttribute('data-kind', kind)
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
}

/** The settings of a field: the side panel on desktop, a sheet on phones (closed again with `done`). */
async function settings(page: Page, name: string) {
  const panel = page.getByTestId('field-settings')
  if (narrow(page) || !(await panel.isVisible())) await row(page, name).getByRole('button', { name: /Open settings$/ }).click()
  else await row(page, name).getByRole('button', { name: /Open settings$/ }).click()
  await expect(panel).toBeVisible()
  return panel
}
const done = async (page: Page) => { if (narrow(page)) { await page.keyboard.press('Escape'); await expect(page.getByTestId('field-settings')).toBeHidden() } }
/** A group or a list of items starts folded: show what is inside it. */
async function unfold(page: Page, name: string) {
  const arrow = row(page, name).getByRole('button', { name: /what is inside/ }).first()
  if ((await arrow.getAttribute('aria-expanded')) !== 'true') await arrow.click()
}
/** Nothing to save: the bar with the staged changes (and Review and save) is not there. */
const clean = async (page: Page) => { await expect(page.getByTestId('builder-changes')).toHaveCount(0); await expect(page.getByTestId('builder-save')).toHaveCount(0) }

async function save(page: Page) {
  await page.getByTestId('builder-save').click()
  const review = page.getByRole('dialog', { name: 'Review schema changes' })
  await expect(review).toBeVisible()
  return review
}

test('build a type: palette, nesting, settings, undo, preview, review and save', async ({ page, api }) => {
  test.setTimeout(120_000)
  const pid = await project(api)
  try {
    await open(page, pid, 'person')
    await expect(builder(page).getByTestId('builder-field')).toHaveCount(3)
    await clean(page)

    // A select with options and a default, required.
    await add(page, 'dropdown', 'select')
    let panel = await settings(page, 'select')
    await panel.getByLabel('Title').fill('Status')
    await expect(row(page, 'status')).toBeVisible() // the name follows the title of a new field
    await panel.getByLabel('Options, one per line').fill('draft | Draft\nlive | Live')
    await panel.getByRole('switch', { name: 'Required' }).click()
    await panel.getByLabel('Help text').fill('Where the profile is in its life')
    await done(page)
    await expect(row(page, 'status')).toContainText('Select')
    await expect(page.getByTestId('builder-dirty')).toContainText('1 unsaved change')

    // A number with rules, hidden unless the profile is live (TES-517 C8: hidden takes a condition).
    await add(page, 'number', 'number')
    panel = await settings(page, 'number')
    await panel.getByLabel('Title').fill('Years of experience')
    await panel.getByLabel('Smallest').fill('0')
    await panel.getByLabel('Largest').fill('60')
    await panel.getByRole('switch', { name: 'Whole numbers only' }).click()
    await panel.getByRole('combobox', { name: 'Field the condition looks at' }).click()
    await page.getByRole('option', { name: 'Status' }).click()
    await panel.getByRole('combobox', { name: 'Condition', exact: true }).click()
    await page.getByRole('option', { name: 'is not', exact: true }).click()
    await panel.getByLabel('Value to compare with').fill('live')
    await done(page)
    await expect(row(page, 'yearsOfExperience')).toContainText('Conditional')

    // A list of items with a nested image.
    await add(page, 'repeater', 'list')
    const list = row(page, 'listOfItems')
    await list.getByRole('button', { name: 'Add field to List of items' }).click()
    const palette = page.getByTestId('field-palette')
    await expect(palette.getByRole('heading', { name: 'Add a field to List of items' })).toBeVisible()
    await palette.locator('button[data-kind=image]').click()
    await expect(list.locator('[data-testid=builder-field]')).toHaveCount(2)

    // An image and a reference to the type itself. TES-758: a double click on a kind adds one field, not one per click
    // (the palette stays on screen while it closes).
    await add(page, 'photo', 'image')
    await builder(page).getByRole('button', { name: 'Add field', exact: true }).click()
    await page.getByTestId('field-palette').locator('button[data-kind=reference]').dblclick()
    await expect(page.getByTestId('field-palette')).toBeHidden()
    await expect(row(page, 'relation')).toHaveCount(1)
    await expect(builder(page).locator(':scope [data-testid=builder-field]')).toHaveCount(10)

    // Undo takes the reference away, redo brings it back; Move up from the keyboard menu reorders.
    await page.getByTestId('builder-undo').click()
    await expect(row(page, 'relation')).toHaveCount(0)
    await page.getByTestId('builder-redo').click()
    await expect(row(page, 'relation')).toBeVisible()
    await row(page, 'relation').getByRole('button', { name: 'Actions for Relation' }).click()
    await page.getByRole('menuitem', { name: 'Move up' }).click()
    const order = () => builder(page).locator('[data-testid=builder-field]').evaluateAll((els) => els.filter((e) => !e.parentElement?.closest('[data-testid=builder-field]')).map((e) => e.getAttribute('data-field')))
    expect(await order()).toEqual(['name', 'bio', 'role', 'status', 'yearsOfExperience', 'listOfItems', 'relation', 'image'])
    // Keyboard reorder with the drag handle: Space, arrow up, Space.
    await keyboardReorder(page, row(page, 'image').last().getByRole('button', { name: /^Move Image\./ }), ['ArrowUp'])
    await expect.poll(order).toEqual(['name', 'bio', 'role', 'status', 'yearsOfExperience', 'listOfItems', 'image', 'relation'])
    expect(await overflowX(page)).toBeLessThanOrEqual(1)

    // The preview is the editor's own form: the condition reacts.
    await builder(page).getByRole('tab', { name: 'Preview' }).click()
    const preview = page.getByTestId('form-preview')
    await expect(preview.getByText('Where the profile is in its life')).toBeVisible()
    await expect(preview.getByText('Years of experience')).toHaveCount(0)
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await builder(page).getByRole('tab', { name: 'Fields' }).click()

    // A problem is said in words before the server is asked.
    panel = await settings(page, 'status')
    await panel.getByLabel('Options, one per line').fill('')
    await done(page)
    await page.getByTestId('builder-save').click()
    await expect(page.getByTestId('builder-issues')).toContainText('Status needs at least one option')
    if (narrow(page)) await page.keyboard.press('Escape')
    panel = await settings(page, 'status')
    await panel.getByLabel('Options, one per line').fill('draft | Draft\nlive | Live')
    await done(page)

    // TES-758: the bar counts what the review lists (five new fields: five changes in both).
    const bar = (await page.getByTestId('builder-dirty').textContent())!.match(/^(\d+) unsaved/)![1]
    expect(bar).toBe('5')
    const review = await save(page)
    await expect(review).toContainText(`${bar} changes ·`)
    await expect(review).toContainText('person.status')
    await expect(review).toContainText('safe')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await review.getByRole('button', { name: 'Save schema' }).click()
    await expect(review).toBeHidden()
    await clean(page)
    await expect(page.getByTestId('builder-dirty')).toHaveCount(0)

    const t = await typeOf(api, pid, 'person')
    expect(t.fields.map((f) => f.name)).toEqual(['name', 'bio', 'role', 'status', 'yearsOfExperience', 'listOfItems', 'image', 'relation'])
    const by = Object.fromEntries(t.fields.map((f) => [f.name, f]))
    expect(by.status).toMatchObject({ type: 'string', title: 'Status', description: 'Where the profile is in its life', validation: { required: true }, options: { list: [{ value: 'draft', title: 'Draft' }, { value: 'live', title: 'Live' }] } })
    expect(by.yearsOfExperience).toMatchObject({ type: 'number', validation: { min: 0, max: 60, integer: true }, hidden: { field: 'status', op: '!=', value: 'live' } })
    expect(by.listOfItems.of[0].fields.map((f: { name: string }) => f.name)).toEqual(['title', 'image'])
    expect(by.relation.to).toEqual([{ type: 'person' }])
    // Back to the explorer; the saved type shows the new fields.
    await builder(page).getByRole('button', { name: 'Back to the type' }).click()
    await expect(page.getByTestId('type-view')).toContainText('Years of experience')
  } finally { await drop(api, pid) }
})

test('taxonomy: created in a few clicks, attached to a type, offered in the palette', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await page.goto(`/admin/p/${pid}/production/schema/person`)
    await page.getByTestId('add-more').click()
    await page.getByRole('menuitem', { name: /Taxonomy/ }).click()
    const dialog = page.getByTestId('new-taxonomy')
    await dialog.getByLabel('Title').fill('Region')
    await expect(dialog.getByLabel('Name')).toHaveValue('region')
    await dialog.getByRole('switch', { name: 'Terms nest under each other' }).click()
    await dialog.getByRole('group', { name: 'Use it in' }).getByText('Person', { exact: true }).click()
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await dialog.getByRole('button', { name: 'Create taxonomy' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('type-view')).toContainText('Taxonomy')
    expect((await typeOf(api, pid, 'region')).taxonomy).toEqual({ hierarchical: true })
    const person = await typeOf(api, pid, 'person')
    expect(person.fields.at(-1)).toEqual({ name: 'region', title: 'Region', type: 'array', of: [{ type: 'reference', to: [{ type: 'region' }] }] })

    // In the builder the field is a taxonomy field with its own settings, and the palette offers the taxonomy.
    await open(page, pid, 'person')
    await expect(row(page, 'region')).toContainText('Region')
    const panel = await settings(page, 'region')
    await panel.getByRole('switch', { name: 'Only the last level' }).click()
    await panel.getByRole('switch', { name: 'Several terms' }).click()
    await done(page)
    await builder(page).getByRole('button', { name: 'Add field', exact: true }).click()
    const palette = page.getByTestId('field-palette')
    await palette.getByRole('textbox', { name: 'Search field kinds' }).fill('region')
    await expect(palette.getByRole('heading', { name: 'Taxonomies' })).toBeVisible()
    await expect(palette.locator('button[data-kind="taxonomy:region"]')).toBeVisible()
    await page.keyboard.press('Escape')
    const review = await save(page)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    expect((await typeOf(api, pid, 'person')).fields.at(-1)).toEqual({ name: 'region', title: 'Region', type: 'reference', to: [{ type: 'region' }], options: { leafOnly: true } })
  } finally { await drop(api, pid) }
})

test('rename moves values; remove says how many documents hold a value', async ({ page, api }) => {
  test.setTimeout(90_000)
  const pid = await project(api)
  try {
    const actions = ['Ada', 'Grace'].map((name, i) => ({ actionType: 'sanity.action.document.create', publishedId: `p${i}`, attributes: { _type: 'person', name, ...(i === 0 ? { bio: 'Wrote the first program.' } : {}) } }))
    const made = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions } })
    expect(made.status(), await made.text()).toBe(200)
    await open(page, pid, 'person')

    // Rename: locked name, the dialog counts the documents, the server moves the values.
    let panel = await settings(page, 'name')
    await expect(panel.getByLabel('Name', { exact: true })).toHaveAttribute('readonly', '')
    await panel.getByRole('button', { name: 'Rename' }).click()
    const rename = page.getByTestId('rename-dialog')
    await rename.getByLabel('New name').fill('bio')
    await expect(rename.getByRole('alert')).toContainText('Another field is named "bio"')
    await rename.getByLabel('New name').fill('fullName')
    await expect(rename.getByTestId('rename-impact')).toContainText('2 documents will be updated')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await rename.getByRole('button', { name: 'Rename field' }).click()
    await expect(rename).toBeHidden()
    await done(page)
    await expect(row(page, 'fullName')).toBeVisible()
    await expect(page.getByTestId('builder-dirty')).toHaveCount(0)
    expect((await typeOf(api, pid, 'person')).fields.map((f) => f.name)).toEqual(['fullName', 'bio', 'role'])
    const docs = (await (await api.get(`/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: '*[_type == "person"] | order(_id) { fullName, name }', perspective: 'raw' })}`)).json()).result
    expect(docs).toEqual([{ fullName: 'Ada', name: null }, { fullName: 'Grace', name: null }])

    // Remove a field with a value in one document: the dialog says so; undo brings it back.
    await row(page, 'bio').getByRole('button', { name: 'Actions for Bio' }).click()
    await page.getByRole('menuitem', { name: 'Remove' }).click()
    const remove = page.getByTestId('remove-dialog')
    await expect(remove.getByTestId('remove-impact')).toContainText('1 document has a value in this field')
    await remove.getByRole('button', { name: 'Remove field' }).click()
    await expect(row(page, 'bio')).toHaveCount(0)
    await page.getByTestId('builder-undo').click()
    await expect(row(page, 'bio')).toBeVisible()
    await page.getByTestId('builder-redo').click()
    // A field without values: nothing is lost.
    await row(page, 'role').getByRole('button', { name: 'Actions for Role' }).click()
    await page.getByRole('menuitem', { name: 'Remove' }).click()
    await expect(remove.getByTestId('remove-impact')).toContainText('No document has a value')
    await remove.getByRole('button', { name: 'Cancel' }).click()
    await expect(row(page, 'role')).toBeVisible()

    const review = await save(page)
    await expect(review.getByTestId('schema-review-removed')).toContainText('person.bio: 1 document')
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    expect((await typeOf(api, pid, 'person')).fields.map((f) => f.name)).toEqual(['fullName', 'role'])
  } finally { await drop(api, pid) }
})

test('AI (mocked): suggest fields for a type, then describe a new type', async ({ page, api }) => {
  test.setTimeout(90_000)
  const pid = await project(api)
  const asked: any[] = []
  try {
    await page.route(`**/v1/projects/${pid}/schema/propose`, async (route) => {
      const body = route.request().postDataJSON()
      asked.push(body)
      if (body.type) {
        return route.fulfill({ json: { mode: 'fields', added: ['seoTitle', 'readingTime'], skipped: ['"venue": it points at venue, which this schema does not have'], notes: 'Two fields for search and reading.', problems: [], dryRun: null, owner: 'live', code: '', model: 'mock',
          definition: { ...PERSON, fields: [...PERSON.fields, { name: 'seoTitle', title: 'SEO title', type: 'string', description: 'Shown in search results' }, { name: 'readingTime', title: 'Reading time', type: 'number' }] } } })
      }
      return route.fulfill({ json: { mode: 'new', added: ['title', 'startsAt', 'speaker'], skipped: [], notes: 'One speaker per event.', problems: [], dryRun: null, owner: 'live', code: '', model: 'mock',
        definition: { name: 'event', type: 'document', title: 'Event', description: 'A public event.', fields: [{ name: 'title', title: 'Title', type: 'string', validation: { required: true } }, { name: 'startsAt', title: 'Starts', type: 'datetime' }, { name: 'speaker', title: 'Speaker', type: 'reference', to: [{ type: 'person' }] }] } } })
    })
    await open(page, pid, 'person')
    await page.getByTestId('builder-ai').click()
    const ai = page.getByTestId('ai-dialog')
    await ai.getByLabel('What should be added?').fill('SEO and a reading time')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await ai.getByRole('button', { name: 'Suggest fields' }).click()
    const banner = page.getByTestId('builder-proposal')
    await expect(banner).toContainText('AI proposed 2 fields')
    await expect(banner).toContainText('Two fields for search and reading.')
    await expect(banner).toContainText('1 left out')
    await expect(row(page, 'seoTitle')).toContainText('Proposed')
    expect(asked[0]).toEqual({ prompt: 'SEO and a reading time', type: 'person' })
    // Edit one, drop the other, accept.
    const panel = await settings(page, 'seoTitle')
    await panel.getByLabel('Longest').fill('60')
    await done(page)
    await row(page, 'readingTime').getByRole('button', { name: 'Actions for Reading time' }).click()
    await page.getByRole('menuitem', { name: 'Remove' }).click()
    await expect(banner).toContainText('AI proposed 1 field.')
    await banner.getByRole('button', { name: 'Accept' }).click()
    await expect(banner).toBeHidden()
    await expect(row(page, 'seoTitle')).not.toContainText('Proposed')
    let review = await save(page)
    await expect(review).toContainText('person.seoTitle')
    await review.getByRole('button', { name: 'Save schema' }).click()
    await expect(review).toBeHidden()
    expect((await typeOf(api, pid, 'person')).fields.at(-1)).toEqual({ name: 'seoTitle', title: 'SEO title', type: 'string', description: 'Shown in search results', validation: { max: 60 } })

    // Discard: the proposed fields leave, the rest stays.
    await page.getByTestId('builder-ai').click()
    await ai.getByLabel('What should be added?').fill('again')
    await ai.getByRole('button', { name: 'Suggest fields' }).click()
    await expect(banner).toContainText('AI proposed 2 fields')
    await banner.getByRole('button', { name: 'Discard' }).click()
    await expect(builder(page).getByTestId('builder-field')).toHaveCount(4)
    await builder(page).getByRole('button', { name: 'Back to the type' }).click()
    const leave = page.getByRole('alertdialog')
    if (await leave.isVisible().catch(() => false)) await leave.getByRole('button', { name: 'Leave' }).click()

    // A new type from a description: it opens in the builder, unsaved, and saves like any type.
    await page.getByTestId('add-more').click()
    await page.getByRole('menuitem', { name: /Describe a type with AI/ }).click()
    await ai.getByLabel('What is the content?').fill('Events with a speaker')
    await ai.getByRole('button', { name: 'Propose a type' }).click()
    await expect(builder(page)).toContainText('Not saved yet')
    await expect(banner).toContainText('AI proposed 3 fields')
    await expect(builder(page).getByTestId('builder-field')).toHaveCount(3)
    expect((await api.get(`/v1/projects/${pid}/schema/types/event`)).status()).toBe(404)
    review = await save(page)
    await expect(review).toContainText('type added')
    await review.getByRole('button', { name: 'Save schema' }).click()
    await expect(review).toBeHidden()
    await expect(page).toHaveURL(/schema\/event\?edit=1/)
    expect((await typeOf(api, pid, 'event')).fields.map((f) => f.name)).toEqual(['title', 'startsAt', 'speaker'])
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
  } finally { await drop(api, pid) }
})

test('a reusable field group is built once and offered as a kind of field', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await page.goto(`/admin/p/${pid}/production/schema/person`)
    await page.getByTestId('add-more').click()
    await page.getByRole('menuitem', { name: /Reusable field group/ }).click()
    await expect(builder(page)).toContainText('Not saved yet')
    // A new group has no name yet: the builder opens on its Settings tab.
    await expect(builder(page).getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true')
    const type = page.getByTestId('type-settings')
    await type.getByLabel('Title').fill('Postal address')
    await expect(type.getByLabel('Name')).toHaveValue('postalAddress')
    await builder(page).getByRole('tab', { name: 'Fields' }).click()
    await add(page, 'text', 'text')
    const review = await save(page)
    await review.getByRole('button', { name: 'Save schema' }).click()
    await expect(page).toHaveURL(/schema\/postalAddress\?edit=1/)
    expect((await typeOf(api, pid, 'postalAddress')).type).toBe('object')
    // Used in a type: one click in the palette.
    await open(page, pid, 'person')
    await builder(page).getByRole('button', { name: 'Add field', exact: true }).click()
    const palette = page.getByTestId('field-palette')
    await expect(palette.getByRole('heading', { name: 'Reusable groups' })).toBeVisible()
    await palette.locator('button[data-kind="group:postalAddress"]').click()
    const again = await save(page)
    await again.getByRole('button', { name: 'Save schema' }).click()
    await expect(again).toBeHidden()
    expect((await typeOf(api, pid, 'person')).fields.at(-1)).toEqual({ name: 'postalAddress', title: 'Postal address', type: 'postalAddress' })
    // TES-866: SEO comes on its own tab; the plugin's inner types are not offered.
    await builder(page).getByRole('button', { name: 'Add field', exact: true }).click()
    for (const inner of ['seoJsonLd', 'seoSiteType', 'seoSitePage', 'seoSite']) await expect(palette.locator(`button[data-kind="group:${inner}"]`)).toHaveCount(0)
    await palette.locator('button[data-kind="group:seo"]').click()
    const seo = await save(page)
    await seo.getByRole('button', { name: 'Save schema' }).click()
    await expect(seo).toBeHidden()
    const person = await typeOf(api, pid, 'person')
    expect(person.groups).toEqual([{ name: 'content', title: 'Content' }, { name: 'seo', title: 'SEO' }])
    expect(person.fields.at(-1)).toEqual({ name: 'seo', title: 'SEO', type: 'seo', group: 'seo' })
  } finally { await drop(api, pid) }
})

test('a schema managed in code: the builder is read-only and says how to change the type', async ({ page }) => {
  await page.goto(studio('/schema/post'))
  await expect(page.getByTestId('edit-fields')).toContainText('Open in builder')
  await page.getByTestId('edit-fields').click()
  await expect(page).toHaveURL(/schema\/post\?edit=1/)
  const b = builder(page)
  await expect(b).toHaveAttribute('data-readonly', 'true')
  // The reason is one click away on the Read-only badge, with the takeover for admins; no banner takes a row.
  const badge = page.getByTestId('builder-readonly-badge')
  await expect(badge).toContainText('Read-only')
  await badge.click()
  const why = page.getByTestId('builder-readonly')
  await expect(why).toContainText('This schema is managed in code, so the builder is read-only.')
  await expect(why).toContainText('separe schema deploy')
  await expect(why.getByRole('button', { name: 'Edit in the Studio' })).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')
  await expect(why).toBeHidden()
  // Nothing that changes the type is offered.
  await expect(b.getByRole('button', { name: 'Add field', exact: true })).toHaveCount(0)
  await expect(b.getByRole('button', { name: /^Add field to/ })).toHaveCount(0)
  await expect(b.getByRole('button', { name: /^Move / })).toHaveCount(0)
  await expect(b.getByRole('button', { name: /^Actions for/ })).toHaveCount(0)
  await expect(page.getByTestId('builder-save')).toHaveCount(0)
  await expect(page.getByTestId('builder-undo')).toHaveCount(0)
  await expect(b.getByTestId('builder-field').first()).toBeVisible()
  // A field's settings are text, not inputs that look editable.
  await row(page, 'title').getByRole('button', { name: /Open settings$/ }).click()
  const panel = page.getByTestId('field-settings')
  await expect(panel).toHaveAttribute('data-readonly', 'true')
  await expect(panel).toContainText('Required')
  await expect(panel).toContainText('Largest or longest')
  await expect(panel.locator('input, textarea, select, [role=switch], [role=combobox], [role=checkbox]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  // So are the type's settings.
  await b.getByRole('tab', { name: 'Settings' }).click()
  const type = page.getByTestId('type-settings')
  await expect(type).toHaveAttribute('data-readonly', 'true')
  await expect(type.getByTestId('type-about')).toContainText('A news or blog article')
  // TES-686: the kind, read-only, with the option to set in code.
  await expect(type.getByTestId('type-kind-current')).toBeVisible()
  await expect(type.getByTestId('type-kind-code')).toContainText('managed in code')
  await expect(type.getByTestId('type-groups')).toContainText('15 fields')
  await expect(type.getByTestId('type-option-publishing')).toContainText('Published at')
  // TES-688: the authors and the corrections log, as values, with the option to set in code.
  await expect(type.getByTestId('type-option-publishing')).toContainText('Authors')
  await expect(type.getByTestId('type-option-publishing')).toContainText('Corrections and updates for readers')
  await expect(type.getByTestId('byline-in-code')).toContainText('options.byline')
  await expect(type.getByTestId('type-option-visibility-state')).toHaveText('Per document, public by default')
  await expect(type.locator('input, textarea, select, [role=switch], [role=combobox], [role=checkbox]')).toHaveCount(0)
  await expect(type.getByRole('button', { name: /Add|Remove|Include/ })).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  // The preview works.
  await b.getByRole('tab', { name: 'Preview' }).click()
  await expect(page.getByTestId('form-preview')).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

// ------------------------------------------------------------------------------------------------ TES-480 follow-ups

const GUIDE = {
  name: 'guide', type: 'document', title: 'Guide',
  fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'summary', type: 'text', title: 'Summary' },
    { name: 'cover', type: 'image', title: 'Cover' },
    { name: 'hero', type: 'object', title: 'Hero', fields: [{ name: 'kicker', type: 'string', title: 'Kicker' }] },
    { name: 'steps', type: 'array', title: 'Steps', of: [{ type: 'object', name: 'step', title: 'Step', fields: [{ name: 'heading', type: 'string', title: 'Heading' }] }] },
    { name: 'startsAt', type: 'datetime', title: 'Starts at' },
  ],
}
const SEO_GROUP = { name: 'seoFields', type: 'object', title: 'SEO fields', fields: [{ name: 'metaTitle', type: 'string', title: 'Meta title' }, { name: 'noIndex', type: 'boolean', title: 'Hide from search' }] }
const inList = (page: Page, parent: string) => row(page, parent).locator('[data-testid=builder-field]').evaluateAll((els) => els.map((e) => e.getAttribute('data-field')))
const topLevel = (page: Page) => builder(page).locator('[data-testid=builder-field]').evaluateAll((els) => els.filter((e) => !e.parentElement?.closest('[data-testid=builder-field]')).map((e) => e.getAttribute('data-field')))

/** The type's settings: the Settings tab (go back to the list with `toFields`). */
async function typeSettings(page: Page) {
  await builder(page).getByRole('tab', { name: 'Settings' }).click()
  const panel = page.getByTestId('type-settings')
  await expect(panel).toBeVisible()
  return panel
}
const toFields = async (page: Page) => { await builder(page).getByRole('tab', { name: 'Fields', exact: true }).click(); await expect(page.getByTestId('field-rows')).toBeVisible() }
/** A section of the Settings tab (every section is open). */
async function fold(panel: ReturnType<Page['getByTestId']>, id: string) {
  const section = panel.getByTestId(`type-option-${id}`)
  await section.scrollIntoViewIfNeeded()
  return section
}
async function choose(page: Page, scope: ReturnType<Page['getByTestId']>, label: string, option: string | RegExp) {
  await scope.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test('a field moves between lists: by drag, from the keyboard and from its menu', async ({ page, api }) => {
  test.setTimeout(90_000)
  const pid = await project(api, [GUIDE])
  try {
    await open(page, pid, 'guide')
    // The keyboard: Alt+→ puts Summary into the nearest group below it (none is above), Alt+← takes it out again.
    const main = (name: string) => row(page, name).last().locator('[data-row-main]').first()
    await main('summary').focus()
    await page.keyboard.press('Alt+ArrowRight')
    await expect.poll(() => inList(page, 'hero')).toEqual(['kicker', 'summary'])
    await expect(main('summary')).toBeFocused()
    await expect(builder(page).getByRole('status').filter({ hasText: 'moved into Hero' })).toHaveCount(1)
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => inList(page, 'hero')).toEqual(['summary', 'kicker'])
    await page.keyboard.press('Alt+ArrowLeft')
    await expect.poll(() => topLevel(page)).toEqual(['title', 'cover', 'hero', 'summary', 'steps', 'startsAt'])
    await expect(main('summary')).toBeFocused()
    // Back where it was saved: the field counts as saved again, and the draft has no changes.
    await page.keyboard.press('Alt+ArrowUp'); await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => topLevel(page)).toEqual(['title', 'summary', 'cover', 'hero', 'steps', 'startsAt'])
    await expect(row(page, 'summary')).not.toContainText('New')
    await expect(page.getByTestId('builder-dirty')).toHaveCount(0)

    // The menu says the same moves in words.
    await row(page, 'cover').getByRole('button', { name: 'Actions for Cover' }).click()
    await page.getByRole('menuitem', { name: /Move into Hero/ }).click()
    await expect.poll(() => inList(page, 'hero')).toEqual(['kicker', 'cover'])
    await row(page, 'cover').getByRole('button', { name: 'Actions for Cover' }).click()
    await page.getByRole('menuitem', { name: /Move out to the top level/ }).click()
    await expect.poll(() => topLevel(page)).toEqual(['title', 'summary', 'hero', 'cover', 'steps', 'startsAt'])
    // "Move to" lists every group: Summary goes into Hero and is a new field there.
    await row(page, 'summary').getByRole('button', { name: 'Actions for Summary' }).click()
    await page.getByRole('menuitem', { name: 'Hero', exact: true }).click()
    await expect.poll(() => inList(page, 'hero')).toEqual(['kicker', 'summary'])
    await expect(row(page, 'summary')).toContainText('New')

    // Drag with the pointer (desktop): Starts at goes into the Hero group, the group's Kicker out to the top level.
    if (!narrow(page)) {
      const drag = async (from: string, to: { name: string; dy?: number }) => {
        const handle = row(page, from).last().getByRole('button', { name: /^Move / }).first()
        const a = (await handle.boundingBox())!
        const target = row(page, to.name).last().locator('[data-row-main]').first()
        await target.scrollIntoViewIfNeeded()
        const b = (await target.boundingBox())!
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
        await page.mouse.down()
        await page.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2 + 8, { steps: 3 })
        await page.mouse.move(b.x + 40, b.y + b.height / 2 + (to.dy ?? 0), { steps: 16 })
        await page.mouse.move(b.x + 44, b.y + b.height / 2 + (to.dy ?? 0), { steps: 2 }) // one more move once the lists have settled
        await page.waitForTimeout(300)
        await page.mouse.up()
        await page.waitForTimeout(120) // the drag library ignores a click for 50 ms after a drop
      }
      // A synthetic pointer drag can miss its target once in a while on a busy machine: try a move up to three times.
      const dragUntil = async (from: string, to: { name: string }, done: () => Promise<boolean>) => {
        for (let i = 0; i < 3 && !(await done()); i++) { await drag(from, to); await page.waitForTimeout(200) }
      }
      await dragUntil('startsAt', { name: 'kicker' }, async () => (await inList(page, 'hero')).includes('startsAt'))
      await expect.poll(() => inList(page, 'hero')).toContain('startsAt')
      await expect(row(page, 'startsAt')).toContainText('New') // it is a new field of the group: values stay where they were
      await dragUntil('kicker', { name: 'cover' }, async () => (await topLevel(page)).includes('kicker')) // targets in the middle of the screen: near an edge the list scrolls under the pointer
      await expect.poll(() => topLevel(page)).toContain('kicker')
      await expect.poll(async () => (await inList(page, 'hero')).sort()).toEqual(['startsAt', 'summary'])
      // A reorder by drag inside one list keeps the field saved.
      await dragUntil('title', { name: 'cover' }, async () => (await topLevel(page)).indexOf('title') > 0)
      await expect.poll(async () => (await topLevel(page)).indexOf('title')).toBeGreaterThan(0)
      await expect(row(page, 'title')).not.toContainText('New')
    }
    expect(await overflowX(page)).toBeLessThanOrEqual(1)

    const review = await save(page)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    const t = await typeOf(api, pid, 'guide')
    const names = t.fields.map((f) => f.name)
    expect(names.slice().sort()).toEqual((narrow(page) ? ['cover', 'hero', 'startsAt', 'steps', 'title'] : ['cover', 'hero', 'kicker', 'steps', 'title']).sort())
    expect(t.fields.find((f) => f.name === 'hero')!.fields.map((f: { name: string }) => f.name).sort()).toEqual(narrow(page) ? ['kicker', 'summary'] : ['startsAt', 'summary'])
  } finally { await drop(api, pid) }
})

test('a saved field inside a group or a list item renames with its values; a reusable group says where it is used', async ({ page, api }) => {
  test.setTimeout(90_000)
  const pid = await project(api, [SEO_GROUP, { ...GUIDE, fields: [...GUIDE.fields, { name: 'seo', type: 'seoFields', title: 'SEO' }] }])
  try {
    const actions = [
      { actionType: 'sanity.action.document.create', publishedId: 'g1', attributes: { _type: 'guide', title: 'One', hero: { kicker: 'Hello' }, steps: [{ _key: 'a', _type: 'step', heading: 'First' }], seo: { metaTitle: 'One for search' } } },
      { actionType: 'sanity.action.document.create', publishedId: 'g2', attributes: { _type: 'guide', title: 'Two', hero: { kicker: 'Bye' } } },
    ]
    expect((await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions } })).status()).toBe(200)
    await open(page, pid, 'guide')

    // A field of a group (groups start folded).
    await expect(row(page, 'kicker')).toHaveCount(0)
    await unfold(page, 'hero')
    let panel = await settings(page, 'kicker')
    await expect(panel.getByLabel('Name', { exact: true })).toHaveAttribute('readonly', '')
    await panel.getByRole('button', { name: 'Rename' }).click()
    const rename = page.getByTestId('rename-dialog')
    await expect(rename).toContainText('hero.kicker')
    await rename.getByLabel('New name').fill('eyebrow')
    await expect(rename.getByTestId('rename-impact')).toContainText('2 documents will be updated')
    await rename.getByRole('button', { name: 'Rename field' }).click()
    await expect(rename).toBeHidden()
    await done(page)
    await expect(row(page, 'eyebrow')).toBeVisible()
    await expect(page.getByTestId('builder-dirty')).toHaveCount(0)
    await expect(page.getByTestId('builder-conflict')).toHaveCount(0) // our own rename is not "someone else"

    // A field of each list item.
    await unfold(page, 'steps')
    panel = await settings(page, 'heading')
    await panel.getByRole('button', { name: 'Rename' }).click()
    await expect(rename).toContainText('steps[step].heading')
    await rename.getByLabel('New name').fill('headline')
    await expect(rename.getByTestId('rename-impact')).toContainText('1 document will be updated')
    await rename.getByRole('button', { name: 'Rename field' }).click()
    await expect(rename).toBeHidden()
    await done(page)

    const docs = (await (await api.get(`/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: '*[_type == "guide"] | order(_id) { "eyebrow": hero.eyebrow, "kicker": hero.kicker, "steps": steps[]{ headline, heading } }', perspective: 'raw' })}`)).json()).result
    expect(docs).toEqual([{ eyebrow: 'Hello', kicker: null, steps: [{ headline: 'First', heading: null }] }, { eyebrow: 'Bye', kicker: null, steps: null }])
    const t = await typeOf(api, pid, 'guide')
    expect(t.fields.find((f) => f.name === 'hero')!.fields.map((f: { name: string }) => f.name)).toEqual(['eyebrow'])

    // The reusable group: the rename moves the values in every type that uses it, and says where.
    await builder(page).getByRole('button', { name: 'Back to the type' }).click()
    await open(page, pid, 'seoFields')
    panel = await settings(page, 'metaTitle')
    await panel.getByRole('button', { name: 'Rename' }).click()
    await rename.getByLabel('New name').fill('title')
    await expect(rename.getByTestId('rename-impact')).toContainText('1 document will be updated')
    await expect(rename.getByTestId('rename-sites')).toContainText('guide.seo.metaTitle')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await rename.getByRole('button', { name: 'Rename field' }).click()
    await expect(rename).toBeHidden()
    const seo = (await (await api.get(`/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: '*[_type == "guide" && title == "One"][0].seo.title', perspective: 'raw' })}`)).json()).result
    expect(seo).toBe('One for search')
  } finally { await drop(api, pid) }
})

test('type options in plain words: lists, sorting, dates, visibility, featured image, pages, nesting, shared fields', async ({ page, api }) => {
  test.setTimeout(120_000)
  const pid = await project(api, [SEO_GROUP, GUIDE])
  try {
    await open(page, pid, 'guide')
    let panel = await typeSettings(page)
    // A tab for the shared fields.
    await panel.getByLabel('New tab title').fill('Search')
    await panel.getByTestId('type-groups').getByRole('button', { name: 'Add' }).click()

    let s = await fold(panel, 'preview')
    await expect(panel.getByTestId('type-option-preview-state')).toHaveText('Automatic')
    await choose(page, s, 'Title', 'Title')
    await choose(page, s, 'Second line', 'Summary')
    await choose(page, s, 'Image', 'Cover')
    await expect(panel.getByTestId('type-option-preview-state')).toHaveText('Title · Summary')

    s = await fold(panel, 'orderings')
    await choose(page, s, 'Field of the new sort option', 'Starts at')
    await choose(page, s, 'Direction of the new sort option', 'Z to A')
    await s.getByRole('button', { name: 'Add' }).click()
    await expect(s.getByTestId('type-ordering')).toHaveCount(1)
    await s.getByLabel(/Sort option .*: title/).fill('Latest first')

    s = await fold(panel, 'publishing')
    await choose(page, s, 'Publish date', 'Starts at')
    await s.getByRole('button', { name: 'Add an “Updated at” field' }).click()
    await choose(page, s, 'Last update date', 'Updated at')
    await s.getByRole('switch', { name: 'Editors can schedule a publish' }).click()

    s = await fold(panel, 'visibility')
    await s.getByRole('switch', { name: 'Private', exact: true }).click()
    await s.getByRole('switch', { name: 'Each document can be public or private' }).click()
    await expect(panel.getByTestId('type-option-visibility-state')).toHaveText('Per document, private by default')

    s = await fold(panel, 'featured')
    await choose(page, s, 'Featured image', 'The field Cover')
    await s.getByRole('switch', { name: 'Required' }).click()

    // TES-686: pages and nesting are the type's kind: a Notion-style page (icon, cover, pages nest), set in Kind.
    s = await fold(panel, 'pages')
    await expect(s.getByTestId('editor-mode').getByRole('radio', { name: /^Form/ })).toBeChecked() // the Editor layout: Form or Article
    s = await fold(panel, 'kind')
    await s.getByText('Notion-style page', { exact: true }).click()
    s = await fold(panel, 'pages')
    await s.getByRole('switch', { name: 'Cover image' }).click()

    s = await fold(panel, 'tree')
    await expect(s.getByRole('switch', { name: 'Documents nest under each other' })).toBeChecked()
    await s.getByLabel('Levels').fill('3')

    s = await fold(panel, 'translation')
    await choose(page, s, 'How languages are kept', 'One document per language')

    s = await fold(panel, 'include')
    await choose(page, s, 'Reusable group to include', 'SEO fields')
    await s.getByRole('button', { name: 'Include' }).click()
    // TES-859: a checkbox per tab (the fields may show on several).
    await s.getByRole('group', { name: 'Tabs for the fields of SEO fields' }).getByRole('checkbox', { name: 'Search' }).check()
    await expect(panel.getByTestId('type-option-include-state')).toHaveText('SEO fields')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await toFields(page)

    // The included group's fields are listed in their tab, locked.
    const included = builder(page).locator('[data-testid=builder-tab][data-tab=search]').getByTestId('builder-included')
    await expect(included).toContainText('SEO fields')
    await expect(included.getByTestId('included-field')).toHaveCount(2)
    // The preview shows them as fields of the type, in their tab.
    await builder(page).getByRole('tab', { name: 'Preview' }).click()
    await expect(page.getByTestId('form-preview')).toBeVisible()
    await builder(page).getByRole('tab', { name: 'Fields', exact: true }).click()

    const review = await save(page)
    await expect(review).toContainText('guide.metaTitle')
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    const t = await typeOf(api, pid, 'guide')
    expect(t.preview).toEqual({ select: { title: 'title', subtitle: 'summary', media: 'cover' } })
    expect(t.orderings).toEqual([{ name: 'startsAtNewestOrLargestFirst', title: 'Latest first', by: [{ field: 'startsAt', direction: 'desc' }] }])
    expect(t.options).toEqual({ dates: { published: 'startsAt', updated: 'updatedAt' }, schedule: false })
    expect(t.visibility).toBe('private')
    expect(t.perDocumentVisibility).toBe(true)
    expect(t.featuredImage).toEqual({ field: 'cover', required: true })
    expect(t.editor).toEqual({ mode: 'document', icon: true })
    expect(t.tree).toEqual({ maxDepth: 3 })
    expect(t.i18n).toBe('document')
    expect(t.include).toEqual([{ type: 'seoFields', group: 'search' }])
    expect(t.fields.map((f) => f.name)).toEqual(['title', 'summary', 'cover', 'hero', 'steps', 'startsAt', 'updatedAt'])
    // The resolved type carries the group's fields as its own.
    const resolved = (await (await api.get(`/v1/projects/${pid}/schema/types/guide`)).json()).type
    expect(resolved.fields.map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(['metaTitle', 'noIndex', 'icon', 'parent']))

    // A problem in an option is said in words: the featured image field is removed.
    await row(page, 'cover').getByRole('button', { name: 'Actions for Cover' }).click()
    await page.getByRole('menuitem', { name: 'Remove' }).click()
    await page.getByTestId('remove-dialog').getByRole('button', { name: 'Remove field' }).click()
    await page.getByTestId('builder-save').click()
    await expect(page.getByTestId('builder-issues')).toContainText('The featured image is "cover", which is not a field of this type')
  } finally { await drop(api, pid) }
})

test('TES-688: Authors under Publishing: Automatic names its field, a byline field is added, a reference is picked', async ({ page, api }) => {
  const STORY = { name: 'story', type: 'document', title: 'Story', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'editor', type: 'reference', title: 'Editor', to: [{ type: 'person' }] }] }
  const pid = await project(api, [PERSON, STORY])
  try {
    await open(page, pid, 'story')
    const panel = await typeSettings(page)
    const s = await fold(panel, 'publishing')
    const auto = s.getByTestId('byline-automatic')
    // A reference named "editor" is not found automatically: no field holds the authors yet.
    await expect(auto).toContainText('Automatic: no field holds the authors')
    await s.getByRole('button', { name: 'Add a “Byline” field' }).click()
    await expect(auto).toContainText('Automatic: Byline (the first byline field)')
    await expect(s.getByRole('button', { name: 'Add a “Byline” field' })).toHaveCount(0)
    await choose(page, s, 'Authors', 'Editor (relation)')
    await expect(auto).toContainText('read the people from this field')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    const review = await save(page)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    const t = await typeOf(api, pid, 'story')
    expect(t.options).toEqual({ byline: 'editor' })
    expect(t.fields.find((f) => f.name === 'byline')).toMatchObject({ type: 'byline', to: [{ type: 'person' }] })
  } finally { await drop(api, pid) }
})

test('the kind: shown with the wizard\'s titles, changed like any schema change, with the impact in the review', async ({ page, api }) => {
  const pid = await project(api)
  try {
    // Two people exist: a collection becomes one per site.
    for (const name of ['Ada', 'Grace']) {
      const r = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: uid('person-'), attributes: { _type: 'person', name } }] } })
      expect(r.ok(), await r.text()).toBe(true)
    }
    await open(page, pid, 'person')
    const panel = await typeSettings(page)
    const kind = await fold(panel, 'kind')
    await expect(panel.getByTestId('type-option-kind-state')).toHaveText('Collection')
    await expect(kind.getByRole('radio', { name: /Collection/ })).toBeChecked()
    // A website form is another kind of type: not available, with the reason.
    await expect(kind.getByRole('radio', { name: /Website form/ })).toBeDisabled()
    await expect(kind.locator('[data-kind=form]')).toContainText('Add one as a new type')
    // Nesting is the kind for a form of fields: the Nesting section links to Kind instead of a second switch.
    await expect((await fold(panel, 'tree')).getByTestId('tree-by-kind')).toContainText('No: a collection')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)

    await kind.getByText('One per site', { exact: true }).click()
    await expect(panel.getByTestId('type-option-kind-state')).toHaveText('One per site')
    await expect(kind.getByTestId('type-kind-changed')).toContainText('Collection becomes One per site when you save')
    // The server's dry run: a breaking change, the documents of the type, the same confirmation as other breaking changes.
    const review = await save(page)
    await expect(review).toContainText('singleton enabled')
    await expect(review.getByTestId('schema-review-warning')).toBeVisible()
    await expect(review.getByRole('table', { name: 'Impact on existing documents' })).toContainText('person')
    await expect(review.getByRole('table', { name: 'Impact on existing documents' })).toContainText('2')
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    expect((await typeOf(api, pid, 'person')).singleton).toBe(true)

    // Back to a collection: the kind section changes it again.
    await fold(panel, 'kind')
    await kind.getByText('Collection', { exact: true }).click()
    await save(page).then((r) => r.getByRole('button', { name: /^Save/ }).click())
    await expect.poll(async () => (await typeOf(api, pid, 'person')).singleton).toBeUndefined()
  } finally { await drop(api, pid) }
})

test('options of a field type come from its optionsSchema: a generated form', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await open(page, pid, 'person')
    await add(page, 'colour', 'color')
    let panel = await settings(page, 'colour')
    const options = panel.getByTestId('generated-options')
    await expect(options).toHaveAttribute('data-type', 'color')
    await options.getByRole('switch', { name: 'Allow transparency' }).click()
    await done(page)
    await add(page, 'code', 'code')
    panel = await settings(page, 'code')
    await panel.getByTestId('generated-options').getByLabel(/Languages/).fill('ts\nbash')
    await panel.getByTestId('generated-options').getByRole('switch', { name: /filename/i }).click()
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await done(page)
    const review = await save(page)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    const by = Object.fromEntries((await typeOf(api, pid, 'person')).fields.map((f) => [f.name, f]))
    expect(by.colour.options).toEqual({ alpha: true })
    expect(by.code.options).toEqual({ languages: ['ts', 'bash'], withFilename: true })
  } finally { await drop(api, pid) }
})

test('TES-730: a new order alone saves; long kind titles wrap in the palette; a long text has no list layout', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await open(page, pid, 'person')
    // A long text has no list of options, so no list layout or radio direction.
    const panel = await settings(page, 'bio')
    await expect(panel.getByText('List layout')).toHaveCount(0)
    await expect(panel.getByText('Radio direction')).toHaveCount(0)
    await done(page)
    // The palette shows a long title whole: it wraps instead of ending in an ellipsis.
    await builder(page).getByRole('button', { name: 'Add field', exact: true }).click()
    const palette = page.getByTestId('field-palette')
    await palette.getByRole('textbox', { name: 'Search field kinds' }).fill('byline')
    const title = palette.locator('button[data-kind=byline]').getByText('Byline: several people with roles', { exact: true })
    expect(await title.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(palette).toBeHidden()
    // Only a new order: the review lists it and Save stores it.
    await row(page, 'role').getByRole('button', { name: 'Actions for Role' }).click()
    await page.getByRole('menuitem', { name: 'Move up' }).click()
    const review = await save(page)
    await expect(review).toContainText('fields reordered')
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    expect((await typeOf(api, pid, 'person')).fields.map((f) => f.name)).toEqual(['name', 'role', 'bio'])
  } finally { await drop(api, pid) }
})

/** No title or API name in the list is cut: each fits its box (it wraps) and stays inside the window. */
async function nothingCut(scope: Locator) {
  const cut = await scope.locator('[data-testid=field-title], [data-testid=field-name]').evaluateAll((els) => els
    .filter((e) => (e as HTMLElement).offsetParent !== null)
    .filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > window.innerWidth + 1)
    .map((e) => e.textContent))
  expect(cut).toEqual([])
}

test('TES-754: titles and API names are never cut, in the builder and in the Add document type wizard', async ({ page, api }) => {
  const LONG_TITLE = 'A very long field label that explains in many words what the editor should type into this field'
  const LONG_NAME = 'aVeryLongFieldNameThatNeverEndsAndKeepsGoingForTheSakeOfTesting'
  const pid = await project(api, [{ ...PERSON, fields: [
    ...PERSON.fields,
    { name: LONG_NAME, type: 'string', title: LONG_TITLE, validation: { required: true }, hidden: true, readOnly: true },
    { name: 'frequentlyAskedQuestions', type: 'array', title: 'Frequently asked questions and their answers', of: [{ type: 'object', name: 'questionAndAnswerPair', title: 'Question and answer pair', fields: [{ name: 'question', type: 'string', title: 'Question' }, { name: 'answerInPlainWords', type: 'text', title: 'Answer in plain words for every reader' }] }, { type: 'object', name: 'callout', title: 'Callout', fields: [{ name: 'text', type: 'string', title: 'Text' }, { name: 'link', type: 'url', title: 'Link' }] }] },
  ] }])
  try {
    await open(page, pid, 'person')
    const long = row(page, LONG_NAME)
    // The title on the first line, the API name under it, both whole; the flags wrap instead of squeezing.
    await expect(long.getByTestId('field-title').first()).toHaveText(LONG_TITLE)
    await expect(long.getByTestId('field-name').first()).toHaveText(LONG_NAME)
    const [t, n] = [await long.getByTestId('field-title').first().boundingBox(), await long.getByTestId('field-name').first().boundingBox()]
    expect(n!.y).toBeGreaterThanOrEqual(t!.y + t!.height - 1)
    await expect(long.getByTestId('field-flags')).toContainText('Required')
    await expect(long.getByTestId('field-flags')).toContainText('Read-only')
    await expect(long.getByTestId('field-kind')).toHaveText('Text')
    await builder(page).getByRole('button', { name: 'Expand all' }).click()
    await expect(row(page, 'frequentlyAskedQuestions').locator('[data-member=questionAndAnswerPair]')).toBeVisible()
    await expect(row(page, 'answerInPlainWords')).toBeVisible()
    await nothingCut(builder(page))
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    // The filter (it shows from nine fields) and the keyboard work on the new rows.
    await page.getByTestId('field-filter').fill('plain words')
    await expect(row(page, 'answerInPlainWords')).toBeVisible()
    await nothingCut(builder(page))
    await builder(page).getByRole('button', { name: 'Clear the filter' }).click()
    await row(page, 'role').locator('[data-row-main]').focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(row(page, 'role').locator('[data-row-main]')).toBeFocused()
    expect(await builder(page).locator('[data-list=root] > [data-testid=builder-field]').evaluateAll((els) => els.map((e) => e.getAttribute('data-field'))))
      .toEqual(['name', 'role', 'bio', LONG_NAME, 'frequentlyAskedQuestions'])

    // The wizard's Fields step is the same list: a long kind title is one short word (the whole title is its tooltip).
    await page.goto(`/admin/p/${pid}/production/schema`)
    await page.getByTestId('add-type').click()
    const wizard = page.getByTestId('new-type-wizard')
    await wizard.getByLabel('Title').fill('Meeting notes')
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByText('Collection', { exact: true }).click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByRole('button', { name: 'Add field', exact: true }).click()
    const palette = page.getByTestId('field-palette')
    await palette.getByRole('textbox', { name: 'Search field kinds' }).fill('byline')
    await expect(palette.locator('button[data-kind]').first()).toHaveAttribute('data-kind', 'byline')
    await page.keyboard.press('Enter')
    await expect(palette).toBeHidden()
    const byline = wizard.locator('[data-testid=builder-field][data-kind=byline]')
    await expect(byline.getByTestId('field-kind')).toHaveText('Byline')
    await expect(byline.getByTestId('field-kind')).toHaveAttribute('title', 'Byline: several people with roles')
    await expect(byline.getByTestId('field-title')).toHaveText('Byline: several people with roles')
    await nothingCut(wizard)
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
  } finally { await drop(api, pid) }
})

test('a new taxonomy that a custom Content structure does not open can be added to it from the builder', async ({ page, api }) => {
  const pid = await project(api)
  try {
    const structure = { items: [{ kind: 'type', type: 'person', title: 'People' }] }
    const put = await api.put(`/v1/projects/${pid}/structure`, { data: { structure } })
    expect(put.status(), await put.text()).toBe(200)
    await page.goto(`/admin/p/${pid}/production/schema/person`)
    await page.getByTestId('add-more').click()
    await page.getByRole('menuitem', { name: /Taxonomy/ }).click()
    const dialog = page.getByTestId('new-taxonomy')
    await dialog.getByLabel('Title').fill('Topic')
    await dialog.getByRole('button', { name: 'Create taxonomy' }).click()
    await expect(dialog).toBeHidden()
    await page.getByTestId('edit-fields').click()
    const notice = page.getByTestId('builder-structure')
    await expect(notice).toContainText('Topic is not in Content yet')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await notice.getByRole('button', { name: 'Add to Content' }).click()
    await expect(notice).toHaveCount(0)
    const now = (await (await api.get(`/v1/projects/${pid}/structure`)).json()).structure
    expect(now.items.map((i: { type?: string }) => i.type)).toEqual(['person', 'topic'])
    // A type the structure already opens has no notice.
    await builder(page).getByRole('button', { name: 'Back to the type' }).click()
    await open(page, pid, 'person')
    await expect(page.getByTestId('type-builder')).toBeVisible()
    await expect(page.getByTestId('builder-structure')).toHaveCount(0)
  } finally { await drop(api, pid) }
})

test('the saved type changed under an open draft: a warning, then merge keeps both sides', async ({ page, api }) => {
  test.setTimeout(90_000)
  const pid = await project(api)
  try {
    await open(page, pid, 'person')
    await add(page, 'email', 'email')
    const panel = await settings(page, 'bio')
    await panel.getByLabel('Title').fill('Biography')
    await done(page)
    await expect(page.getByTestId('builder-dirty')).toBeVisible()

    // Someone else (an agent over the API) changes the same type: a new field, and another title for Bio.
    const theirs = { ...PERSON, fields: [PERSON.fields[0], { ...PERSON.fields[1], title: 'About' }, PERSON.fields[2], { name: 'phone', type: 'string', title: 'Phone' }] }
    expect((await api.put(`/v1/projects/${pid}/schema/types/person`, { data: theirs })).status()).toBe(200)

    // Saving now is refused by the server (ifVersion), and the builder says what happened.
    await page.getByTestId('builder-save').click()
    const notice = page.getByTestId('builder-conflict')
    await expect(notice).toContainText('This type was changed while you were editing')
    await expect(page.getByRole('dialog', { name: 'Review schema changes' })).toHaveCount(0)
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    expect((await typeOf(api, pid, 'person')).fields.map((f) => f.name)).toEqual(['name', 'bio', 'role', 'phone'])

    await page.getByTestId('builder-merge').click()
    await expect(notice).toHaveCount(0)
    await expect(page.getByTestId('builder-merged')).toContainText('the field bio')
    await expect(row(page, 'phone')).toBeVisible() // theirs
    await expect(row(page, 'email')).toBeVisible() // mine
    await expect(row(page, 'email')).toContainText('New')
    await expect(row(page, 'phone')).not.toContainText('New')
    const review = await save(page)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    const t = await typeOf(api, pid, 'person')
    expect(t.fields.map((f) => [f.name, f.title])).toEqual([['name', 'Name'], ['bio', 'Biography'], ['role', 'Role'], ['email', 'Email'], ['phone', 'Phone']]) // mine after the field it followed, then theirs

    // Reload instead: my change is dropped, theirs is shown.
    await add(page, 'website', 'url')
    expect((await api.put(`/v1/projects/${pid}/schema/types/person`, { data: { ...t, description: 'Changed again' } })).status()).toBe(200)
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))) // the builder reads the schema again when the window gets the focus
    await expect(notice).toBeVisible()
    await notice.getByRole('button', { name: 'Reload' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reload' }).click()
    await expect(notice).toHaveCount(0)
    await expect(row(page, 'url')).toHaveCount(0)
    await expect(page.getByTestId('builder-dirty')).toHaveCount(0)
  } finally { await drop(api, pid) }
})

// ------------------------------------------------------------------------------------------- layout

const ARTICLE = {
  name: 'article', type: 'document', title: 'Article',
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  fieldsets: [{ name: 'dates', title: 'Dates' }],
  fields: [
    { name: 'title', type: 'string', title: 'Title', group: 'content', validation: { required: true } },
    { name: 'publishedAt', type: 'datetime', title: 'Published at', group: 'content', fieldset: 'dates' },
    { name: 'body', type: 'array', title: 'Body', group: 'content', of: [
      { type: 'block' },
      { type: 'object', name: 'pullQuote', fields: [{ name: 'quote', type: 'text', title: 'Quote' }] },
      { type: 'object', name: 'callout', title: 'Call-out box', fields: [{ name: 'text', type: 'string', title: 'Text' }] },
    ] },
    { name: 'updatedAt', type: 'datetime', title: 'Updated at', group: 'content', fieldset: 'dates' },
    { name: 'metaTitle', type: 'string', title: 'Meta title', group: 'seo' },
    { name: 'notes', type: 'text', title: 'Notes', hidden: true },
  ],
}
const tabOf = (page: Page, name: string) => builder(page).locator(`[data-testid=builder-tab][data-tab="${name}"]`)
const namesIn = (scope: ReturnType<Page['locator']>) => scope.locator('[data-testid=builder-field]').evaluateAll((els) => els.map((e) => e.getAttribute('data-field')))
const mainOf = (page: Page, name: string) => row(page, name).locator('[data-row-main]').first()

test('layout: one header; fields grouped by tab; list items folded, with names for people; the filter', async ({ page }) => {
  await page.goto(studio('/schema/post?edit=1'))
  const b = builder(page)
  await expect(b).toBeVisible()
  // One header: the Schema page header and the owner banner give their rows to the builder.
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  await expect(page.getByRole('heading', { level: 1, name: 'Blog post' })).toBeVisible()
  await expect(page.getByTestId('schema-owner')).toHaveCount(0)
  await expect(page.getByTestId('add-type')).toHaveCount(0)
  const header = page.getByTestId('builder-header')
  for (const t of ['Fields', 'Settings', 'Preview', 'Code']) await expect(header.getByRole('tab', { name: t, exact: true })).toBeVisible()
  await expect(header.getByRole('tab', { name: 'Fields', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(header.getByTestId('builder-readonly-badge')).toBeVisible()
  if (!narrow(page)) {
    await expect(header.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Schema')
    await expect(header).toContainText('post')
    await expect(header.getByTestId('builder-what')).toHaveText('Document type · 16 fields')
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(64)
    // No field is selected: no panel, the list has the width.
    await expect(page.getByTestId('field-panel')).toHaveCount(0)
    expect((await page.getByTestId('field-rows').boundingBox())!.width).toBeGreaterThan(900)
  }

  // A header per tab instead of a chip on every field.
  const content = tabOf(page, 'content')
  await expect(content.getByRole('heading', { name: 'Content', exact: true })).toBeVisible()
  await expect(content).toContainText('15 fields')
  await expect(content.getByTestId('builder-field')).toHaveCount(15)
  await expect(tabOf(page, 'seo').getByRole('heading', { name: 'SEO', exact: true })).toBeVisible()
  expect(await namesIn(tabOf(page, 'seo'))).toEqual(['seo'])
  await expect(b.getByText(/Tab:/)).toHaveCount(0)
  await expect(row(page, 'title').getByTestId('field-kind')).toHaveText('Text')
  await expect(row(page, 'title').getByTestId('field-flags')).toContainText('Required')
  await expect(row(page, 'excerpt').getByTestId('field-flags')).not.toContainText('Required')

  // A list of items is one row until it is unfolded; each kind of item has a name for people and unfolds on its own.
  const body = row(page, 'body')
  await expect(body.getByTestId('field-kind').first()).toContainText('12 kinds of item')
  await expect(body.locator('[data-member]')).toHaveCount(0)
  await unfold(page, 'body')
  await expect(body.locator('[data-member]')).toHaveCount(12)
  const inline = body.locator('[data-member=inlineImage]')
  await expect(inline).toContainText('Inline image')
  await expect(body.locator('[data-member=block]')).toContainText('Text')
  await expect(inline.getByTestId('builder-field')).toHaveCount(0)
  await inline.getByRole('button', { name: 'Show the fields of Inline image' }).click()
  await expect(inline.getByTestId('builder-field')).toHaveCount(2)
  await inline.getByRole('button', { name: 'Hide the fields of Inline image' }).click()
  await expect(inline.getByTestId('builder-field')).toHaveCount(0)
  await b.getByRole('button', { name: 'Expand all' }).click()
  await expect(inline.getByTestId('builder-field')).toHaveCount(2)
  await b.getByRole('button', { name: 'Collapse all' }).click()
  await expect(body.locator('[data-member]')).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  // The filter: by title, name or kind; what holds a match unfolds; a miss says so.
  const filter = page.getByTestId('field-filter')
  await filter.fill('slug')
  expect(await namesIn(b)).toEqual(['slug'])
  await expect(b.getByTestId('builder-tab')).toHaveCount(1)
  await filter.fill('inline')
  await expect(body.locator('[data-member]')).toHaveCount(1)
  await expect(body.locator('[data-member=inlineImage]')).toBeVisible()
  await filter.fill('no such field')
  await expect(page.getByTestId('builder-no-match')).toContainText('No field matches')
  await b.getByRole('button', { name: 'Clear the filter' }).click()
  await expect(b.getByTestId('builder-field')).toHaveCount(16)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('layout: the field panel opens and closes from the keyboard; Settings has an index; Code shows the type', async ({ page }) => {
  await page.goto(studio('/schema/post?edit=1'))
  const b = builder(page)
  await expect(b.getByTestId('builder-field').first()).toBeVisible()
  // The arrow keys walk the rows; Enter opens the field; Escape closes it and the focus is back on the row.
  await mainOf(page, 'title').focus()
  await page.keyboard.press('ArrowDown')
  await expect(mainOf(page, 'slug')).toBeFocused()
  await page.keyboard.press('End')
  await expect(mainOf(page, 'seo')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(mainOf(page, 'title')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const panel = page.getByTestId('field-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByTestId('field-settings-title')).toHaveText('Slug')
  await expect(row(page, 'slug')).toHaveAttribute('data-selected', 'true')
  await expect(mainOf(page, 'slug')).toHaveAttribute('aria-pressed', 'true')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  if (narrow(page)) {
    // A sheet over the whole screen.
    const box = (await panel.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 1)
  } else await expect(page.getByRole('complementary', { name: 'Field settings' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(b.locator('[data-testid=builder-field][data-selected]')).toHaveCount(0)
  await expect(mainOf(page, 'slug')).toBeFocused()
  if (!narrow(page)) {
    // Another field replaces the first in the panel; the panel's own button closes it.
    await mainOf(page, 'author').click()
    await expect(panel.getByTestId('field-settings-title')).toHaveText('Byline')
    await mainOf(page, 'tags').click()
    await expect(panel.getByTestId('field-settings-title')).toHaveText('Tags')
    await panel.getByRole('button', { name: 'Close the field settings' }).click()
    await expect(panel).toHaveCount(0)
  }

  // Settings: every section on one page, with sentence-case headings and an index on wide screens.
  await b.getByRole('tab', { name: 'Settings' }).click()
  const type = page.getByTestId('type-settings')
  const sections = ['Kind', 'About', 'Tabs', 'Fieldsets', 'In lists', 'Sorting', 'Publishing', 'Who can read it', 'Websites', 'Featured image', 'Editor layout', 'Comments', 'Nesting', 'Translation', 'Shared fields']
  expect(await type.getByRole('heading', { level: 3 }).allTextContents()).toEqual(sections)
  await expect(type.getByTestId('type-option-publishing-state')).toHaveText('Publish date · Update date · Planned date')
  const index = page.getByTestId('type-settings-index')
  if (narrow(page)) await expect(index).toBeHidden()
  else {
    expect(await index.getByRole('button').allTextContents()).toEqual(sections)
    const nesting = type.getByRole('heading', { name: 'Nesting', exact: true })
    await expect(nesting).not.toBeInViewport()
    await index.getByRole('button', { name: 'Nesting' }).click()
    await expect(nesting).toBeInViewport()
    await expect(nesting).toBeFocused()
  }
  // One scroll area: the page itself never scrolls sideways or as a second column.
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  await b.getByRole('tab', { name: 'Code' }).click()
  const code = page.getByTestId('type-code')
  await expect(code).toContainText('defineType({')
  await expect(code).toContainText("name: 'post'")
  await expect(code).toContainText("defineField({ name: 'title'")
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  // Back leaves the builder: the Schema header is there again.
  await b.getByRole('button', { name: 'Back to the type' }).click()
  await expect(page.getByRole('heading', { name: 'Schema', level: 1 })).toBeVisible()
  await expect(page.getByTestId('type-view')).toBeVisible()
})

test('layout: tabs and fieldsets group the list; a field joins a tab; the bar counts the staged changes', async ({ page, api }) => {
  test.setTimeout(90_000)
  const pid = await project(api, [ARTICLE])
  try {
    await open(page, pid, 'article')
    // Content: Title, the Dates fieldset (gathered at its first field), Body. SEO. Then the field without a tab.
    expect(await namesIn(tabOf(page, 'content'))).toEqual(['title', 'publishedAt', 'updatedAt', 'body'])
    const dates = tabOf(page, 'content').getByRole('group', { name: 'Fieldset: Dates' })
    expect(await namesIn(dates)).toEqual(['publishedAt', 'updatedAt'])
    expect(await namesIn(tabOf(page, 'seo'))).toEqual(['metaTitle'])
    await expect(tabOf(page, '').getByRole('heading', { name: 'No tab' })).toBeVisible()
    expect(await namesIn(tabOf(page, ''))).toEqual(['notes'])
    await expect(row(page, 'notes').getByTestId('field-flags')).toContainText('Hidden')
    // Kinds of item: the title, else the name in words.
    await unfold(page, 'body')
    const body = row(page, 'body')
    await expect(body.locator('[data-member=block]')).toContainText('Text')
    await expect(body.locator('[data-member=pullQuote]')).toContainText('Pull quote')
    await expect(body.locator('[data-member=callout]')).toContainText('Call-out box')
    await clean(page)

    // A field added from a tab's header joins that tab.
    await tabOf(page, 'seo').getByRole('button', { name: 'Add field to the tab SEO' }).click()
    const palette = page.getByTestId('field-palette')
    await palette.getByRole('textbox', { name: 'Search field kinds' }).fill('text')
    await expect(palette.locator('button[data-kind]').first()).toHaveAttribute('data-kind', 'text')
    await page.keyboard.press('Enter')
    await expect(palette).toBeHidden()
    expect(await namesIn(tabOf(page, 'seo'))).toEqual(['metaTitle', 'text'])
    const staged = page.getByTestId('builder-dirty')
    await expect(staged).toHaveText('1 unsaved change')
    if (!narrow(page)) {
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('field-panel')).toHaveCount(0)
      await expect(mainOf(page, 'text')).toBeFocused() // the closed panel gives the focus back to its row
    }
    // Alt+↑ moves a field among the fields of its fieldset.
    await mainOf(page, 'updatedAt').focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => namesIn(dates)).toEqual(['updatedAt', 'publishedAt'])
    await expect(mainOf(page, 'updatedAt')).toBeFocused()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(builder(page).getByRole('status').filter({ hasText: 'Updated at is first already' })).toHaveCount(1)
    await expect(staged).toHaveText('2 unsaved changes')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)

    // Discard goes back to the saved type; Undo brings the changes back.
    await page.getByTestId('builder-discard').click()
    await clean(page)
    expect(await namesIn(tabOf(page, 'seo'))).toEqual(['metaTitle'])
    await page.getByTestId('builder-undo').click()
    await expect(staged).toHaveText('2 unsaved changes')
    expect(await namesIn(tabOf(page, 'seo'))).toEqual(['metaTitle', 'text'])

    // Dragged under another tab (desktop), a field joins it.
    if (!narrow(page)) {
      const drag = async (from: string, to: string) => {
        const a = (await row(page, from).getByRole('button', { name: /^Move / }).first().boundingBox())!
        const target = mainOf(page, to)
        await target.scrollIntoViewIfNeeded()
        const t = (await target.boundingBox())!
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
        await page.mouse.down()
        await page.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2 - 8, { steps: 3 })
        await page.mouse.move(t.x + 40, t.y + t.height / 2, { steps: 16 })
        await page.mouse.move(t.x + 44, t.y + t.height / 2, { steps: 2 })
        await page.waitForTimeout(300)
        await page.mouse.up()
        await page.waitForTimeout(120)
      }
      const inContent = async () => (await namesIn(tabOf(page, 'content'))).includes('metaTitle')
      for (let i = 0; i < 3 && !(await inContent()); i++) { await drag('metaTitle', 'title'); await page.waitForTimeout(200) }
      await expect.poll(inContent).toBe(true)
      expect(await namesIn(tabOf(page, 'seo'))).toEqual(['text'])
      await expect(row(page, 'metaTitle')).not.toContainText('New') // the same field of the type, in another tab
      await expect(staged).toHaveText('3 unsaved changes')
    }

    const review = await save(page)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    await clean(page)
    const t = await typeOf(api, pid, 'article')
    const by = Object.fromEntries(t.fields.map((f) => [f.name, f]))
    expect(Object.keys(by).sort()).toEqual(['body', 'metaTitle', 'notes', 'publishedAt', 'text', 'title', 'updatedAt'])
    expect(by.text).toMatchObject({ type: 'string', group: 'seo' })
    expect(by.metaTitle.group).toBe(narrow(page) ? 'seo' : 'content')
    const names = t.fields.map((f) => f.name)
    expect(names.indexOf('updatedAt')).toBeLessThan(names.indexOf('publishedAt'))
    expect(by.updatedAt).toMatchObject({ group: 'content', fieldset: 'dates' })
    // The list follows the saved type.
    expect(await namesIn(tabOf(page, 'seo'))).toEqual(narrow(page) ? ['metaTitle', 'text'] : ['text'])
  } finally { await drop(api, pid) }
})

test('0.93 (TES-482): the page body switches: mention pages, mention people, synced blocks and the types of the originals', async ({ page, api }) => {
  test.setTimeout(90_000)
  const SNIPPET = { name: 'snippet', type: 'document', title: 'Snippet', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] }] }
  const NOTE = { name: 'note', type: 'document', title: 'Note', editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] }] }
  const pid = await project(api, [NOTE, SNIPPET])
  try {
    await open(page, pid, 'note')
    const panel = await typeSettings(page)
    const s = await fold(panel, 'pages')
    // A page: people by default, documents and synced blocks off.
    await expect(s.getByRole('switch', { name: 'Mention people' })).toHaveAttribute('aria-checked', 'true')
    await expect(s.getByRole('switch', { name: 'Mention pages' })).toHaveAttribute('aria-checked', 'false')
    await s.getByRole('switch', { name: 'Mention pages' }).click()
    await s.getByRole('switch', { name: 'Mention people' }).click()
    await expect(s.getByText(/Pages of: Note, Snippet/)).toBeVisible()
    // Synced blocks: the first other type with rich text is picked; the last one cannot be unticked.
    await s.getByRole('switch', { name: 'Synced blocks' }).click()
    const originals = s.getByTestId('synced-originals')
    await expect(originals.getByRole('checkbox', { name: 'Snippet' })).toBeChecked()
    await expect(originals.getByRole('checkbox', { name: 'Snippet' })).toBeDisabled()
    await originals.getByRole('checkbox', { name: 'Note (this type)' }).click()
    await expect(originals.getByRole('checkbox', { name: 'Snippet' })).toBeEnabled()
    await originals.getByRole('checkbox', { name: 'Snippet' }).focus()
    await page.keyboard.press('Space')
    await expect(originals.getByRole('checkbox', { name: 'Snippet' })).not.toBeChecked()
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await toFields(page)
    const review = await save(page)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(review).toBeHidden()
    const t = await typeOf(api, pid, 'note')
    expect(t.editor).toEqual({ mode: 'document', mentions: { to: [{ type: 'note' }, { type: 'snippet' }], people: false } })
    expect(t.fields.find((f) => f.name === 'body').of).toEqual([{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'note' }] }])
  } finally { await drop(api, pid) }
})
