// Share images (a part of SEO, on in the demo): the page with its one list and live preview, the templates and their
// builder, redraw, and the Share image tab of a document. Desktop. The Google Fonts download is stubbed (no network).
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { test, expect, createDoc, openDoc, studio, uid, seeded, PID } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const loaded = async (img: Locator) => {
  await expect(img).toBeVisible()
  await img.scrollIntoViewIfNeeded() // pictures below the fold load when they come into view
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 20_000 }).toBe(1200)
}
const base = `/plugins/seo/${PID}`
const overview = async (api: APIRequestContext) => (await api.get(`${base}/cards/templates?dataset=production`)).json()
/** Writes project settings of the cards, on top of what is stored now. */
const put = async (api: APIRequestContext, project: Record<string, unknown>) => {
  const now = (await overview(api)).settings.project
  const r = await api.put(`${base}/cards/settings`, { data: { project, base: { project: Object.fromEntries(Object.keys(project).map((k) => [k, now[k] ?? null])) } } })
  expect(r.ok(), await r.text()).toBe(true)
}
const dropTemplate = async (api: APIRequestContext, name: string) => {
  const t = (await overview(api)).templates.find((x: { name: string; source: string }) => x.name === name && x.source === 'studio')
  if (t) expect((await api.delete(`${base}/cards/templates/${name}?revision=${t.revision}`)).ok()).toBe(true)
}
const openPage = async (page: Page, query = '') => { await page.goto(studio(`/plugins/seo/share-images${query}`)); const tool = page.getByTestId('og-tool'); await expect(tool.getByRole('heading', { level: 1 })).toBeVisible(); return tool }
const pick = async (page: Page, text: string) => {
  await page.getByTestId('og-preview-doc').click()
  await page.getByRole('textbox', { name: 'Search pages' }).fill(text)
  await page.getByRole('option', { name: new RegExp(text) }).click()
}

test('the page: where the look comes from, a colour for cards only with a live preview, save and discard', async ({ page, api }) => {
  const title = uid('Share card author ')
  await createDoc(api, 'topic', { title: { en: title }, slug: { _type: 'slug', current: uid('t-') } })
  const tool = await openPage(page)
  await expect(page.getByTestId('tool-tabs').getByRole('link', { name: 'Share images' })).toHaveAttribute('aria-current', 'page')
  await expect(tool.getByTestId('og-look-name')).toContainText('the logo from Brand')
  await expect(tool.getByTestId('og-look-colours')).toContainText('The default')
  await pick(page, title)
  const card = tool.getByTestId('og-card')
  await loaded(card)
  await expect(tool.getByTestId('og-preview-meta')).toContainText('Template: Standard, the default.')
  const before = await card.getAttribute('src')
  await tool.getByRole('button', { name: 'Change for cards only' }).click()
  const background = tool.getByRole('textbox', { name: 'Background', exact: true })
  // Half a colour reaches neither the card nor the save.
  await background.fill('#fdf')
  await background.fill('#fdf6e')
  await expect(tool.getByText('A colour is # and six digits, such as #2b3fd8.')).toBeVisible()
  await background.fill('#fdf6e3')
  await expect.poll(() => card.getAttribute('src'), { timeout: 10_000 }).not.toBe(before)
  expect(decodeURIComponent((await card.getAttribute('src')) ?? '')).toContain('"background":"#fdf6e3"')
  await loaded(card)
  await expect(tool.getByTestId('og-look-colours')).toContainText('Set for cards')
  await expect(tool.getByTestId('og-preview-meta')).toContainText('With your unsaved changes.')
  // Which types set their own colour is said at the field.
  await expect(tool.locator('[data-setting="og-accent"]')).toContainText('Not used by Blog post and Page')
  const bar = page.getByTestId('og-save-bar')
  await expect(bar).toContainText(/\d+ published pages get a new picture/) // before anything is saved
  // The way back to the default, next to the field; and Discard for everything.
  await tool.getByRole('button', { name: 'Use the default: Background' }).click()
  await expect(background).toHaveValue('')
  await background.fill('#fdf6e3')
  // The templates are another view of the page: what is not saved stays.
  await tool.getByTestId('og-open-templates').click()
  await expect(tool.getByRole('heading', { level: 1, name: 'Templates' })).toBeVisible()
  await expect(bar).toContainText('Unsaved changes on Share images')
  await tool.getByRole('link', { name: 'Share images' }).first().click()
  await expect(background.or(tool.getByRole('button', { name: 'Change for cards only' }))).not.toHaveCount(0)
  await bar.getByRole('button', { name: 'Discard' }).click()
  await expect(bar.getByRole('button', { name: 'Save' })).toBeDisabled()
  await noOverflow(page)
})

