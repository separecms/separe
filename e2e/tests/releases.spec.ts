// TES-010: releases in the Studio: create a release, add a document from the editor and edit its version (the draft and
// the published document stay untouched), add documents from the release page (TES-827), the release detail (diff,
// validation), publish, and schedule / unschedule.
// Runs on desktop and at 375 px.
import { test, expect, studio, uid, groq, createDoc, openDoc, PID, editorControl } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const rel = (path = '') => `/p/${PID}/v1/releases/production${path}`

test('releases: add from the editor, edit the version, diff, publish', async ({ page, api }) => {
  const name = uid('Rel author ')
  const id = await createDoc(api, 'author', { name }, { publish: true })
  const title = uid('Release ')

  // Create the release from the Releases page.
  await page.goto(studio('/releases'))
  await expect(page.getByRole('heading', { name: 'Releases', exact: true })).toBeVisible()
  await noOverflow(page)
  await page.getByRole('button', { name: 'New release' }).click()
  const dialog = page.getByRole('dialog', { name: 'New release' })
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByRole('button', { name: 'Create release' }).click()
  await expect(page.getByRole('heading', { name: new RegExp(title) })).toBeVisible()
  await expect(page.getByText('No documents yet')).toBeVisible()
  const releaseId = decodeURIComponent(page.url().split('/').pop()!)

  // Add the document from the editor and edit its version.
  await openDoc(page, 'author', id)
  await editorControl(page, 'release')
  await page.getByRole('menuitem', { name: 'Add to release' }).click()
  await page.getByRole('menuitem', { name: title }).click()
  await expect(page.getByTestId('version-banner')).toContainText(`Editing the version in ${title}`)
  const field = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(field).toHaveValue(name)
  await field.fill(`${name} (spring)`)
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  await expect.poll(async () => (await (await api.get(rel(`/${releaseId}/documents/${id}`))).json()).document?.name).toBe(`${name} (spring)`)
  expect(await groq(api, `*[_id == "${id}"][0].name`)).toBe(name) // published untouched
  expect(await groq(api, `*[_id == "drafts.${id}"][0]`, 'raw')).toBeNull() // no draft was written
  // The release perspective shows the version.
  expect((await (await api.post(`/p/${PID}/v1/data/query/production`, { data: { query: `*[_id == "${id}"][0].name`, perspective: `release:${releaseId}` } })).json()).result).toBe(`${name} (spring)`)
  // Back to the draft perspective for the next specs of this browser context.
  await page.getByTestId('version-banner').getByRole('button', { name: 'Back to draft' }).click()
  await expect(page.getByTestId('version-banner')).toHaveCount(0)

  // Release detail: the document with its diff and validation.
  await page.goto(studio(`/releases/${releaseId}`))
  await expect(page.getByTestId('release-validation')).toContainText('Ready to publish')
  const docs = page.getByTestId('release-documents')
  await docs.getByRole('button', { name: new RegExp(`${name} \\(spring\\)`) }).click()
  const panel = page.getByTestId('version-panel')
  await expect(panel).toContainText('1 field changed, compared with the published version')
  await expect(panel).toContainText(`${name} (spring)`)
  await noOverflow(page)

  // Publish.
  await page.getByTestId('publish-release').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Publish release' }).click()
  await expect(page.getByText('Release published')).toBeVisible()
  await expect.poll(() => groq(api, `*[_id == "${id}"][0].name`)).toBe(`${name} (spring)`)
  await expect(page.getByRole('heading', { name: new RegExp(title) }).getByText('Published')).toBeVisible()
})

