// TES-009: the Presentation tool. The site (support/preview-site.ts) opens in draft mode through a POSTed token, its
// overlay outlines stega-encoded text, a click opens the field in the panel, edits refresh the frame, the perspective
// switch shows the published page, viewports change the frame width, foreign messages are ignored, and the editor's
// Preview menu opens a document's page here. Runs at desktop and 375 px (the panel stacks under the frame).
import { test, expect, uid, createDoc, groq, studio, PID } from '../support/fixtures.ts'

test('presentation: draft preview, click to edit, live refresh, perspectives, viewports', async ({ page, api }, info) => {
  const published = uid('Ada published ')
  const id = await createDoc(api, 'author', { name: published, role: 'Engineer' }, { publish: true })
  const draft = uid('Ada draft ')
  const edit = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { name: draft } } }] } })
  expect(edit.ok()).toBeTruthy()

  await page.goto(studio(`/presentation?preview=${encodeURIComponent(`/doc/${id}`)}`))
  const frame = page.frameLocator('iframe[title="Website preview"]')
  // Draft mode is on (the token was posted, not put in the URL) and the draft shows, with invisible stega markers.
  await expect(frame.locator('#mode')).toHaveText('draft · drafts')
  await expect(frame.locator('h1')).toContainText(draft)
  await expect(page.getByText('Visual editing connected')).toBeVisible()
  expect(await frame.locator('h1').textContent()).not.toBe(draft) // stega characters follow the visible text
  await expect(page.getByRole('textbox', { name: 'Page path' })).toHaveValue(`/doc/${id}`)

  // A message from another window (here: the Studio page itself) is ignored.
  await page.evaluate(() => window.postMessage({ source: 'separe-visual-editing', version: 1, type: 'focus', id: 'nope', docType: 'author', path: 'name' }, '*'))
  await expect(page).not.toHaveURL(/id=nope/)

  // Hover shows the field label; a click opens the document with the field focused.
  await frame.locator('h1').hover()
  await frame.locator('h1').click()
  await expect(page).toHaveURL(new RegExp(`id=${id}`))
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toHaveValue(draft)
  await expect(name).toBeFocused()
  await expect(page.getByRole('complementary', { name: 'Document' }).getByText('Name', { exact: true }).first()).toBeVisible()
  // TES-350: the editor header names the type above the title (the narrow panel used to hide it in "…").
  const titleBlock = page.getByRole('complementary', { name: 'Document' }).getByTestId('editor-title-block')
  await expect(titleBlock.getByRole('link', { name: 'Author' })).toBeVisible()
  await expect(titleBlock.getByTestId('editor-title')).toContainText(draft)

  // An edit in the panel refreshes the frame (live stream → refresh message → reload).
  const before = await frame.locator('#renders').textContent()
  const edited = uid('Ada edited ')
  await name.fill(edited)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect(frame.locator('h1')).toContainText(edited, { timeout: 15_000 })
  expect(await frame.locator('#renders').textContent()).not.toBe(before)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].name`, 'raw')).toBe(edited)

  // Perspective: published shows the published name.
  await page.getByRole('combobox', { name: 'Perspective' }).click()
  await page.getByRole('option', { name: 'Published' }).click()
  await expect(frame.locator('#mode')).toHaveText('draft · published')
  await expect(frame.locator('h1')).toContainText(published)
  await expect(page).toHaveURL(/perspective=published/)

  // Viewports change the frame width inside the page.
  // A phone has no viewport switch: the frame already has the phone's width.
  if (info.project.name === 'desktop') {
    await page.getByRole('radio', { name: 'Mobile (375 px)' }).click()
    await expect.poll(async () => Math.round((await page.locator('iframe[title="Website preview"]').boundingBox())!.width)).toBeLessThanOrEqual(375)
    expect(Math.round((await page.locator('iframe[title="Website preview"]').boundingBox())!.width)).toBe(375)
    await page.getByRole('radio', { name: 'Desktop' }).click()
    await expect.poll(async () => (await page.locator('iframe[title="Website preview"]').boundingBox())!.width).toBeGreaterThan(600)
  } else {
    await expect(page.getByRole('radio', { name: 'Mobile (375 px)' })).toBeHidden()
    // 375 px: no horizontal scroll, and the document panel stacks under the frame.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    const frameBox = (await page.locator('iframe[title="Website preview"]').boundingBox())!
    const panelBox = (await page.getByRole('complementary', { name: 'Document' }).boundingBox())!
    expect(panelBox.y).toBeGreaterThanOrEqual(frameBox.y + frameBox.height - 1)
  }
})

test('presentation: the editor\'s Preview menu opens the document\'s page side by side', async ({ page, api }) => {
  const post = await groq(api, '*[_type == "post" && "main" in _sites && defined(slug)][0]{_id, "title": separe::locale(title, "en")}')
  await page.goto(studio(`/content/post/${encodeURIComponent(post._id)}`))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await page.getByRole('button', { name: 'Preview' }).click()
  await page.getByRole('menuitem', { name: /Presentation/ }).click()
  await expect(page).toHaveURL(/\/presentation\?/)
  const frame = page.frameLocator('iframe[title="Website preview"]')
  await expect(frame.locator('h1')).toContainText(post.title)
  // The page's document is open in the panel.
  await expect(page.getByRole('complementary', { name: 'Document' }).getByRole('textbox').first()).toBeVisible()
})

test('presentation: opens on the site\'s home page when no page or document is given', async ({ page }) => {
  await page.goto(studio('/presentation'))
  await expect(page.getByText('Connect your website to preview it here')).toHaveCount(0)
  await expect(page.locator('iframe[title="Website preview"]')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Page path' })).toHaveValue('/')
})