test('the list: code owns a row, a template for one type, a list page on and off, one save', async ({ page, api }) => {
  try {
    const tool = await openPage(page)
    const post = tool.getByTestId('og-type-post')
    await expect(post.getByText('Set in code')).toBeVisible()
    await expect(post.getByRole('switch', { name: 'Cards for Blog post' })).toBeDisabled()
    // Its template starts with the one of the schema and can be changed: in the list, or with a click in All templates.
    await expect(post.getByRole('combobox')).toContainText('From the schema (Demo brand)')
    await pick(page, 'Hello world')
    const preview = tool.getByTestId('og-preview')
    await expect(tool.getByTestId('og-preview-meta')).toContainText('Template: Demo brand, from the schema.')
    await preview.getByRole('button', { name: 'Change template' }).click()
    await expect(tool.getByTestId('og-all-hint')).toHaveText('Click a template to use it for Blog post.')
    await tool.getByTestId('og-all-templates').getByRole('button', { name: /Split/ }).click()
    await expect(post.getByRole('combobox')).toContainText('Split')
    await expect(tool.getByTestId('og-preview-meta')).toContainText('Template: Split, set for Blog post.')
    await expect(page.getByTestId('og-save-bar')).toContainText(/\d+ published pages get a new picture/)
    await preview.getByRole('button', { name: 'Use the one from the schema' }).click()
    await expect(post.getByRole('combobox')).toContainText('From the schema (Demo brand)')
    await expect(page.getByTestId('og-save-bar').getByRole('button', { name: 'Save' })).toBeDisabled()
    await preview.getByRole('radio', { name: 'Card' }).click()
    await expect(tool.getByTestId('og-where')).toContainText(/private types? never gets? cards/)
    await expect(tool.getByTestId('og-type-jobApplication')).toHaveCount(0)
    // Types without an address wait behind one line that says why.
    await expect(tool.getByTestId('og-type-siteSettings')).toHaveCount(0)
    await tool.getByTestId('og-more-types').click()
    await expect(tool.getByTestId('og-type-siteSettings')).toBeVisible()
    await expect(tool.getByText('Nobody can share a page without an address.')).toBeVisible()
    // A template for one type: the preview goes to a page of the type.
    await tool.getByRole('combobox', { name: 'Template of Policy' }).click()
    await page.getByRole('option', { name: 'Split' }).click()
    await expect(tool.getByTestId('og-preview-meta')).toContainText('Template: Split, set for Policy.')
    await loaded(tool.getByTestId('og-card'))
    // A page without a document.
    const topics = tool.getByTestId('og-page-archive:topic')
    await expect(topics).toContainText('No cards')
    await topics.getByRole('switch', { name: 'Card for Topic list' }).click()
    await expect(tool.getByTestId('og-preview-doc')).toContainText('Topic list')
    await loaded(tool.getByTestId('og-card'))
    await page.getByTestId('og-save-bar').getByRole('button', { name: 'Save' }).click()
    await expect(page.getByTestId('og-save-bar').getByRole('button', { name: 'Save' })).toBeDisabled()
    const stored = (await overview(api)).settings.project
    expect(stored.typeTemplates).toContainEqual({ type: 'policy', template: 'split' })
    expect(stored.cardPages).toContainEqual({ page: 'archive:topic' })
    // All templates at once; a click takes one.
    await pick(page, 'Topic list')
    await tool.getByRole('radio', { name: 'All templates' }).click()
    await tool.getByTestId('og-all-templates').getByRole('button', { name: /Minimal/ }).click()
    await expect(topics.getByRole('combobox')).toContainText('Minimal')
    await page.getByTestId('og-save-bar').getByRole('button', { name: 'Discard' }).click()
    await expect(topics.getByRole('combobox')).toContainText('Default (Standard)')
  } finally {
    const now = (await overview(api)).settings.project
    await put(api, { typeTemplates: (now.typeTemplates ?? []).filter((r: { type: string }) => r.type !== 'policy'), cardPages: (now.cardPages ?? []).filter((r: { page: string }) => r.page !== 'archive:topic') })
  }
})