test('releases: schedule with a time zone, then unschedule', async ({ page, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Sched author ') }, { publish: true })
  const title = uid('Scheduled ')
  const actions = `/p/${PID}/v1/data/actions/production`
  const created = (await (await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title } }] } })).json()).releases[0]
  expect((await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, versionId: `versions.${created.id}.${id}`, patch: { set: { name: 'Night edition' } } }] } })).ok()).toBeTruthy()

  await page.goto(studio(`/releases/${created.id}`))
  await expect(page.getByTestId('release-validation')).toContainText('Ready to publish')
  await page.getByRole('button', { name: 'Schedule', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: new RegExp(`Schedule “${title}”`) })
  await dialog.getByLabel('Time zone').click()
  await page.getByRole('option', { name: 'Europe/Bratislava' }).click()
  await dialog.getByLabel('Date', { exact: true }).fill('2031-06-01')
  await dialog.getByLabel('Time', { exact: true }).fill('09:30')
  // TES-821: the summary is in the browser's zone and the Studio's format (CEST is UTC+2 in June).
  const local = await page.evaluate(() => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date('2031-06-01T07:30:00Z')))
  const summary = dialog.getByTestId('release-when-summary')
  await expect(summary).toContainText(local)
  await expect(summary).not.toContainText('UTC')
  await dialog.getByRole('button', { name: 'Schedule release' }).click()
  await expect(page.getByRole('heading', { name: new RegExp(title) }).getByText('Scheduled')).toBeVisible()
  const r = await (await api.get(rel(`/${created.id}`))).json()
  expect(r.state).toBe('scheduled')
  expect(r.publishAt).toBe('2031-06-01T07:30:00.000Z')
  expect(r.timezone).toBe('Europe/Bratislava')
  await noOverflow(page)

  await page.getByRole('button', { name: 'Unschedule' }).click()
  await expect(page.getByRole('heading', { name: new RegExp(title) }).getByText('Active')).toBeVisible()
  // The list shows it under Open.
  await page.goto(studio('/releases'))
  await expect(page.getByTestId('release-list').getByText(title)).toBeVisible()
})

// TES-748: the selected release stays selected across documents, but a document outside it opens as its draft with a
// quiet line (no banner), and the switcher says Draft; a document in it opens as its version.
test('releases: a document outside the selected release opens as its draft with a quiet note', async ({ page, api }) => {
  const actions = `/p/${PID}/v1/data/actions/production`
  const title = uid('Sticky ')
  const created = (await (await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title } }] } })).json()).releases[0]
  const inside = await createDoc(api, 'author', { name: uid('In release ') }, { publish: true })
  const outside = await createDoc(api, 'author', { name: uid('Outside ') }, { publish: true })
  expect((await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: inside, versionId: `versions.${created.id}.${inside}`, patch: { set: { name: 'Release name' } } }] } })).ok()).toBeTruthy()

  // Open the release's document from its page: that selects the release.
  await page.goto(studio(`/releases/${created.id}`))
  await page.getByTestId('release-documents').getByRole('button', { name: /Release name/ }).click()
  const panel = page.getByTestId('version-panel')
  await panel.getByRole('button', { name: /in the editor$/ }).click()
  await expect(page.getByTestId('version-banner')).toContainText(`Editing the version in ${title}`)

  await openDoc(page, 'author', outside)
  await expect(page.getByTestId('version-note')).toContainText(`Not in ${title}`)
  await expect(page.getByTestId('version-banner')).toHaveCount(0)
  await expect(page.getByTestId('editor-footer').getByTestId('publish-button')).toBeVisible() // the draft's controls, not "Open release"
  if (!(page.viewportSize()!.width < 640)) await expect(page.getByTestId('release-picker')).toHaveAttribute('aria-label', /^Editing: Published\./) // TES-820: a published document without a draft
  await noOverflow(page)

  // The release is still selected for its own documents; the × stops viewing it.
  await openDoc(page, 'author', inside)
  await expect(page.getByTestId('version-banner')).toContainText(`Editing the version in ${title}`)
  await openDoc(page, 'author', outside)
  await page.getByTestId('version-note-close').click()
  await expect(page.getByTestId('version-note')).toHaveCount(0)
  await openDoc(page, 'author', inside)
  await expect(page.getByTestId('version-banner')).toHaveCount(0)
})

