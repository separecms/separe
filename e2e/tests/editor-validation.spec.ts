// TES-884 (owner): the editor counts what the document list counts as soon as a document loads, a new one included:
// on the tabs, the collapsed sidebar's rail and Validation, whose panel lists every error. TES-468 (owner, held in
// TES-884): a new, blank document stays quiet on its fields: a field shows its errors once it is edited, and every
// field once Publish is tried; any other document shows them at once. A required field reads "Byline is required"
// (its title). TES-472: the Validation panel names fields by their titles, with the path as a second line for people
// who work on the schema. A new document (+ New) opens with the cursor in its title, and the activity log calls it
// "an untitled blog post" until it has a title.
import { test, expect, createDoc, openDoc, PID, seeded, allFields, studio } from '../support/fixtures.ts'

const validation = (page: import('@playwright/test').Page) => page.getByRole('button', { name: /^Validation: / })

test('editor: a blank post counts its errors at once, stays quiet on its fields until Publish is tried, in plain words', async ({ page, api }) => {
  const id = await createDoc(api, 'post', {})
  await openDoc(page, 'post', id)
  // Before any edit or publish: Validation is a header button with the count, and the tabs carry their counts.
  await expect(validation(page)).toHaveAttribute('aria-label', /Validation: [1-9]\d* errors/)
  const allTab = page.getByRole('tab', { name: 'All fields', exact: true })
  await expect(allTab.getByTestId('tab-errors')).toHaveText(/^[1-9]\d*$/)
  await expect(allTab).toHaveAccessibleDescription(/^[1-9]\d* errors?$/)
  await allFields(page) // the plain form (the post is an article)
  const form = page.locator('[data-editor-form]')
  // The fields stay quiet: no "Required" under them yet.
  await expect(form.getByText('Required', { exact: true })).toHaveCount(0)

  // The panel lists every error, each field by its title; a required one reads "<Title> is required".
  await validation(page).click()
  const byline = page.getByTestId('validation-issue').filter({ has: page.getByTestId('validation-issue-field').filter({ hasText: /^Byline$/ }) }) // TES-569: the post's author field is the byline
  await expect(byline.getByTestId('validation-issue-message')).toHaveText('Byline is required')
  await expect(byline.locator('.font-mono')).toHaveText('author')
  await page.keyboard.press('Escape')
  await expect(form.getByText('Required', { exact: true })).toHaveCount(0) // opening the panel is not trying to publish

  // Trying to publish (Publish is disabled, its tooltip names the reason) shows every error on its field.
  await page.getByTestId('publish-button').locator('..').click()
  await expect.poll(() => form.getByText('Required', { exact: true }).count()).toBeGreaterThan(1)
})

test('editor: an edited field of a blank post shows its own error; the others stay quiet', async ({ page, api }) => {
  const id = await createDoc(api, 'post', {})
  await openDoc(page, 'post', id)
  await allFields(page) // the plain form (the post is an article)
  const form = page.locator('[data-editor-form]')
  const title = page.getByLabel('Title', { exact: true })
  await title.fill('Draft title')
  await title.fill('')
  // The slug follows the title, so it was written and emptied with it: both say Required, the other fields stay quiet.
  await expect(form.getByText('Required', { exact: true })).toHaveCount(2, { timeout: 15_000 })
  await expect(form.locator('[data-path="author"]').getByText('Required', { exact: true })).toHaveCount(0)
})

test('editor: + New opens the new post with the cursor in its title; the activity log calls it an untitled blog post', async ({ page, api }) => {
  const LIST = '/content/collections/post'
  await page.goto(studio(LIST))
  await page.getByTestId('database-new').click()
  await expect(page).toHaveURL(new RegExp(`${LIST}/[^/?]+`))
  const id = new URL(page.url()).pathname.split('/').pop()!.replace(/^drafts\./, '')
  try {
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    // The post opens on its writing canvas: the title there has the focus (not <body>), wherever it sits in the form.
    await expect(page.getByTestId('article-canvas').getByTestId('page-title')).toBeFocused()
    // What the list counts shows here at once.
    await expect(validation(page)).toHaveAttribute('aria-label', /Validation: [1-9]\d* errors/)
    // A collapsed sidebar counts the errors of the fields it holds (the byline is there).
    if (await page.getByTestId('editor-sidebar-rail').isVisible()) await expect(page.getByTestId('editor-sidebar-errors')).toHaveText(/^[1-9]\d*$/)
    // Typing goes straight into the title.
    await page.keyboard.type('First minute')
    await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
    // The creation was logged before the title existed: by the type, not the id.
    await page.goto(studio(`${LIST}/${id}?history=activity`))
    const created = page.getByTestId('document-activity-row').and(page.locator('[data-action="document.created"]'))
    await expect(created).toContainText('Created an untitled blog post')
    await expect(created).not.toContainText(id)
  } finally {
    await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ delete: { id } }, { delete: { id: `drafts.${id}` } }] } })
  }
})

test('editor: a document that is not new shows its Required errors right away', async ({ page, api }) => {
  // Saved again after it was created: not blank, so nothing is hidden.
  const id = await createDoc(api, 'post', { title: 'Has no author' })
  await new Promise((r) => setTimeout(r, 5))
  await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: 'Edited after creation' } } }] } })
  await openDoc(page, 'post', id)
  await expect(validation(page)).toHaveAttribute('aria-label', /Validation: [1-9]\d* errors/)
})