test('two people: a stale save says what the other one changed, and keeps both choices open', async ({ page, api }) => {
  const own = (await overview(api)).settings.project.template ?? null
  try {
    const tool = await openPage(page)
    await tool.getByRole('combobox', { name: 'Default template' }).click()
    await page.getByRole('option', { name: 'Minimal' }).click()
    await put(api, { template: 'banner' })
    const save = page.getByTestId('og-save-bar').getByRole('button', { name: 'Save' })
    await save.click()
    const conflict = tool.getByTestId('og-conflict')
    await expect(conflict).toContainText('They changed the default template.')
    expect((await overview(api)).settings.project.template).toBe('banner')
    await conflict.getByRole('button', { name: 'Take theirs' }).click()
    await expect(tool.getByRole('combobox', { name: 'Default template' })).toContainText('Banner')
    await expect(save).toBeDisabled()
  } finally { await put(api, { template: own }) }
})

test('a long page title is cut in the page picker, and the picker works with the keyboard', async ({ page, api }) => {
  const slug = uid('long-')
  await createDoc(api, 'page', { title: { en: `A remarkably long document title that keeps going and going so it would not fit ${slug}` }, slug: { _type: 'slug', current: slug }, _sites: ['main'] })
  await openPage(page)
  const doc = page.getByTestId('og-preview-doc')
  await doc.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.type(slug)
  await expect(page.getByRole('option', { name: new RegExp(slug) })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(doc).toHaveAttribute('title', new RegExp(slug)) // the full title on hover
  expect(await doc.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await noOverflow(page)
})

test('add a Google font (download stubbed) and use it as the body font', async ({ page }) => {
  let installs = 0
  await page.route('**/plugins/seo/*/cards/fonts/google**', async (route) => {
    installs++
    expect(route.request().postDataJSON().family).toBe('Playfair Display')
    await route.fulfill({ json: { dryRun: false, family: 'Playfair Display', installed: true, dataset: 'production', files: [{ weight: 400, asset: 'file-e2e-400', from: 400 }, { weight: 700, asset: 'file-e2e-700', from: 700 }], substituted: [] } })
  })
  // After the install, the overview lists the family (the stub did not really store it).
  await page.route('**/plugins/seo/*/cards/templates**', async (route) => {
    const res = await route.fetch()
    const json = await res.json()
    if (installs) json.googleFonts.installed = [...json.googleFonts.installed, { family: 'Playfair Display', source: 'google', inDataset: true, weights: { 400: 400, 700: 700 }, assets: [], datasets: ['production'] }]
    await route.fulfill({ response: res, json })
  })
  const tool = await openPage(page)
  await tool.getByRole('button', { name: 'Change for cards only' }).click()
  await tool.locator('#og-bodyFont').click()
  await page.getByRole('option', { name: 'Add a Google font…' }).click()
  const dialog = page.getByTestId('og-google-fonts')
  await expect(dialog.getByRole('link', { name: /fonts\.google\.com/ })).toHaveAttribute('href', 'https://fonts.google.com')
  await dialog.getByLabel('Font family').fill('playfair')
  await dialog.getByRole('radio', { name: /^Playfair Display/ }).click()
  await dialog.getByRole('button', { name: 'Download and use' }).click()
  await expect(dialog).toBeHidden()
  expect(installs).toBe(1)
  await expect(tool.locator('#og-bodyFont')).toContainText('Playfair Display')
  await expect(page.getByTestId('og-save-bar')).toContainText('Unsaved changes')
  await page.getByTestId('og-save-bar').getByRole('button', { name: 'Discard' }).click()
})

test('the builder: a new template from the row of a type, a field block, the keyboard, use, change and delete', async ({ page, api }) => {
  const title = uid('Card ')
  const name = title.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  try {
    let tool = await openPage(page)
    await tool.getByRole('combobox', { name: 'Template of Policy' }).click()
    await page.getByRole('option', { name: 'New template…' }).click()
    await page.getByTestId('og-start-minimal').click()
    await expect(tool.getByRole('heading', { level: 1, name: 'New template for Policy' })).toBeVisible()
    await loaded(tool.getByTestId('og-card').first())
    // Without a name nothing is saved, and the name field says so.
    const save = page.getByRole('button', { name: 'Save and use for Policy' })
    await save.click()
    await expect(tool.getByText('Give the template a name.')).toBeVisible()
    await tool.getByRole('textbox', { name: 'Name', exact: true }).fill(title)
    // A field block: only public fields of the type.
    const before = await tool.getByTestId('og-card').first().getAttribute('src')
    await tool.getByTestId('og-add-middle').click()
    await page.getByRole('menuitem', { name: /^Field/ }).click()
    await save.click()
    await expect(tool.getByText('Field: choose a field, or remove the block.')).toBeVisible()
    await tool.getByRole('combobox', { name: 'Field' }).click()
    await page.getByRole('option').first().click()
    await expect(tool.getByText('The template is not saved')).toHaveCount(0) // the edit answers it
    await tool.getByLabel('Before it').fill('About: ')
    await expect.poll(() => tool.getByTestId('og-card').first().getAttribute('src'), { timeout: 10_000 }).not.toBe(before)
    // Alt and the arrows move a block, also into another part of the card; the title stays in the middle.
    const blocks = tool.getByTestId('og-blocks')
    const order = () => blocks.getByRole('treeitem').evaluateAll((l) => l.map((x) => x.getAttribute('aria-label')))
    await blocks.getByRole('treeitem', { name: 'Logo' }).focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(order).toEqual(['Top', 'Short line', 'Middle', 'Small line', 'Title', 'Description', 'Field', 'Logo', 'Bottom', 'Website name', 'Website address'])
    // The arrows walk to the title: the tree gives a moved row its focus back a frame later, so a focus() from here could lose it.
    for (const next of ['Field', 'Description', 'Title']) { await page.keyboard.press('ArrowUp'); await expect(blocks.getByRole('treeitem', { name: next })).toBeFocused() }
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(async () => (await order()).slice(2, 5)).toEqual(['Middle', 'Title', 'Small line'])
    await expect(blocks.getByRole('treeitem', { name: 'Title' })).toBeFocused()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(page.getByText('The title needs more than one line, so it stands in the middle.')).toBeVisible()
    await save.click()
    await expect(tool.getByRole('heading', { level: 1 })).toContainText(title)
    await expect(tool.getByText('Used by Policy')).toBeVisible()
    const stored = (await overview(api)).templates.find((t: { name: string }) => t.name === name)
    expect(stored.usedBy.types).toEqual([expect.objectContaining({ type: 'policy' })])
    expect(stored.layout.middle.at(-2)).toMatchObject({ block: 'field', before: 'About: ' })
    // A change says how many live pages it reaches; leaving asks.
    await tool.getByRole('radio', { name: 'Accent' }).click()
    await expect(page.getByTestId('og-save-bar')).toContainText(/Saving changes the card of \d+ published pages/)
    await tool.getByRole('link', { name: 'Templates' }).click()
    await expect(page.getByRole('alertdialog').or(page.getByRole('dialog'))).toContainText('Leave without saving?')
    await page.getByRole('button', { name: 'Cancel' }).click()
    // Somebody else saves the same template first.
    const theirs = await api.put(`${base}/cards/templates/${name}`, { data: { title, layout: { ...stored.layout, image: { place: 'right', size: 'third' } }, revision: stored.revision } })
    expect(theirs.ok(), await theirs.text()).toBe(true)
    await page.getByRole('button', { name: 'Save template' }).click()
    await expect(tool.getByTestId('og-template-conflict')).toBeVisible()
    await tool.getByRole('button', { name: 'Take their version' }).click()
    await expect(tool.getByRole('combobox', { name: 'Picture' })).toContainText('On the right')
    // Deleting says who uses it and what they get.
    await tool.getByRole('link', { name: 'Templates' }).click()
    tool = page.getByTestId('og-tool')
    await tool.getByRole('button', { name: `More for ${title}` }).click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    const dialog = page.getByTestId('og-delete-template')
    await expect(dialog).toContainText('Used by Policy.')
    await expect(dialog).toContainText('the default template (Standard)')
    await dialog.getByRole('button', { name: 'Delete template' }).click()
    await expect(tool.getByTestId(`og-template-${name}`)).toHaveCount(0)
    await noOverflow(page)
  } finally {
    await dropTemplate(api, name)
    const now = (await overview(api)).settings.project
    await put(api, { typeTemplates: (now.typeTemplates ?? []).filter((r: { type: string }) => r.type !== 'policy') })
  }
})

test('redraw a type: it says how many pages change first, then their pictures have new addresses', async ({ page, api }) => {
  const tool = await openPage(page)
  await tool.getByRole('button', { name: 'Policy', exact: true }).click()
  await expect(tool.getByTestId('og-preview-doc')).toContainText('Policy')
  await tool.getByRole('button', { name: 'Redraw…' }).click()
  const dialog = page.getByTestId('og-redraw')
  await expect(dialog.getByTestId('og-redraw-count')).toHaveText('1 page gets a new picture address.')
  await dialog.getByRole('radio', { name: /All Policy/ }).click()
  await expect(dialog.getByTestId('og-redraw-count')).toHaveText(/^\d+ pages get a new picture address\.$/)
  const ids = (await (await api.post(`/p/${PID}/v1/data/query/production`, { data: { query: '*[_type == "policy"][0]{_id}', perspective: 'published' } })).json()).result
  const address = async () => (await (await api.get(`${base}/share?dataset=production&id=${ids._id}&perspective=published`)).json()).image.url
  const old = await address()
  await dialog.getByRole('button', { name: /^Redraw \d+ pages$/ }).click()
  await expect(dialog).toBeHidden()
  expect(await address()).not.toBe(old)
})

test('an editor sees the page and changes nothing on it', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: seeded.url, storageState: undefined })
  expect((await context.request.post('/v1/auth/login', { data: { email: 'mira@example.com', password: 'demo' } })).ok()).toBe(true)
  const page = await context.newPage()
  const tool = await openPage(page)
  await expect(tool.getByText('You can look, not change')).toBeVisible()
  await expect(tool.getByRole('combobox', { name: 'Default template' })).toBeDisabled()
  await expect(tool.getByRole('switch', { name: 'Cards for Topic' })).toBeDisabled()
  await expect(tool.getByRole('link', { name: 'Edit brand' })).toHaveCount(0)
  await expect(page.getByTestId('og-save-bar')).toHaveCount(0)
  await tool.getByTestId('og-open-templates').click()
  await expect(tool.getByTestId('og-template-standard')).toBeVisible()
  await expect(tool.getByRole('button', { name: /New template|Make a copy|^Change/ })).toHaveCount(0)
  await openPage(page, '?template=person')
  await expect(page.getByText('Only an admin changes templates')).toBeVisible()
  await context.close()
})