// TES-748: "At a time" in the create dialog is a plan, and the dialog says so; the release page says it is not scheduled
// yet, and Schedule starts with the planned time.
test('releases: a planned time is not a schedule, and Schedule starts with it', async ({ page, api }) => {
  const title = uid('Planned ')
  await page.goto(studio('/releases'))
  await page.getByRole('button', { name: 'New release' }).click()
  const dialog = page.getByRole('dialog', { name: 'New release' })
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByText('At a time', { exact: true }).click()
  await expect(dialog.getByTestId('release-planned-note')).toContainText('Planned, not scheduled')
  await dialog.getByLabel('Date', { exact: true }).fill('2031-07-01')
  await dialog.getByLabel('Time', { exact: true }).fill('10:15')
  await expect(dialog).toContainText('Planned: ')
  await expect(dialog).not.toContainText('Publishes')
  await noOverflow(page)
  await dialog.getByRole('button', { name: 'Create release' }).click()
  await expect(page.getByRole('heading', { name: new RegExp(title) })).toBeVisible()
  await expect(page.getByTestId('release-planned')).toContainText('Not scheduled yet')
  await expect(page.getByText(/^release:/)).toHaveCount(0) // the perspective string is in the menu, for developers
  await noOverflow(page)

  // With a document in it, Schedule opens with the planned date and time.
  const releaseId = decodeURIComponent(page.url().split('/').pop()!)
  const id = await createDoc(api, 'author', { name: uid('Planned author ') }, { publish: true })
  const actions = `/p/${PID}/v1/data/actions/production`
  expect((await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, versionId: `versions.${releaseId}.${id}`, patch: { set: { name: 'Planned name' } } }] } })).ok()).toBeTruthy()
  await page.reload()
  await expect(page.getByTestId('release-validation')).toContainText('Ready to publish')
  await page.getByRole('button', { name: 'Schedule', exact: true }).click()
  const schedule = page.getByRole('dialog', { name: new RegExp(`Schedule “${title}”`) })
  await expect(schedule.getByLabel('Date', { exact: true })).toHaveValue('Jul 1, 2031')
  await expect(schedule.getByLabel('Time', { exact: true })).toHaveValue(/^10:15\sAM$/)
  await schedule.getByRole('button', { name: 'Schedule release' }).click()
  await expect(page.getByRole('heading', { name: new RegExp(title) }).getByText('Scheduled')).toBeVisible()
  await expect(page.getByTestId('release-planned')).toHaveCount(0)
})

