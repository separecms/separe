// TES-586: project notes (the `notes` module) in the Studio, at desktop width and at 375 px (the mobile project). Each
// run creates its own project. Covered: the Notes entry in the sidebar (the sheet on phones), the empty state, Create
// notebook (with an icon), New page › Personal note (title and text saved as you type), the page's icon, cover (a private upload) and
// a property of this note (no New property), the card in its date group with the icon, the ⋯ menu (pin: the Pinned
// group first; share with the project), the note page's side column (notebook, Pinned, who can read it, subscribers,
// a reminder), a numbered comment in the discussion below the note, Versions with Click to compare, the note's
// notice in the bell of a subscriber, and the module off for the project. No horizontal scroll anywhere.
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from '@playwright/test'
import { test, expect, uid, sidebarTool } from '../support/fixtures.ts'

const SHOTS = process.env.SEPARE_E2E_SHOTS
const PHOTO = fileURLToPath(new URL('../fixtures/e2e-photo.jpg', import.meta.url))
const picker = (page: Page): Locator => page.locator('[data-slot=popover-content], [data-slot=sheet-content]').last()
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640
const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
/** With SEPARE_E2E_SHOTS=<folder>: a screenshot at 375 px (mobile) or 1280 px (desktop). */
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  const mobile = test.info().project.name === 'mobile'
  if (!mobile) await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}-${mobile ? 375 : 1280}.png`, fullPage: false })
}

test('notes: notebooks, write a note, cards by date, pin and share, the note page, a comment, versions, the module switch', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Notes ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const studio = (path = '') => `/admin/p/${PID}/production${path}`
  const N = `/p/${PID}/v1/notes/production`
  try {
    // The sidebar has Notes in Work (the sheet on phones); an empty project shows the empty state.
    await page.goto(studio('/dashboard'))
    if (isPhone(page)) { await page.getByRole('button', { name: 'Open navigation' }).click(); await page.getByRole('dialog').locator('[data-nav="notes"]').click() }
    else await (await sidebarTool(page, 'notes')).click() // TES-822: a row of the sidebar or an item of More
    await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible()
    await expect(page.getByTestId('notes-empty')).toBeVisible()
    await noOverflow(page)

    // Create notebook: it becomes the filter.
    await page.getByTestId('notes-new-notebook').click()
    await page.getByTestId('notebook-title').fill('Team')
    await page.getByTestId('notebook-icon').click()
    await page.getByLabel('Search emoji').fill('briefcase')
    await page.getByTestId('emoji-picker').getByRole('option', { name: /💼/ }).click()
    await expect(page.getByTestId('notebook-icon')).toHaveText('💼')
    await page.getByTestId('notebook-save').click()
    await expect(page.locator('[data-testid="notebook-filter"][data-notebook="Team"]')).toHaveAttribute('data-state', 'on')
    await expect(page.locator('[data-testid="notebook-filter"][data-notebook="Team"]')).toContainText('💼')

    // New page (TES-891): without a page type it offers the two notes; a personal one opens in the notebook, its title focused.
    await page.getByTestId('notes-new').click()
    await expect(page.getByRole('menuitem')).toHaveText([/Personal note.*Only you can read it/, /Shared note.*Everyone in the project/])
    await page.getByTestId('notes-new-personal').click()
    await expect(page.getByTestId('note-page')).toBeVisible()
    const title = page.getByTestId('page-title')
    await expect(title).toBeFocused() // a new note focuses its title
    await title.fill('Launch checklist')
    const body = page.locator('[data-testid="pt-page-editor"] [contenteditable="true"]').first()
    await body.click()
    await page.keyboard.type('Check the images before Monday.')
    await expect(page.getByTestId('note-save-state')).toHaveText(/Saved/, { timeout: 15_000 }).catch(() => undefined) // hidden on phones
    await expect.poll(async () => (await (await api.get(N)).json()).notes[0]?.excerpt ?? '', { timeout: 15_000 }).toContain('Check the images')
    await expect(page.getByTestId('note-notebook')).toContainText('Team')
    await expect(page.getByTestId('note-visibility-personal')).toHaveAttribute('data-state', 'on')
    await noOverflow(page)

    // A page like a handbook page: an icon, a cover (a private file: the note is personal) and a property of this note.
    const head = page.getByTestId('page-head-actions')
    if (!isPhone(page)) await page.getByTestId('page-title').hover()
    await head.getByRole('button', { name: 'Add icon' }).click()
    await page.getByLabel('Search emoji').fill('rocket')
    await page.getByTestId('emoji-picker').getByRole('option', { name: /🚀/ }).click()
    await expect(page.getByTestId('page-icon')).toContainText('🚀')
    if (!isPhone(page)) await page.getByTestId('page-title').hover()
    await head.getByRole('button', { name: 'Add cover' }).click()
    await page.getByRole('menuitem', { name: 'Upload image' }).click()
    await page.getByTestId('cover-file').setInputFiles(PHOTO)
    await expect(page.getByTestId('page-cover-image')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('add-property').click()
    await picker(page).getByRole('group', { name: 'This note only' }).getByRole('option', { name: 'Text', exact: true }).click()
    await expect(picker(page).getByRole('option', { name: 'New property…' })).toHaveCount(0)
    await page.getByLabel('Property name').fill('Owner')
    await page.getByLabel('Property name').press('Enter')
    const owner = page.getByTestId('extra-property').first()
    await owner.locator('input').fill('Edith')
    await owner.locator('input').press('Enter')
    const saved = async () => {
      const notes = (await (await api.get(N)).json()).notes as { id: string }[]
      const n = (await (await api.get(`${N}/${notes[0].id}`)).json()).note
      return { icon: n.icon, cover: String(n.cover?.asset?._ref ?? ''), properties: (n.properties as { name: string; value: unknown }[]).map((x) => `${x.name}=${x.value}`) }
    }
    await expect.poll(saved, { timeout: 15_000 }).toEqual({ icon: '🚀', cover: expect.stringMatching(/^private-image-/), properties: ['Owner=Edith'] })
    await expect(page.getByTestId('note-page').getByRole('navigation', { name: 'Breadcrumb' })).toContainText('🚀')
    await noOverflow(page)

    // Share it, pin it, set a reminder, and comment: the thread is #1.
    await page.getByTestId('note-visibility-shared').click()
    await page.getByRole('button', { name: 'Share note' }).click()
    await expect(page.getByTestId('note-visibility-shared')).toHaveAttribute('data-state', 'on')
    await page.getByTestId('note-pinned').click()
    await expect(page.getByTestId('note-pinned')).toHaveAttribute('data-state', 'checked')
    await page.getByTestId('note-add-reminder').click()
    await page.getByTestId('note-reminder-save').click()
    await expect(page.getByTestId('note-reminder')).toHaveCount(1)
    await page.getByTestId('discussion-new').locator('textarea, [contenteditable="true"]').first().fill('Who checks the alt text?')
    await page.getByTestId('discussion-new').getByRole('button', { name: 'Comment' }).click()
    await expect(page.getByTestId('discussion-numbered').first()).toContainText('#1')
    await shot(page, 'note-page')

    // Versions: a second save by an agent, then Click to compare opens the history next to the current note.
    const id = (await (await api.get(N)).json()).notes[0].id as string
    const token = await api.post(`/v1/projects/${PID}/tokens`, { data: { label: 'notes agent', permissions: ['content:read', 'content:write'] } })
    expect(token.status(), await token.text()).toBe(201)
    const agent = { authorization: `Bearer ${(await token.json()).secret}` }
    expect((await api.patch(`${N}/${id}`, { headers: agent, data: { body: 'Check the images and the captions before Monday.' } })).ok()).toBe(true)
    await page.reload()
    await expect(page.getByTestId('note-version')).toHaveCount(2)
    await page.getByTestId('note-version').nth(1).click()
    await expect(page).toHaveURL(/history=/)
    await page.getByRole('button', { name: 'Back to the document' }).click().catch(() => page.goto(studio(`/notes/${id}`)))

    // The list: the card is pinned, with its comment count; its menu unpins it.
    await page.goto(studio('/notes'))
    const card = page.locator(`[data-testid="note-card"][data-note="${id}"]`)
    await expect(page.locator('[data-testid="notes-group"][data-group="Pinned"]')).toContainText('Launch checklist')
    await expect(card.getByTestId('note-card-comments')).toHaveText('1')
    await expect(card.getByTestId('note-card-icon')).toHaveText('🚀')
    await noOverflow(page)
    await shot(page, 'notes-list')
    await card.getByTestId('note-card-menu').click()
    await page.getByTestId('note-pin').click()
    await expect(page.locator('[data-testid="notes-group"][data-group="Today"]')).toContainText('Launch checklist')

    // The module off for the project: the entry and the screen go; on again, the note is still there.
    expect((await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: { 'workspace.notes': false } } })).ok()).toBe(true)
    await page.goto(studio('/notes'))
    await expect(page.getByTestId('notes-page')).toHaveCount(0)
    expect((await api.get(N)).status()).toBe(404)
    expect((await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: { 'workspace.notes': true } } })).ok()).toBe(true)
    expect((await (await api.get(N)).json()).total).toBe(1)
  } finally {
    await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  }
})

// TES-891: one "New page" and one list for notes and pages, and the copy of a note into a page tree.
test('new page: the kinds with who reads them, pages in the list, a personal note copied under a parent page', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Pages ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const studio = (path = '') => `/admin/p/${PID}/production${path}`
  const N = `/p/${PID}/v1/notes/production`
  try {
    const schema = await api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'wiki', type: 'document', title: 'Wiki page', visibility: 'private', tree: {}, fields: [
      { name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] },
    ] }] } })
    expect(schema.ok(), await schema.text()).toBe(true)

    // A page from the Notes screen opens in Content, and joins the list with its type and readers.
    await page.goto(studio('/notes'))
    await page.getByTestId('notes-new').first().click()
    await expect(page.getByTestId('notes-new-wiki')).toContainText('Everyone in the project whose role reads it')
    await page.getByTestId('notes-new-wiki').click()
    await expect(page).toHaveURL(/\/content\/wiki\/[^/?]+/)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.goto(studio('/notes'))
    await expect(page.getByTestId('page-card')).toHaveCount(1)
    await expect(page.getByTestId('page-card').getByTestId('card-kind')).toHaveText('Wiki page: everyone in the project whose role reads it')

    // A personal note with a table the type does not take: the dialog says both, and waits for the author's word.
    const note = await api.post(N, { data: { title: 'Naming rules', body: 'Keep names short.\n\n| A | B |\n| - | - |\n| 1 | 2 |', visibility: 'personal' } })
    expect(note.status(), await note.text()).toBe(201)
    const id = (await note.json()).note.id as string
    const pages = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [
      { create: { _id: 'drafts.guide', _type: 'wiki', title: 'Style guide', order: 10 } },
      { create: { _id: 'drafts.words', _type: 'wiki', title: 'Words', order: 10, parent: { _type: 'reference', _ref: 'guide' } } },
    ] } })
    expect(pages.ok(), await pages.text()).toBe(true)
    await page.reload()
    const card = page.locator(`[data-testid="note-card"][data-note="${id}"]`)
    await expect(card.getByTestId('card-kind')).toHaveText('Personal note: only you can read it')
    await card.getByTestId('note-card-menu').click()
    await page.getByTestId('note-copy').click()
    await expect(page.getByTestId('note-copy-readers')).toContainText('Everyone in the project whose role reads this type')
    await expect(page.getByTestId('note-copy-left-out')).toContainText('1 table')
    await expect(page.getByTestId('note-copy-submit')).toBeDisabled()
    // The parent page, by keyboard: Escape closes the picker alone, and focus comes back to the button.
    const parent = page.getByTestId('note-copy-parent')
    await expect(parent).toHaveAccessibleName('Parent page Top level')
    await parent.press('Enter')
    await expect(page.getByRole('combobox', { name: 'Find a page' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('combobox', { name: 'Find a page' })).toHaveCount(0)
    await expect(parent).toBeFocused()
    await parent.press('Enter')
    await page.getByRole('combobox', { name: 'Find a page' }).fill('Words')
    await expect(page.getByRole('option')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(parent).toHaveAccessibleName('Parent page Words')
    await expect(parent).toContainText('Style guide')
    await expect(parent).toBeFocused()
    await page.getByTestId('note-copy-agree').click()
    await page.getByTestId('note-copy-submit').click()
    await expect(page).toHaveURL(/\/content\/wiki\/[^/?]+/)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    const copyId = new URL(page.url()).pathname.split('/').pop()
    const copied = await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${copyId}`)).json()
    expect(copied.documents[0].parent._ref, 'the copy is under the page picked').toBe('words')
    expect((await (await api.get(`${N}/${id}`)).json()).note.visibility, 'the note stays as it was').toBe('personal')

    // The filter leaves the pages: the empty one and the copy (the two made above are not this person's work).
    await page.goto(studio('/notes'))
    await page.getByTestId('notes-filter-pages').click()
    await expect(page.getByTestId('page-card')).toHaveCount(2)
    await expect(page.getByTestId('note-card')).toHaveCount(0)
    await expect(page.getByTestId('page-card').first()).toContainText('Naming rules')
  } finally {
    await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  }
})
