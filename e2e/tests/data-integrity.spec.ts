// TES-514: data integrity in the Studio, desktop and 375 px. Each test has its own project with a live schema: content
// is written under one schema, then the schema changes (a field removed, a type changed, an option and a list item
// type gone), which leaves stray data in the documents.
//  - editor: the "Unknown fields" panel with the stored values, Move to field…, Remove, Remove all (with its preview),
//    and "Invalid value" with Reset value in the field and in the panel; every action is an edit of the draft;
//  - Schema: the count next to the type, the Data check tab with counts per kind and the affected documents, the
//    clean-up per kind with its dry run, and the count of affected documents in the review before a save;
//  - Server admin › Health: the data_integrity check with a link to the project.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
/** Screenshots for the workstream report (SEPARE_E2E_SHOTS=<dir>); nothing otherwise. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SEPARE_E2E_SHOTS
  if (dir) await page.waitForTimeout(400) // dialogs finish their entrance
  if (dir) await page.screenshot({ path: `${dir}/${name}-${page.viewportSize()?.width ?? 0}.png`, fullPage: true })
}

const types = (v: 1 | 2) => [
  { name: 'post', type: 'document', title: 'Post', fields: [
    { name: 'title', type: 'string', title: 'Title' },
    ...(v === 1 ? [{ name: 'subtitle', type: 'string', title: 'Subtitle' }, { name: 'rating', type: 'string', title: 'Rating' }, { name: 'legacyA', type: 'string' }, { name: 'legacyB', type: 'string' }]
      : [{ name: 'rating', type: 'number', title: 'Rating' }, { name: 'tagline', type: 'string', title: 'Tagline' }]),
    { name: 'note', type: 'string', title: 'Note' },
    { name: 'status', type: 'string', title: 'Status', options: { list: v === 1 ? ['new', 'old', 'legacy'] : ['new', 'old'] } },
    { name: 'sections', type: 'array', title: 'Sections', of: [
      { type: 'object', name: 'hero', title: 'Hero', fields: [{ name: 'heading', type: 'string', title: 'Heading' }] },
      ...(v === 1 ? [{ type: 'object', name: 'quote', title: 'Quote', fields: [{ name: 'text', type: 'string' }] }] : []),
    ] },
  ] },
]

async function project(api: APIRequestContext, name = uid('Integrity ')) {
  const created = await api.post('/v1/projects', { data: { name } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  expect((await api.put(`/v1/projects/${pid}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const put = async (v: 1 | 2) => { const r = await api.put(`/v1/projects/${pid}/schema`, { data: { schema: { types: types(v) }, force: true } }); expect(r.status(), await r.text()).toBe(200) }
  await put(1)
  const written = await api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [
    { createOrReplace: { _id: 'p1', _type: 'post', title: 'One', subtitle: 'Sub one', rating: 'five', status: 'legacy', note: 'Keep me',
      sections: [{ _type: 'hero', _key: 'h1', heading: 'Hello' }, { _type: 'quote', _key: 'q1', text: 'Quoted' }] } },
    { createOrReplace: { _id: 'drafts.p2', _type: 'post', title: 'Two', legacyA: 'first', legacyB: 'second' } },
    { createOrReplace: { _id: 'p3', _type: 'post', title: 'Three', subtitle: 'Sub three' } },
    { createOrReplace: { _id: 'p4', _type: 'post', title: 'Four' } },
  ] } })
  expect(written.status(), await written.text()).toBe(200)
  await put(2)
  return pid
}
const drop = (api: APIRequestContext, pid: string) => api.delete(`/v1/projects/${pid}?confirm=${pid}`)
const check = async (api: APIRequestContext, pid: string, id: string) => (await (await api.get(`/p/${pid}/v1/data/integrity/production/${id}`)).json()) as { clean: boolean; versions: { id: string; version: string; total: number; counts: Record<string, number> }[] }
const stored = async (api: APIRequestContext, pid: string, id: string) =>
  (await (await api.get(`/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: '*[_id == $id][0]', perspective: 'raw', $id: JSON.stringify(id) })}`)).json()).result as Record<string, unknown> | null

test('editor: unknown fields are listed with their values and removed or moved; invalid values are reset', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await page.goto(`/admin/p/${pid}/production/content/post/p1`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    if (test.info().project.name !== 'mobile') {
      // The list beside the editor: a document holding only stray data gets the warning mark with its count; one with
      // invalid values keeps the red count of its errors.
      const three = page.locator('li', { hasText: 'Three' }).getByTestId('row-stray')
      await expect(three).toHaveText('1')
      await expect(three).toHaveAttribute('title', '1 value the schema does not describe')
      await expect(page.locator('li', { hasText: 'Four' }).getByTestId('row-stray')).toHaveCount(0)
      await expect(page.locator('li', { hasText: 'One' }).getByTestId('row-stray')).toHaveCount(0)
    }
    const unknown = page.getByTestId('unknown-fields')
    await expect(unknown.getByRole('heading', { name: 'Unknown field found' })).toBeVisible()
    const subtitle = unknown.locator('[data-testid=unknown-field][data-path="subtitle"]')
    await expect(subtitle.getByTestId('integrity-value')).toHaveText('Sub one')
    await unknown.getByText('Developer info').click()
    await expect(unknown).toContainText('not defined in the schema of post')

    // Values that do not fit: in the panel and in the field itself.
    const invalid = page.getByTestId('invalid-values')
    await expect(invalid.getByTestId('invalid-value')).toHaveCount(3)
    await expect(invalid.locator('[data-path="rating"]')).toContainText('Wrong type')
    await expect(invalid.locator('[data-path="status"]')).toContainText('Invalid options')
    await expect(invalid.locator('[data-path="sections[1]"]').getByRole('button', { name: /Remove item/ })).toBeVisible()
    const rating = page.locator('form [data-path="rating"]').getByTestId('invalid-field-value')
    await expect(rating).toContainText('Invalid value')
    await expect(rating).toContainText('five')
    await expect(page.locator('form [data-path="rating"] input')).toHaveCount(0) // the notice takes the input's place
    await shot(page, 'editor-unknown-fields')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)

    // Move the stray value to the empty field that accepts it: Tagline (a string), not Rating (a number).
    await subtitle.getByTestId('unknown-field-move').click()
    await expect(page.getByRole('menuitem')).toHaveCount(1)
    await page.getByRole('menuitem', { name: /Tagline/ }).click()
    await expect(unknown).toHaveCount(0)
    await expect(page.locator('form [data-path="tagline"] input')).toHaveValue('Sub one')

    // Reset the wrong-type value in its field; the input is back.
    await rating.getByRole('button', { name: 'Reset value of Rating' }).click()
    await expect(page.locator('form [data-path="rating"]').getByTestId('invalid-field-value')).toHaveCount(0)
    await expect(page.locator('form [data-path="rating"] input')).toBeVisible()
    // The other two from the panel.
    await invalid.locator('[data-path="status"]').getByTestId('invalid-value-reset').click()
    await invalid.locator('[data-path="sections[1]"]').getByTestId('invalid-value-reset').click()
    await expect(page.getByTestId('data-integrity')).toHaveCount(0)

    // Ordinary edits of the draft: the draft is clean, the published version is untouched.
    await expect.poll(async () => (await check(api, pid, 'p1')).versions.map((v) => [v.version, v.total])).toEqual([['draft', 0], ['published', 4]])
    const draft = (await stored(api, pid, 'drafts.p1'))!
    expect(draft).toMatchObject({ title: 'One', tagline: 'Sub one', note: 'Keep me', sections: [{ _type: 'hero', _key: 'h1', heading: 'Hello' }] })
    expect(Object.keys(draft)).not.toEqual(expect.arrayContaining(['subtitle', 'rating', 'status']))
    expect((await stored(api, pid, 'p1'))!.subtitle).toBe('Sub one')
  } finally { await drop(api, pid) }
})

test('editor: Remove all shows what goes and removes it; one field is removed on its own', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await page.goto(`/admin/p/${pid}/production/content/post/p2`)
    const unknown = page.getByTestId('unknown-fields')
    await expect(unknown.getByRole('heading', { name: 'Unknown fields found' })).toBeVisible()
    await expect(unknown.getByTestId('unknown-field')).toHaveCount(2)
    await unknown.locator('[data-path="legacyA"]').getByRole('button', { name: 'Remove legacyA' }).click()
    await expect(unknown.getByTestId('unknown-field')).toHaveCount(1)
    await expect.poll(async () => (await stored(api, pid, 'drafts.p2'))?.legacyA).toBeUndefined()

    // A second stray value arrives from outside (the API); the panel lists both again after a reload.
    await api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [{ patch: { id: 'drafts.p2', set: { legacyC: { nested: true } } } }] } })
    await page.reload()
    await expect(unknown.getByTestId('unknown-field')).toHaveCount(2)
    await expect(unknown.locator('[data-path="legacyC"]').getByTestId('integrity-value')).toContainText('"nested": true')
    await unknown.getByTestId('unknown-fields-remove-all').click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByTestId('unknown-fields-preview').locator('li')).toHaveText(['legacyB', 'legacyC'])
    await shot(page, 'editor-remove-all')
    await dialog.getByRole('button', { name: 'Remove 2 values' }).click()
    await expect(page.getByTestId('data-integrity')).toHaveCount(0)
    await expect.poll(async () => (await check(api, pid, 'p2')).clean).toBe(true)
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
  } finally { await drop(api, pid) }
})

test('Schema: counts per type, the Data check with the affected documents, and a clean-up with its dry run', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await page.goto(`/admin/p/${pid}/production/schema/post`)
    await expect(page.getByTestId('schema-data-notice')).toContainText('3 document versions')
    await page.getByTestId('open-data-check').click()
    const view = page.getByTestId('data-check')
    await expect(page.getByTestId('builder-data-count')).toHaveText('3')
    await expect(view.getByTestId('data-check-count')).toHaveText('3 of 4 stored document versions')
    await expect(view.locator('[data-testid=data-check-kind][data-kind=unknown_field]')).toContainText('Unknown fields 4')
    await expect(view.locator('[data-testid=data-check-kind][data-kind=wrong_type]')).toContainText('Wrong type 1')
    await expect(view.getByTestId('data-check-document')).toHaveCount(3)
    const one = view.locator('[data-testid=data-check-document][data-id="p1"]')
    await expect(one).toContainText('One')
    await expect(one).toContainText('Published')
    await one.getByRole('button', { name: 'Show the issues of One' }).click()
    await expect(one.getByTestId('data-check-issue').filter({ hasText: 'subtitle' }).getByTestId('integrity-value')).toHaveText('Sub one')
    await shot(page, 'schema-data-check')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)

    // The clean-up of one kind: a dry run first, nothing written. The published p1 holds other invalid values too; the
    // clean-up adds no error to it, so it is cleaned as well and keeps the others.
    await view.locator('[data-testid=data-check-kind][data-kind=unknown_field]').getByTestId('data-check-clean-up').click()
    const dialog = page.getByTestId('clean-up-dialog')
    const preview = dialog.getByTestId('clean-up-preview')
    await expect(preview).toContainText('Dry run: would change 3 stored document versions')
    await expect(preview).toContainText('4 unknown fields to resolve')
    await expect(dialog.getByTestId('clean-up-skipped')).toHaveCount(0)
    expect((await stored(api, pid, 'p3'))!.subtitle).toBe('Sub three')
    // Drafts only narrows it to the one draft.
    await dialog.getByRole('radio', { name: /Drafts only/ }).click()
    await expect(preview).toContainText('would change 1 stored document version')
    await expect(dialog.getByTestId('clean-up-skipped')).toHaveCount(0)
    await dialog.getByRole('radio', { name: /Drafts and published versions/ }).click()
    await expect(preview).toContainText('would change 3 stored document versions')
    await shot(page, 'schema-clean-up-dry-run')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await dialog.getByTestId('clean-up-run').click()
    await expect(dialog.getByTestId('clean-up-result')).toContainText('Changed 3 stored document versions')
    await dialog.getByRole('button', { name: 'Done' }).click()

    // The values are gone from the documents; p1 is still listed with the other invalid values it holds.
    expect((await stored(api, pid, 'p3'))!.subtitle).toBeUndefined()
    expect((await stored(api, pid, 'p1'))!.subtitle).toBeUndefined()
    expect(await stored(api, pid, 'p1')).toMatchObject({ rating: 'five', status: 'legacy', note: 'Keep me' })
    await expect(view.getByTestId('data-check-count')).toHaveText('1 of 4 stored document versions')
    await expect(view.locator('[data-testid=data-check-kind][data-kind=unknown_field]')).toHaveCount(0)
    // History has the clean-up as a revision of its own.
    const history = (await (await api.get(`/p/${pid}/v1/data/history/production/documents/p3`)).json()).revisions as { kind: string }[]
    expect(history[0].kind).toBe('cleanup')

    // Everything else at once: the type matches again.
    await view.getByTestId('data-check-clean-all').click()
    await expect(preview).toContainText('would change 1 stored document version')
    await expect(preview).toContainText('1 value of the wrong type, 1 invalid list item, 1 value outside the options to resolve')
    await dialog.getByTestId('clean-up-run').click()
    await expect(dialog.getByTestId('clean-up-result')).toContainText('Changed 1 stored document version')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(view.getByTestId('data-check-clean')).toContainText('4 stored document versions in production checked')
    await expect(page.getByTestId('builder-data-count')).toHaveCount(0)
    expect(await stored(api, pid, 'p1')).toEqual(expect.objectContaining({ title: 'One', note: 'Keep me', sections: [{ _type: 'hero', _key: 'h1', heading: 'Hello' }] }))
    expect(Object.keys((await stored(api, pid, 'p1'))!)).not.toEqual(expect.arrayContaining(['subtitle']))
  } finally { await drop(api, pid) }
})

test('Schema: the review before a save counts the documents the change leaves with stray data', async ({ page, api }) => {
  const pid = await project(api)
  try {
    await page.goto(`/admin/p/${pid}/production/schema/post?edit=1`)
    const builder = page.getByTestId('type-builder')
    await builder.locator('[data-testid=builder-field][data-field="note"]').getByRole('button', { name: 'Actions for Note' }).click()
    await page.getByRole('menuitem', { name: 'Remove' }).click()
    await page.getByTestId('remove-dialog').getByRole('button', { name: 'Remove field' }).click()
    await page.getByTestId('builder-save').click()
    const review = page.getByRole('dialog', { name: 'Review schema changes' })
    await expect(review.getByTestId('schema-review-data')).toContainText('This change leaves 1 unknown field in stored documents')
    await expect(review.getByTestId('schema-review-data')).toContainText('3 stored document versions hold data this schema does not describe (post: 3)')
    await expect(review.getByTestId('schema-review-data')).toContainText('Nothing is removed by saving')
    await shot(page, 'schema-review')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await review.getByRole('button', { name: /^Save/ }).click()
    await expect(page.getByTestId('builder-changes')).toHaveCount(0)
    expect((await stored(api, pid, 'p1'))!.note).toBe('Keep me')
    // The Data check tab counts it at once.
    await page.getByTestId('builder-tab-data').click()
    await expect(page.getByTestId('data-check').locator('[data-testid=data-check-kind][data-kind=unknown_field]')).toContainText('Unknown fields 5')
  } finally { await drop(api, pid) }
})

test('Server admin › Health lists the data integrity check with the affected project', async ({ page, api }) => {
  const name = uid('Integrity health ')
  const pid = await project(api, name)
  try {
    await page.goto('/admin/instance/health')
    // The health screen (TES-791): the check is a card under Needs attention, naming the project and opening its Data check.
    const row = page.locator('li[data-check="data_integrity"]').first()
    await expect(row).toHaveAttribute('data-status', 'warn')
    await expect(row).toContainText('Data integrity')
    await expect(row).toContainText('hold data their schema does not describe')
    await expect(row).toContainText(`${name} (production)`)
    await expect(row.getByRole('link', { name: 'Open Schema › Data check' })).toHaveAttribute('href', /^\/admin\/p\/[^/]+\/production\/schema$/)
    await shot(page, 'health-data-integrity')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
  } finally { await drop(api, pid) }
})