// TES-827: Add documents on the release page: the document picker searches the documents the person may edit, picks
// several (keyboard and mouse), shows each one's status, and marks the documents already in the release.
test('releases: add documents from the release page', async ({ page, api }) => {
  const actions = `/p/${PID}/v1/data/actions/production`
  const tag = uid('Pickrel')
  const title = uid('Picked ')
  const created = (await (await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title } }] } })).json()).releases[0]
  const published = await createDoc(api, 'author', { name: `${tag} published` }, { publish: true })
  const draft = await createDoc(api, 'author', { name: `${tag} draft` })
  const inside = await createDoc(api, 'author', { name: `${tag} inside` }, { publish: true })

  // Empty release: one hint and the button.
  await page.goto(studio(`/releases/${created.id}`))
  await expect(page.getByText('No documents yet')).toBeVisible()
  await expect(page.getByText('Add documents, or add one from its editor with Add to release.')).toBeVisible()
  await page.getByTestId('add-documents').click()
  let dialog = page.getByRole('dialog', { name: 'Add documents' })
  const search = dialog.getByPlaceholder('Search documents…')
  await expect(search).toBeFocused()
  await search.fill(tag)
  const list = dialog.getByTestId('document-picker-list')
  await expect(list.locator(`[data-doc="${published}"]`)).toBeVisible()
  await expect(list.locator(`[data-doc="${draft}"] [data-testid="status-dot"]`)).toHaveAttribute('data-status', 'draft')
  await expect(list.locator(`[data-doc="${published}"] [data-testid="status-dot"]`)).toHaveAttribute('data-status', 'published')
  await expect(list).not.toHaveAttribute('aria-busy', 'true') // the rows of the answer, not the previous list's (TES-868)
  // Pick one with the mouse, then one with the keyboard; the list stays open, and a click again unpicks.
  await list.locator(`[data-doc="${inside}"]`).click()
  await list.locator(`[data-doc="${published}"]`).click()
  await list.locator(`[data-doc="${published}"]`).click()
  await expect(list.locator(`[data-doc="${published}"]`)).toHaveAttribute('aria-checked', 'false')
  await list.locator(`[data-doc="${published}"]`).click()
  await expect(dialog.getByTestId('add-documents-selected')).toContainText('2 documents selected')
  await dialog.getByTestId('add-documents-submit').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(`Added 2 documents to “${title}”`)).toBeVisible()
  await expect(page.getByTestId('release-documents').locator('li')).toHaveCount(2)

  // Again: the release's documents are marked and cannot be picked; the draft-only one goes in by the keyboard.
  await page.getByTestId('add-documents').click()
  dialog = page.getByRole('dialog', { name: 'Add documents' })
  await dialog.getByPlaceholder('Search documents…').fill(draft) // a typed id is listed first
  await expect(dialog.getByTestId('document-picker-list').locator('[data-testid="document-picker-option"]').first()).toHaveAttribute('data-doc', draft)
  await expect(dialog.getByTestId('document-picker-list')).not.toHaveAttribute('aria-busy', 'true') // the search for the id has its answer
  await page.keyboard.press('Enter')
  await expect(dialog.getByTestId('add-documents-submit')).toHaveText('Add 1 document')
  await dialog.getByPlaceholder('Search documents…').fill(tag)
  const marked = dialog.getByTestId('document-picker-list').locator(`[data-doc="${inside}"]`)
  await expect(marked).toContainText('In this release')
  await expect(marked).toHaveAttribute('aria-disabled', 'true')
  await dialog.getByTestId('add-documents-submit').click()
  await expect(page.getByTestId('release-documents').locator('li')).toHaveCount(3)
  const versions = (await (await api.get(rel(`/${created.id}`))).json()).documents.map((d: { id: string }) => d.id).sort()
  expect(versions).toEqual([published, draft, inside].sort())
  await noOverflow(page)
})

// TES-841: the release changes while the dialog is open (archived in another tab). Adding fails: the dialog stays with
// the server's message, the page behind shows the release as it is now, and Add stays off.
test('releases: adding to a release that changed meanwhile says why and refreshes the page', async ({ page, api }) => {
  const actions = `/p/${PID}/v1/data/actions/production`
  const title = uid('Changed ')
  const created = (await (await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title } }] } })).json()).releases[0]
  const doc = await createDoc(api, 'author', { name: uid('Changed author ') }, { publish: true })

  await page.goto(studio(`/releases/${created.id}`))
  await page.getByTestId('add-documents').click()
  const dialog = page.getByRole('dialog', { name: 'Add documents' })
  await dialog.getByPlaceholder('Search documents…').fill(doc)
  await dialog.getByTestId('document-picker-list').locator(`[data-doc="${doc}"]`).click()
  await expect(dialog.getByTestId('add-documents-submit')).toHaveText('Add 1 document')
  // Meanwhile, someone archives the release.
  const archived = await api.post(actions, { data: { actions: [{ actionType: 'sanity.action.release.archive', releaseId: created.id }] } })
  expect(archived.ok(), await archived.text()).toBe(true)
  await dialog.getByTestId('add-documents-submit').click()
  const error = dialog.getByTestId('add-documents-error')
  await expect(error).toContainText('Nothing was added')
  await expect(error).toContainText(`Release ${created.id} is archived`)
  await expect(error).toHaveAttribute('data-code', 'release_state')
  // The page behind is current at once (hidden from the accessibility tree while the dialog is open, so by its tag),
  // and the dialog does not offer to add again.
  await expect(page.locator('h1', { hasText: title })).toContainText('Archived')
  await expect(dialog.getByTestId('add-documents-submit')).toBeDisabled()
  await expect(dialog.getByTestId('add-documents-locked')).toHaveText("This release is archived now, so documents can't be added.")
  await expect(dialog.getByTestId('add-documents-selected')).toContainText('1 document selected') // the picks are kept
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('add-documents')).toHaveCount(0)
  await expect(page.getByText('It was archived before any document was added.')).toBeVisible()
})