test('the Share image tab: the card, a picture of its own and back, a new address, where the texts come from', async ({ page, api }) => {
  const slug = uid('share-')
  const title = `Share card ${slug}`
  const id = await createDoc(api, 'page', { title: { en: title }, slug: { _type: 'slug', current: slug }, _sites: ['main'] }, { publish: true })
  await openDoc(page, 'page', id)
  await page.getByRole('tab', { name: 'Share image' }).click()
  const view = page.getByTestId('og-view')
  const facebook = view.getByRole('figure', { name: 'Facebook and LinkedIn card preview' })
  await loaded(facebook.getByRole('img'))
  await expect(view.getByTestId('og-picture-state')).toHaveText('This is what networks get now.')
  // The whole picture, with what a person does with it.
  await loaded(view.getByTestId('og-whole-image'))
  await expect(view.getByTestId('og-picture-size')).toContainText('1200 × 630')
  // Its full size opens in the Studio, not in a new tab.
  await view.getByRole('button', { name: 'Open full size' }).click()
  await loaded(page.getByTestId('og-full-size').getByRole('img', { name: 'Share image' }))
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('og-full-size')).toHaveCount(0)
  await expect(view.getByTestId('og-picture')).toContainText('Demo brand')
  await expect(view.getByTestId('og-texts')).toContainText(title)
  await expect(view.getByTestId('og-texts')).toContainText('The name of the type')
  // Every network at once; chat apps show a small square.
  await expect(view.getByRole('figure', { name: 'X card preview' })).toBeVisible()
  await expect(view.getByRole('figure', { name: 'Chat app card preview' })).toBeVisible()
  // A new address for the same picture.
  const card = await facebook.getByRole('img').getAttribute('src')
  await view.getByRole('button', { name: 'Redraw', exact: true }).click()
  await expect(page.getByText('The picture has a new address')).toBeVisible()
  await expect.poll(() => facebook.getByRole('img').getAttribute('src'), { timeout: 10_000 }).not.toBe(card)
  // An own picture, from the media library.
  await view.getByRole('radio', { name: 'Own picture' }).click()
  await view.getByTestId('og-picture').getByRole('button', { name: 'Choose the share picture' }).click()
  await page.getByText("Michael's Gate").first().click()
  await expect(facebook).toHaveAttribute('data-picture', 'own', { timeout: 15_000 })
  await expect(view.getByTestId('og-picture-size')).toHaveText('1200 × 630 JPG')
  await view.getByRole('button', { name: 'Open full size' }).click()
  await loaded(page.getByTestId('og-full-size').getByRole('img', { name: 'Share image' }))
  await page.keyboard.press('ArrowRight')
  // The original in its own size, not the 1200 pixels that networks get.
  await expect.poll(() => page.getByTestId('og-full-size').getByRole('img', { name: 'Original photo' }).evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 20_000 }).toBeGreaterThan(1200)
  await page.keyboard.press('Escape')
  await expect(view.getByTestId('og-picture-state')).toHaveText('With your unpublished changes. Networks see them after you publish.')
  await expect(view.getByTestId('og-picture')).toContainText('Publish to use it.')
  // Looking at the other side takes nothing away; the button does.
  await view.getByRole('radio', { name: 'Drawn card' }).click()
  await expect(view.getByText('Your own picture is still used.')).toBeVisible()
  await view.getByRole('button', { name: 'Use the drawn card' }).click()
  await expect(facebook).toHaveAttribute('data-picture', 'card', { timeout: 15_000 })
  await noOverflow(page)
})

