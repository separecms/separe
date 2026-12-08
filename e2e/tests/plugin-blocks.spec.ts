// 2026-11-22: custom blocks and sections from a plugin, with the example plugin examples/plugins/blocks-kit (enabled
// per project; e2e/support/separe.config.mjs loads it switched off).
// - The page builder: the plugin's section card preview (arrayItemPreviews), the section picker with the type's
//   thumbnail, category, variants and presets, and inserting a preset.
// - Rich text: the plugin's block preview (portableTextBlocks) and its Insert entry.
// - "Add to field" on the plugin's page in Settings › Modules & plugins: a dry run, then the change.
// Each test runs in a project of its own. Desktop and 375 px.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

const SHOTS = process.env.BLOCKS_SHOTS // a folder: save screenshots of the previews there (manual review)

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

async function project(api: APIRequestContext, schema: unknown) {
  const res = await api.post('/v1/projects', { data: { name: uid('Blocks kit ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  // The plugin contributes the types, so it is enabled before the schema uses them.
  const on = await api.patch(`/v1/projects/${pid}/plugins`, { data: { plugins: { 'blocks-kit': true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const put = await api.put(`/v1/projects/${pid}/schema`, { data: { schema } })
  expect(put.status(), await put.text()).toBe(200)
  return pid
}

async function create(api: APIRequestContext, pid: string, attributes: Record<string, unknown>) {
  const id = uid('landing-')
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes }] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  return id
}

async function sectionsOf(api: APIRequestContext, pid: string, id: string) {
  const qs = new URLSearchParams({ query: `*[_id == "drafts.${id}"][0].sections[]{_type, variant, "plans": count(plans)}`, perspective: 'raw' })
  return ((await (await api.get(`/p/${pid}/v1/data/query/production?${qs}`)).json()).result ?? []) as { _type: string; variant?: string; plans?: number }[]
}

const LANDING = { types: [{ name: 'landing', type: 'document', fields: [
  { name: 'title', type: 'string' },
  { name: 'sections', type: 'array', of: [
    { type: 'object', name: 'hero', title: 'Hero', preview: { category: 'Hero' }, fields: [{ name: 'heading', type: 'string' }] },
    { type: 'kitPricingTable' },
    { type: 'kitCallToAction' },
  ] },
  { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'kitCallToAction' }] },
] }] }

test('plugin sections and blocks: card previews, the picker with thumbnails, variants and presets, the rich-text block', async ({ page, api }) => {
  const pid = await project(api, LANDING)
  const id = await create(api, pid, { _type: 'landing', title: 'Pricing page',
    sections: [
      { _type: 'kitPricingTable', _key: 'pt', variant: 'compact', heading: 'Plans', currency: 'EUR', plans: [{ _type: 'kitPlan', _key: 'a', name: 'Solo', price: 9 }, { _type: 'kitPlan', _key: 'b', name: 'Team', price: 49, featured: true }] },
      { _type: 'kitCallToAction', _key: 'cta', heading: 'Questions?', buttonLabel: 'Talk to us', link: '/contact', tone: 'subtle' },
    ],
    body: [block('p1', 'Intro paragraph'), { _type: 'kitCallToAction', _key: 'inline', heading: 'Book a demo today', buttonLabel: 'Book a demo', link: '/demo', tone: 'dark' }, block('p2', 'Outro paragraph')],
  })
  await page.goto(`/admin/p/${pid}/production/content/landing/${id}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()

  // Section cards: the plugin draws the collapsed card's body; the Studio's header (title, variant, visibility) stays.
  const pricing = page.locator('[data-testid="array-item-preview"][data-type="kitPricingTable"]')
  await expect(pricing.getByTestId('blocks-kit-pricing-preview')).toHaveAttribute('data-layout', 'compact')
  await expect(pricing).toContainText('Team')
  await expect(pricing.locator('[data-featured]')).toHaveCount(1)
  await expect(page.getByRole('button', { name: /^Pricing table Compact/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Hide Pricing table' })).toBeVisible() // a page builder by inheritance: the eye
  const ctaCard = page.locator('[data-testid="array-item-preview"][data-type="kitCallToAction"]')
  await expect(ctaCard.getByTestId('blocks-kit-cta-preview')).toHaveAttribute('data-tone', 'subtle')
  if (SHOTS) await page.locator('[data-path="sections[0]"]').screenshot({ path: `${SHOTS}/section-card-${test.info().project.name}.png` })

  // Rich text: the plugin's block preview inside the Studio's frame (toolbar, Edit).
  const inline = page.locator('[data-testid="pt-block"][data-pt-key="inline"]')
  await expect(inline.getByTestId('blocks-kit-cta-preview')).toHaveAttribute('data-tone', 'dark')
  await expect(inline).toContainText('Book a demo today')
  await inline.getByRole('button', { name: 'Edit Call to action' }).click()
  const sheet = page.getByTestId('pt-block-sheet')
  await expect(sheet.getByRole('heading', { name: 'Call to action' })).toBeVisible()
  await sheet.getByRole('textbox', { name: 'Heading' }).fill('Book a demo this week')
  await expect(inline).toContainText('Book a demo this week') // applied live
  await sheet.getByRole('button', { name: 'Done' }).click()
  if (SHOTS) await inline.screenshot({ path: `${SHOTS}/rich-text-block-${test.info().project.name}.png` })
  await page.getByText('Outro paragraph').click()
  await page.getByRole('button', { name: 'Insert block' }).click()
  const menu = page.getByTestId('pt-insert-menu')
  await expect(menu.locator('[data-testid="pt-insert-item"][data-type="kitCallToAction"]')).toContainText('Call to action')
  await page.keyboard.press('Escape')

  // The section picker: the plugin type's thumbnail and category; its variants and presets in the second step.
  await page.getByRole('button', { name: 'Add section' }).click()
  const picker = page.getByRole('dialog', { name: 'Add section' })
  await expect(picker.getByRole('tab', { name: /Conversion/ })).toBeVisible()
  const card = picker.getByRole('option', { name: /^Pricing table/ })
  await expect(card.locator('img')).toHaveAttribute('src', '/admin/plugins/blocks-kit/previews/pricing-cards.svg')
  await expect(card).toContainText('Cards')
  await expect(card).toContainText('2 presets')
  if (SHOTS) await picker.screenshot({ path: `${SHOTS}/section-picker-${test.info().project.name}.png` })
  await card.click()
  const detail = page.getByRole('dialog', { name: 'Add section / Pricing table' })
  const options = detail.getByRole('listbox', { name: 'Pricing table options' })
  await expect(options.getByRole('option', { name: /^Compact/ })).toBeVisible()
  await options.getByRole('option', { name: /Three plans/ }).click()
  await expect(detail).toBeHidden()
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(() => sectionsOf(api, pid, id), { timeout: 15_000 }).toEqual([
    { _type: 'kitPricingTable', variant: 'compact', plans: 2 },
    { _type: 'kitCallToAction', variant: null, plans: null },
    { _type: 'kitPricingTable', variant: 'cards', plans: 3 },
  ])
  // A new section opens with its form; collapsed again, it shows the plugin's preview in its layout.
  await page.getByRole('button', { name: /^Pricing table Cards/ }).click()
  await expect(page.locator('[data-path="sections[2]"] [data-testid="blocks-kit-pricing-preview"]')).toHaveAttribute('data-layout', 'cards')

  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})

test('Add to field: the plugin page lists its types and adds one to a field after a dry run', async ({ page, api }) => {
  const pid = await project(api, { types: [{ name: 'landing', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'sections', type: 'array', of: [{ type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string' }] }] },
  ] }] })
  await page.goto(`/admin/p/${pid}/production/settings/plugins/blocks-kit`)
  const card = page.getByTestId('plugin-types')
  await expect(card.getByTestId('plugin-type')).toHaveCount(2)
  const row = card.locator('[data-testid="plugin-type"][data-type="kitPricingTable"]')
  await expect(row.getByTestId('plugin-type-unused')).toBeVisible()
  await row.getByTestId('plugin-type-add').click()
  const dialog = page.getByTestId('add-to-field-dialog')
  await expect(dialog.getByRole('heading', { name: 'Add Pricing table to a field' })).toBeVisible()
  await dialog.getByTestId('add-to-field-select').click()
  await page.getByRole('option', { name: /Landing › Sections/ }).click()
  await expect(dialog.getByTestId('add-to-field-plan')).toContainText('Safe to add')
  if (SHOTS) await dialog.screenshot({ path: `${SHOTS}/add-to-field-${test.info().project.name}.png` })
  await dialog.getByTestId('add-to-field-apply').click()
  await expect(dialog).toBeHidden()
  await expect(row.getByTestId('plugin-type-used')).toContainText('Landing › Sections')
  const schema = await (await api.get(`/v1/projects/${pid}/schema`)).json()
  const sections = schema.schema.types.find((t: { name: string }) => t.name === 'landing').fields.find((f: { name: string }) => f.name === 'sections')
  expect(sections.of.map((m: { type: string }) => m.type)).toEqual(['object', 'kitPricingTable'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