// TES-748: the required marker matches what blocks publishing. The published date is filled by the first publish, and
// the alt text of an image that is not chosen is not checked; the byline blocks. Publish stays disabled while typing.
test('editor: required markers match what blocks publishing; Publish does not flicker while typing', async ({ page, api }) => {
  const id = await createDoc(api, 'post', { title: 'Markers' })
  await new Promise((r) => setTimeout(r, 5))
  await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: 'Edited after creation' } } }] } })
  await openDoc(page, 'post', id)
  // The post is an article (a canvas and a sidebar): All fields is its plain form, every field with its marker.
  await allFields(page)
  const form = page.locator('[data-editor-form]')
  const marker = (path: string) => form.locator(`[data-path="${path}"]`).first().locator('[aria-label="required"]').first()
  await expect(marker('author')).toBeVisible()
  await expect(marker('title')).toBeVisible()
  // TES-826: the publish date is the footer's date control, not a form field (it has no Required marker to show).
  await expect(form.locator('[data-path="publishedAt"]')).toHaveCount(0)
  await expect(page.getByTestId('publish-date')).toBeVisible()
  await expect(form.locator('[data-path="mainImage.alt"] [aria-label="required"]')).toHaveCount(0)

  // Typing in another field: Publish stays disabled (the byline is still missing) through every save.
  const publish = page.getByTestId('publish-button')
  await expect(publish).toBeDisabled()
  await page.evaluate(() => {
    const b = document.querySelector('[data-testid="publish-button"]') as HTMLButtonElement
    ;(window as unknown as { __enabled: number }).__enabled = 0
    new MutationObserver(() => { if (!b.disabled) (window as unknown as { __enabled: number }).__enabled++ }).observe(b, { attributes: true, attributeFilter: ['disabled'] })
  })
  const title = page.getByLabel('Title', { exact: true })
  await title.click()
  await title.pressSequentially(' and more', { delay: 40 })
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await page.waitForTimeout(800)
  expect(await page.evaluate(() => (window as unknown as { __enabled: number }).__enabled)).toBe(0)
  await expect(publish).toBeDisabled()
})

// TES-748: jumping to a field scrolls only the form. A switch's hidden input (Radix) used to overflow the form's scroll
// container, so scrollIntoView also moved the `overflow: hidden` panes above it and cut off the document header.
test('editor: clicking a validation issue scrolls only the form; the header stays in view', async ({ page, api }) => {
  const id = await createDoc(api, 'post', { title: 'Jump to the byline' })
  await new Promise((r) => setTimeout(r, 5))
  await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: 'Edited after creation' } } }] } })
  await openDoc(page, 'post', id)
  await allFields(page) // the plain form (the post is an article)
  await validation(page).click()
  await page.getByTestId('validation-issue').filter({ hasText: 'Byline' }).click()
  const form = page.locator('[data-editor-form]')
  await expect.poll(() => form.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await page.waitForTimeout(600) // a smooth scroll settles
  const scrolled = await form.evaluate((el) => {
    const out: string[] = []
    for (let a = el.parentElement; a; a = a.parentElement) {
      const o = getComputedStyle(a).overflowY
      if ((o === 'hidden' || o === 'clip') && a.scrollTop !== 0) out.push(`${a.tagName}.${a.className} scrollTop=${a.scrollTop}`)
    }
    return out
  })
  expect(scrolled).toEqual([])
  const header = page.locator('header').filter({ has: page.getByTestId('editor-toolbar') })
  const box = await header.boundingBox()
  const pane = await page.locator('[data-desk-pane="flex"]').boundingBox()
  expect(box && pane && box.y >= pane.y - 0.5).toBe(true)
  await expect(header).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('editor-footer')).toBeInViewport({ ratio: 1 })
})

// TES-748, TES-750: the path of an issue is for people who work on the schema. An editor (Mira, no schema:write) sees
// the field's title and the message; an admin sees the path as well. Both get the path on hover (the button's title).
// TES-884: nobody sees a required field's hint (it names the field by its path, for agents): "Byline is required".
test('editor: the Validation panel shows the path only to people who edit the schema; required reads in plain words', async ({ page, api, browser }) => {
  const id = await createDoc(api, 'post', { title: 'No byline for the panel' })
  await new Promise((r) => setTimeout(r, 5))
  await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: 'Edited after creation' } } }] } })
  const byline = (p: import('@playwright/test').Page) => p.getByTestId('validation-issue').filter({ has: p.getByTestId('validation-issue-field').filter({ hasText: /^Byline$/ }) })

  // The admin (the default session) works on the schema: the path, and the message in plain words.
  await openDoc(page, 'post', id)
  await validation(page).click()
  await expect(byline(page)).toBeVisible()
  await expect(byline(page).getByTestId('validation-issue-path')).toHaveText('author')
  await expect(byline(page).getByTestId('validation-issue-message')).toHaveText('Byline is required')
  await expect(byline(page)).not.toContainText('author is a required ')

  // Mira is an editor of the demo project: the title and the message, no path and no developer hint.
  const viewport = test.info().project.use.viewport ?? undefined
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, ...(viewport ? { viewport } : {}) })
  try {
    expect((await context.request.post('/v1/auth/login', { data: { email: 'mira@example.com', password: 'demo' } })).ok()).toBe(true)
    const mira = await context.newPage()
    await openDoc(mira, 'post', id)
    await validation(mira).click()
    await expect(byline(mira)).toBeVisible()
    await expect(mira.getByTestId('validation-issue-path')).toHaveCount(0)
    await expect(byline(mira).getByTestId('validation-issue-message')).toHaveText('Byline is required')
    await expect(byline(mira)).not.toContainText('author is a required ')
    await expect(byline(mira).locator('button')).toHaveAttribute('title', 'author')
  } finally {
    await context.close()
  }
})