test('what networks show: both document tabs show the picture of the metadata, and the card says what it leaves out', async ({ page, api }) => {
  const slug = uid('networks-')
  const id = await createDoc(api, 'page', { title: { en: `Launch day 🚀 ${slug}` }, slug: { _type: 'slug', current: slug }, _sites: ['main'] }, { publish: true })
  await openDoc(page, 'page', id)
  await page.getByRole('tab', { name: 'Share image' }).click()
  const networks = page.getByTestId('og-networks')
  const facebook = networks.getByRole('figure', { name: 'Facebook and LinkedIn card preview' })
  await expect(facebook).toHaveAttribute('data-picture', 'card')
  await loaded(facebook.getByRole('img'))
  await expect(page.getByTestId('og-notes')).toContainText('🚀')
  await noOverflow(page)
  await expect(networks.getByRole('figure', { name: 'X card preview' })).toHaveAttribute('data-picture', 'card')
  const shown = await facebook.getByRole('img').getAttribute('src')
  await page.getByRole('tab', { name: 'SEO analysis' }).click()
  const analysis = page.getByRole('figure', { name: 'Facebook and LinkedIn card preview' })
  await loaded(analysis.getByRole('img'))
  expect(await analysis.getByRole('img').getAttribute('src')).toBe(shown)
})

test('what networks show: a private dataset says why there is no picture', async ({ page, api }) => {
  const slug = uid('hidden-')
  const id = await createDoc(api, 'page', { title: { en: slug }, slug: { _type: 'slug', current: slug }, _sites: ['main'] })
  await page.route('**/plugins/seo/*/share?**', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), image: null, x: null, noPicture: { code: 'private_dataset', message: 'The dataset is private', hint: 'Make the dataset public.' } } })
  })
  await openDoc(page, 'page', id)
  await page.getByRole('tab', { name: 'Share image' }).click()
  await expect(page.getByTestId('seo-no-picture')).toContainText('Networks get no picture for this page')
  await expect(page.getByTestId('og-networks').getByText('No picture: private dataset').first()).toBeVisible()
  await expect(page.getByTestId('og-picture-state')).toHaveCount(0)
})
