// Schema screen: the list follows the Content structure, a type's fields are a tree that folds,
// code is highlighted, and "Add document type" builds a type step by step: on a live schema it saves (a Notion-style
// type that then opens in Content); on a schema managed in code it ends with the code to paste and writes nothing.
// Desktop and 375 px (the list opens in a sheet; no horizontal scroll).
import { test, expect, uid, studio, PID, seeded } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

/** The list of types: the sidebar on desktop, the sheet on phones (opened here; close it with Escape). */
async function typeList(page: Page) {
  if (!narrow(page)) return page.getByRole('complementary', { name: 'Types' })
  await page.getByRole('button', { name: /^All types/ }).click()
  return page.getByRole('dialog', { name: 'Types' })
}

test('the list follows the Content structure; a nested type folds; the code is highlighted', async ({ page }) => {
  await page.goto(studio('/schema/page'))
  await expect(page.getByRole('heading', { name: 'Schema', level: 1 })).toBeVisible()
  const list = await typeList(page)
  // The demo's Structure: Site settings and Pages first, then the Content collections folder (the shared type tree).
  const types = list.getByRole('navigation', { name: 'Types' })
  await expect(types.getByRole('button', { name: /Content collections/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(types.getByRole('list', { name: 'Content collections' }).getByRole('link', { name: 'Blog post' })).toBeVisible()
  // A folder of private types starts folded (with the lock), like in the other type lists.
  // TES-826: the forms are not in Content, so they sit in "Other types".
  const other = types.getByRole('button', { name: /Other types/ })
  if ((await other.getAttribute('aria-expanded')) === 'false') await other.click()
  await expect(types.getByRole('list', { name: 'Other types' }).getByRole('link', { name: /Contact requests/ })).toBeVisible()
  await expect(list.getByRole('region', { name: 'Taxonomies' }).getByRole('link', { name: 'Topic' })).toBeVisible()
  await expect(list.getByRole('region', { name: 'Object types' })).toContainText('From plugin seo')
  // A group folds; search keeps the group of a match.
  await types.getByRole('button', { name: /Content collections/ }).click()
  await expect(types.getByRole('link', { name: 'Blog post' })).toHaveCount(0)
  await list.getByRole('textbox', { name: 'Find a type' }).fill('auth')
  await expect(types.getByRole('link', { name: 'Author' })).toBeVisible()
  await expect(types.getByRole('link', { name: 'Blog post' })).toHaveCount(0)
  await list.getByRole('button', { name: 'Clear search' }).click()
  if (narrow(page)) await page.keyboard.press('Escape')

  // Page: a page tree with sections (a list of page-builder items, each with its own fields).
  const type = page.getByRole('region', { name: 'Page' })
  await expect(type.locator('[data-trait=tree]')).toContainText('Page tree')
  await expect(type.locator('[data-field=parent]').getByTestId('builtin-field')).toContainText('Page tree')
  const sections = type.locator('[data-field=sections]').first()
  await expect(sections.getByTestId('field-type').first()).toContainText('List of Hero')
  // A list with many kinds of items (the demo's page builder has more than eight) starts folded; it opens and folds again.
  await expect(sections.locator('[data-member]')).toHaveCount(0)
  await sections.getByRole('button', { name: 'Show the contents of Sections' }).click()
  await expect(sections.locator('[data-member]').first()).toBeVisible()
  await sections.getByRole('button', { name: 'Hide the contents of Sections' }).click()
  await expect(sections.locator('[data-member]')).toHaveCount(0)
  await sections.getByRole('button', { name: 'Show the contents of Sections' }).click()
  const hero = sections.locator('[data-member]').first()
  await expect(hero).toContainText('Hero')
  await expect(hero).not.toContainText('Item:') // TES-758: no prefix ("Item: Item item" read badly); the dashed icon marks a kind of item
  await hero.getByRole('button', { name: /Show the fields of Hero/ }).click()
  await expect(hero.locator('[data-field=heading]')).toBeVisible()
  // Options are one click away instead of a wall of pills.
  await hero.locator('[data-field=variant]').getByRole('button', { name: /options$/ }).click()
  await expect(page.getByRole('dialog').getByText(/Options of/)).toBeVisible()
  await page.keyboard.press('Escape')
  await hero.getByRole('button', { name: /Hide the fields of Hero/ }).click()
  await expect(hero.locator('[data-field=heading]')).toHaveCount(0)

  await type.getByTestId('type-menu').click() // TES-517: one primary action per type; the rest is in its menu
  await page.getByRole('menuitem', { name: 'Show code' }).click()
  const code = type.getByTestId('type-code')
  await expect(code).toHaveAttribute('data-highlight', 'ready')
  await expect(code.locator('.hljs-string').first()).toBeVisible()
  await expect(code).toContainText("defineField({ name: 'title'")
  await page.getByRole('tab', { name: 'Code' }).click()
  await expect(page.getByTestId('schema-code')).toHaveAttribute('data-highlight', 'ready')
  await expect(page.getByTestId('schema-code').locator('.hljs-keyword').first()).toHaveText('import')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('on a schema managed in code the wizard ends with the code to paste and writes nothing', async ({ page, api }) => {
  const before = (await (await api.get(`/v1/projects/${PID}/schema`)).json()) as { version: number; owner: string }
  expect(before.owner).toBe('code')
  await page.goto(studio('/schema/post'))
  // TES-474: the load event comes long before the screen on a loaded machine (project, schema, structure, plugins);
  // wait for the screen, so the click's own time is not spent waiting for it.
  await expect(page.getByRole('region', { name: 'Post' })).toBeVisible()
  await page.getByTestId('add-type').click()
  const wizard = page.getByTestId('new-type-wizard')
  await expect(wizard.getByRole('heading', { name: 'Add document type' })).toBeVisible()
  // TES-686: the first step says how it ends: the code for the site, and for an admin the takeover.
  const notice = wizard.getByTestId('wizard-code-notice')
  await expect(notice).toContainText('You will get the code to add to your site')
  await expect(notice.getByRole('button', { name: 'Edit in the Studio' })).toBeVisible()
  // A name that exists is refused before anything else.
  await wizard.getByLabel('Title').fill('Post')
  await wizard.getByRole('button', { name: 'Next' }).click()
  await expect(wizard.getByTestId('wizard-problems')).toContainText('already exists')
  await wizard.getByLabel('Title').fill('Case study')
  await expect(wizard.getByLabel('Name')).toHaveValue('caseStudy')
  await wizard.getByLabel('Title').press('Enter') // TES-758: Enter in the Title goes on, like Next
  await wizard.getByText('Collection', { exact: true }).click()
  await wizard.getByRole('button', { name: 'Next' }).click()
  await wizard.getByRole('button', { name: 'Next' }).click()
  // The field step is the builder's own field list (TES-480): the starter fields, with the dates the options add.
  await expect(wizard.locator('[data-testid=builder-field]')).toHaveCount(7)
  await wizard.getByRole('button', { name: 'Next' }).click()
  // Review: the server checks it like `separe schema deploy` would; the code is highlighted; no Create button.
  await expect(wizard.getByTestId('wizard-check-ok')).toBeVisible()
  const code = wizard.getByTestId('wizard-code')
  await expect(code).toHaveAttribute('data-highlight', 'ready')
  await expect(code).toContainText('export const caseStudy = defineType({')
  await expect(wizard.getByTestId('wizard-code-steps')).toContainText('separe schema deploy')
  // The takeover comes before the code blocks (people without a repository need not scroll past them).
  const takeoverFirst = await wizard.getByTestId('wizard-code-steps').evaluate((el) => {
    const t = el.querySelector('[data-testid=wizard-takeover]'), c = el.querySelector('[data-testid=wizard-code]')
    return !!t && !!c && !!(t.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING)
  })
  expect(takeoverFirst).toBe(true)
  await expect(wizard.getByRole('button', { name: 'Create type' })).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
  await wizard.getByRole('button', { name: 'Done' }).click()
  const after = (await (await api.get(`/v1/projects/${PID}/schema`)).json()) as { version: number; schema: { types: { name: string }[] } }
  expect(after.version).toBe(before.version)
  expect(after.schema.types.some((t) => t.name === 'caseStudy')).toBe(false)
})

test('a non-admin on a schema managed in code: the first step offers only the code', async ({ browser }) => {
  // Sam is a developer of the demo project: schema:write, not admin.
  const viewport = test.info().project.use.viewport ?? null
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, ...(viewport ? { viewport } : {}) })
  try {
    expect((await context.request.post('/v1/auth/login', { data: { email: 'sam@example.com', password: 'demo' } })).ok()).toBe(true)
    const page = await context.newPage()
    await page.goto(studio('/schema/post'))
    await expect(page.getByRole('region', { name: 'Post' })).toBeVisible()
    await page.getByTestId('add-type').click()
    const notice = page.getByTestId('new-type-wizard').getByTestId('wizard-code-notice')
    await expect(notice).toContainText('You will get the code to add to your site')
    await expect(notice.getByTestId('wizard-code-notice-takeover')).toHaveCount(0)
    await expect(notice.getByRole('button', { name: 'Edit in the Studio' })).toHaveCount(0)
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
  } finally { await context.close() }
})

test('the takeover from the first step keeps the draft and the wizard then creates the type', async ({ page, api }) => {
  // Its own project, managed in code (a deploy from code owns the schema).
  const created = await api.post('/v1/projects', { data: { name: uid('Takeover ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  try {
    expect((await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'person', type: 'document', title: 'Person', fields: [{ name: 'name', type: 'string' }] }] } } })).status()).toBe(200)
    await page.goto(`/admin/p/${pid}/production/schema/person`)
    await expect(page.getByText('Managed in code').first()).toBeVisible()
    await page.getByTestId('add-type').click()
    const wizard = page.getByTestId('new-type-wizard')
    await wizard.getByLabel('Title').fill('Press release')
    await wizard.getByTestId('wizard-code-notice').getByRole('button', { name: 'Edit in the Studio' }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('Edit the schema in the Studio?')
    await confirm.getByRole('button', { name: 'Edit in the Studio' }).click()
    await expect.poll(async () => (await (await api.get(`/v1/projects/${pid}/schema/owner`)).json()).owner).toBe('live')
    // The notice is gone, the draft stayed.
    await expect(wizard.getByTestId('wizard-code-notice')).toHaveCount(0)
    await expect(wizard.getByLabel('Title')).toHaveValue('Press release')
    await expect(wizard.getByLabel('Name')).toHaveValue('pressRelease')
    for (let i = 0; i < 4; i++) await wizard.getByRole('button', { name: 'Next' }).click()
    await expect(wizard.getByTestId('wizard-check-ok')).toBeVisible()
    await wizard.getByRole('button', { name: 'Create type' }).click()
    await expect(wizard.getByTestId('wizard-created')).toBeVisible()
    expect((await api.get(`/v1/projects/${pid}/schema/types/pressRelease`)).status()).toBe(200)
  } finally {
    await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
  }
})

test('the Website form kind offers a linked document with the form builder\'s settings (public types only)', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Form ref ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  try {
    const types = [
      { name: 'listing', type: 'document', title: 'Listing', fields: [{ name: 'title', type: 'string' }] },
      { name: 'memo', type: 'document', title: 'Memo', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
    ]
    expect((await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types } } })).status()).toBe(200)
    expect((await api.put(`/v1/projects/${pid}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
    await page.goto(`/admin/p/${pid}/production/schema/listing`)
    await page.getByTestId('add-type').click()
    const wizard = page.getByTestId('new-type-wizard')
    await wizard.getByLabel('Title').fill('Viewing request')
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByText('Website form', { exact: true }).click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByRole('button', { name: 'Add field', exact: true }).click()
    const palette = page.getByTestId('field-palette')
    await palette.getByRole('textbox', { name: 'Search field kinds' }).fill('linked')
    await expect(palette.locator('button[data-kind]').first()).toHaveAttribute('data-kind', 'reference')
    await page.keyboard.press('Enter')
    await expect(palette).toBeHidden()
    // TES-687: the row names it as the palette does, one document or several.
    const linked = wizard.locator('[data-testid=builder-field][data-field=linkedDocument]')
    await expect(linked.getByTestId('field-kind')).toHaveText('Linked document')
    // The field's settings are the Submissions form builder's: public types only, several with a limit.
    await linked.getByRole('button', { name: /Open settings$/ }).click()
    const settings = page.getByTestId('wizard-field-settings').getByTestId('form-reference-settings')
    await expect(settings.getByRole('checkbox')).toHaveCount(1)
    await expect(settings.getByRole('checkbox', { checked: true })).toHaveCount(1)
    await expect(settings).toContainText('Listing')
    await expect(settings).not.toContainText('Memo')
    await settings.getByRole('switch').click()
    await expect(settings.getByLabel('At most')).toBeVisible()
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await page.keyboard.press('Escape')
    await expect(linked.getByTestId('field-kind')).toContainText('Linked document')
    await wizard.getByRole('button', { name: 'Next' }).click()
    await expect(wizard.getByTestId('wizard-check-ok')).toBeVisible()
    await wizard.getByRole('button', { name: 'Create type' }).click()
    await expect(wizard.getByTestId('wizard-created')).toBeVisible()
    const stored = ((await (await api.get(`/v1/projects/${pid}/schema`)).json()).schema.types as { name: string; fields: { name: string; type: string; of?: unknown; validation?: unknown }[] }[]).find((t) => t.name === 'viewingRequest')!
    const field = stored.fields.find((f) => f.name === 'linkedDocument')!
    expect(field).toMatchObject({ type: 'array', of: [{ type: 'reference', to: [{ type: 'listing' }], weak: true }], validation: { max: 10 } })
  } finally {
    await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
  }
})

test('on a live schema the wizard creates a Notion-style type that opens in Content', async ({ page, api }) => {
  // Its own project: the owner is per project, and the demo stays managed in code for the other specs.
  const created = await api.post('/v1/projects', { data: { name: uid('Wizard ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  try {
    expect((await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'person', type: 'document', title: 'Person', fields: [{ name: 'name', type: 'string' }] }] } } })).status()).toBe(200)
    expect((await api.put(`/v1/projects/${pid}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
    await page.goto(`/admin/p/${pid}/production/schema/person`)
    await expect(page.getByText('Edited live').first()).toBeVisible()
    await page.getByTestId('add-type').click()
    const wizard = page.getByTestId('new-type-wizard')
    await wizard.getByLabel('Title').fill('Meeting notes')
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByText('Notion-style page', { exact: true }).click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByLabel('Private').click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    // The Notion-style starter fields: title, status, owner, tags, body. Add a reference to Person and move it up.
    // The field step is the builder's field list and palette (TES-480): one way to add fields everywhere.
    await expect(wizard.locator('[data-testid=builder-field]')).toHaveCount(5)
    await wizard.getByRole('button', { name: 'Add field', exact: true }).click()
    const palette = page.getByTestId('field-palette')
    await palette.getByRole('textbox', { name: 'Search field kinds' }).fill('reference')
    await expect(palette.locator('button[data-kind]').first()).toHaveAttribute('data-kind', 'reference')
    await page.keyboard.press('Enter')
    await expect(palette).toBeHidden()
    const ref = wizard.locator('[data-testid=builder-field][data-field=reference]')
    // Its settings are the builder's: it points at Person (the first document type) and can point at this type too.
    await ref.getByRole('button', { name: /Open settings$/ }).click()
    const settings = page.getByTestId('wizard-field-settings')
    await expect(settings.getByRole('group', { name: 'Document types this field may point at' }).getByRole('checkbox', { checked: true })).toHaveCount(1)
    await expect(settings.getByRole('group', { name: 'Document types this field may point at' })).toContainText('Meeting notes (this type)')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
    // Move it above the body from the keyboard.
    await ref.locator('[data-row-main]').focus()
    await page.keyboard.press('Alt+ArrowUp')
    await wizard.getByRole('button', { name: 'Next' }).click()
    await expect(wizard.getByTestId('wizard-check-ok')).toBeVisible()
    await expect(wizard.getByTestId('wizard-code')).toContainText("editor: { mode: 'document', icon: true, cover: true }")
    await wizard.getByRole('button', { name: 'Create type' }).click()
    await expect(wizard.getByTestId('wizard-created')).toContainText('It is in Content already')

    const type = (await (await api.get(`/v1/projects/${pid}/schema/types/meetingNotes`)).json()).type
    expect(type.editor.mode).toBe('document')
    expect(type.visibility).toBe('private')
    expect(type.fields.map((f: { name: string }) => f.name).slice(0, 6)).toEqual(['title', 'status', 'owner', 'tags', 'reference', 'body'])
    // The Schema list has it (with the lock), and Content opens it.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('region', { name: 'Meeting notes' })).toBeVisible()
    await page.goto(`/admin/p/${pid}/production/content`)
    await expect(page.getByRole('link', { name: /Meeting notes/ }).first()).toBeVisible()
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
  } finally {
    await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
  }
})
