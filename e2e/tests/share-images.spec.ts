// 0.44 (TES-414): Share images (a part of SEO, on in the demo). The settings page with its live preview of a real document
// and the locks for what the schema owns, and the Share image view in the editor. Desktop and 375 px.
// 0.50: the redesigned page (explanations per setting, the preview's selects never overlap) and Google Fonts (the
// server's download is stubbed with page.route: no network).
import { test, expect, createDoc, openDoc, studio, uid } from '../support/fixtures.ts'

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const loaded = async (img: import('@playwright/test').Locator) => {
  await expect(img).toBeVisible()
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 20_000 }).toBe(1200)
}

test('share images: settings with locks, a live preview of a document, save and discard', async ({ page, api }) => {
  // The locks follow the previewed document's type, and the preview starts on the newest document, which in a full run
  // is often another spec's author or page: preview a post of this test's own.
  const title = uid('Share card post ')
  await createDoc(api, 'post', { title })
  await page.goto(studio('/plugins/seo/share-images'))
  const tool = page.getByTestId('og-tool')
  await tool.getByTestId('og-preview-doc').click()
  await page.getByRole('option', { name: new RegExp(title) }).click()
  await expect(tool.getByTestId('og-preview-doc')).toContainText(title)
  await expect(tool.getByRole('heading', { name: 'Share images' })).toBeVisible()
  await expect(page.getByTestId('tool-tabs').getByRole('link', { name: 'Share images' })).toHaveAttribute('aria-current', 'page') // TES-517: a tab of SEO
  await expect(tool.getByTestId('tool-settings')).toHaveCount(0) // its settings are edited here, not in Plugin settings
  await expect(tool.getByRole('region', { name: 'How share images work' })).toBeVisible()
  // The demo schema sets the template of posts and pages (options.og) and the template fixes the accent and heading font.
  const post = tool.getByTestId('og-type-post')
  await expect(post).toContainText('Demo brand')
  await expect(post.getByLabel(/Set in code/).first()).toBeVisible()
  await expect(tool.getByLabel('Accent colour')).toBeDisabled()
  await expect(tool.getByText('The eyebrow above the title and the short rule. In Split, the whole text panel.')).toBeVisible() // every setting says what it changes
  await expect(tool.getByRole('textbox', { name: 'Background', exact: true })).toBeEnabled()
  // The preview renders a real document's card, with its template and size.
  const card = tool.getByTestId('og-card')
  await loaded(card)
  await expect(tool.getByTestId('og-preview-meta')).toContainText('1200 × 630 JPEG')
  const before = await card.getAttribute('src')
  // An unsaved change re-renders the preview; Save and Discard follow the draft.
  await tool.getByRole('textbox', { name: 'Background', exact: true }).fill('#fdf6e3')
  await expect.poll(() => card.getAttribute('src'), { timeout: 10_000 }).not.toBe(before)
  expect(decodeURIComponent((await card.getAttribute('src')) ?? '')).toContain('"background":"#fdf6e3"')
  await loaded(card)
  const bar = page.getByTestId('og-save-bar')
  await expect(bar).toContainText('Unsaved changes')
  await expect(bar.getByRole('button', { name: 'Save changes' })).toBeEnabled()
  // Reset puts the default back.
  await tool.getByRole('button', { name: 'Reset background' }).click()
  await expect(tool.getByRole('textbox', { name: 'Background', exact: true })).toHaveValue('')
  await tool.getByRole('textbox', { name: 'Background', exact: true }).fill('#fdf6e3')
  await bar.getByRole('button', { name: 'Discard' }).click()
  await expect(bar.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  await expect(tool.getByRole('textbox', { name: 'Background', exact: true })).toHaveValue('')
  await expect(tool.getByText('Built in').first()).toBeVisible()
  await noOverflow(page)
})

test('share images: a long document title never makes the preview selects overlap', async ({ page, api }) => {
  const slug = uid('long-')
  const title = `A remarkably long document title that keeps going and going so the selects would collide ${slug}`
  await createDoc(api, 'page', { title: { en: title }, slug: { _type: 'slug', current: slug }, _sites: ['main'] })
  await page.goto(studio('/plugins/seo/share-images'))
  const doc = page.getByTestId('og-preview-doc')
  const template = page.getByTestId('og-preview-template')
  await doc.click()
  await page.getByRole('option', { name: new RegExp(slug) }).click()
  await expect(doc).toContainText('A remarkably long document title')
  await expect(doc).toHaveAttribute('title', new RegExp(slug)) // the full title on hover
  const a = (await doc.boundingBox())!
  const b = (await template.boundingBox())!
  const apart = a.x + a.width <= b.x + 0.5 || a.y + a.height <= b.y + 0.5 // side by side, or stacked at 375 px
  expect(apart, JSON.stringify({ a, b })).toBe(true)
  expect(await doc.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true) // truncated inside the trigger
  await noOverflow(page)
})

test('share images: add a Google font (download stubbed) and use it as the body font', async ({ page }) => {
  let installs = 0
  await page.route('**/plugins/seo/*/cards/fonts/google**', async (route) => {
    installs++
    const body = route.request().postDataJSON()
    expect(body.family).toBe('Playfair Display')
    await route.fulfill({ json: { dryRun: false, family: 'Playfair Display', installed: true, dataset: 'production', files: [{ weight: 400, asset: 'file-e2e-400', from: 400 }, { weight: 700, asset: 'file-e2e-700', from: 700 }], substituted: [] } })
  })
  // After the install, the overview lists the family (the stub did not really store it).
  await page.route('**/plugins/seo/*/cards/templates**', async (route) => {
    const res = await route.fetch()
    const json = await res.json()
    if (installs) json.googleFonts.installed = [...json.googleFonts.installed, { family: 'Playfair Display', source: 'google', inDataset: true, weights: { 400: 400, 700: 700 }, assets: [], datasets: ['production'] }]
    await route.fulfill({ response: res, json })
  })
  await page.goto(studio('/plugins/seo/share-images'))
  const tool = page.getByTestId('og-tool')
  await expect(tool.getByTestId('og-card')).toBeVisible()
  await tool.getByRole('button', { name: 'Add a Google font for the body font' }).click()
  const dialog = page.getByTestId('og-google-fonts')
  await expect(dialog.getByRole('link', { name: /fonts\.google\.com/ })).toHaveAttribute('href', 'https://fonts.google.com')
  await dialog.getByLabel('Font family').fill('playfair')
  await dialog.getByRole('radio', { name: /^Playfair Display/ }).click()
  await dialog.getByRole('button', { name: 'Download and use' }).click()
  await expect(dialog).toBeHidden()
  expect(installs).toBe(1)
  await expect(page.getByText('Playfair Display downloaded')).toBeVisible()
  await expect(tool.locator('#og-bodyFont')).toContainText('Playfair Display')
  await expect.poll(async () => decodeURIComponent((await tool.getByTestId('og-card').getAttribute('src')) ?? ''), { timeout: 10_000 }).toContain('"bodyFont":"Playfair')
  await expect(page.getByTestId('og-save-bar')).toContainText('Unsaved changes')
  await page.getByTestId('og-save-bar').getByRole('button', { name: 'Discard' }).click()
  await noOverflow(page)
})

test('share image view: the card of the open document, its values and where they come from', async ({ page, api }) => {
  const slug = uid('share-')
  const title = `Share card ${slug}`
  const id = await createDoc(api, 'page', { title: { en: title }, slug: { _type: 'slug', current: slug }, _sites: ['main'] }, { publish: true })
  await openDoc(page, 'page', id)
  await page.getByRole('tab', { name: 'Share image' }).click()
  const card = page.getByTestId('og-card')
  await loaded(card)
  await expect(page.getByText('demo-brand template')).toBeVisible()
  await expect(page.getByRole('cell', { name: title, exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Page', exact: true })).toBeVisible() // the eyebrow: the type title
  await expect(page.getByRole('button', { name: 'Copy card URL' })).toBeVisible()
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
  await expect(networks.getByRole('figure', { name: 'X card preview' })).toHaveAttribute('data-picture', 'card')
  await expect(page.getByTestId('og-picture-from')).toContainText('The picture is the generated card')
  await expect(page.getByTestId('og-notes')).toContainText('🚀')
  await noOverflow(page)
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
  await expect(page.getByTestId('og-picture-from')).toHaveCount(0)
})
