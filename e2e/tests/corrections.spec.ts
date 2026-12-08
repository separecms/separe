// TES-567: the corrections and updates log in the Studio (the demo's posts have options.corrections: true). The first
// publish of a post does not ask; publishing a changed, published post asks "What changed?"; "Minor change, no note"
// adds nothing and Cancel publishes nothing; a note is added and published in one write and shows in the post's
// Corrections and updates list, which adds, edits and removes notes. Desktop and 375 px, without horizontal scroll.
// Fields are selected by role (a field's comment button shares its label).
import type { Page } from '@playwright/test'
import { test, expect, uid, groq, createDoc, openDoc, PID } from '../support/fixtures.ts'

const post = (title: string) => ({ title, slug: { _type: 'slug', current: title.toLowerCase().replace(/[^a-z0-9]+/g, '-') }, author: 'ada-lovelace', _lang: 'en', _sites: ['main'] })
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'horizontal overflow').toBeLessThanOrEqual(1)

test('the first publish does not ask; a changed republish asks; Minor change adds nothing; a note is published with the post', async ({ page, api }) => {
  const id = await createDoc(api, 'post', post(uid('Corrected ')))
  await openDoc(page, 'post', id)
  const footer = page.getByTestId('editor-footer')
  const prompt = page.getByTestId('what-changed')
  await footer.getByTestId('publish-button').click()
  await expect(footer.getByText('Published', { exact: true })).toBeVisible()
  await expect(prompt).toHaveCount(0)

  // A typo fix: Minor change, no note.
  const title = page.getByRole('textbox', { name: 'Title', exact: true })
  await title.fill(`${await title.inputValue()} (typo)`)
  await saved(page)
  await footer.getByTestId('publish-button').click()
  await expect(prompt).toBeVisible()
  await expect(prompt.getByRole('radio', { name: 'Update' })).toBeChecked()
  await expect(prompt.getByTestId('what-changed-publish')).toBeDisabled()
  await noOverflow(page)
  await prompt.getByTestId('what-changed-minor').click()
  await expect(prompt).toHaveCount(0)
  await expect.poll(() => groq(api, `*[_id == "${id}"][0].title`)).toMatch(/\(typo\)$/)
  expect(await groq(api, `*[_id == "${id}"][0].corrections`)).toBeNull()

  // Cancel publishes nothing.
  await title.fill(`${await title.inputValue()}, fixed`)
  await saved(page)
  await footer.getByTestId('publish-button').click()
  await prompt.getByRole('button', { name: 'Cancel' }).click()
  await expect(prompt).toHaveCount(0)
  await expect(footer.getByText('Changed', { exact: true })).toBeVisible()

  // A note: the kind, the text, Publish with note (from the keyboard).
  await footer.getByTestId('publish-button').click()
  await prompt.getByRole('radio', { name: 'Correction' }).click()
  const text = prompt.getByRole('textbox', { name: 'What changed' })
  await text.fill('An earlier version gave the wrong date for the launch. It is on 3 March.')
  await text.press('ControlOrMeta+Enter')
  await expect(prompt).toHaveCount(0)
  await expect.poll(() => groq(api, `*[_id == "${id}"][0].corrections[0].text`)).toBe('An earlier version gave the wrong date for the launch. It is on 3 March.')
  expect(await groq(api, `*[_id == "${id}"][0].corrections[0].kind`)).toBe('correction')
  expect(await groq(api, `*[_id == "${id}"][0].title`)).toMatch(/, fixed$/)
  expect(await groq(api, `*[_id == "drafts.${id}"][0]`, 'raw')).toBeNull()

  // The note is in the post's list.
  const list = page.getByTestId('corrections-input')
  await expect(list.getByTestId('correction-item')).toHaveCount(1)
  await expect(list.getByTestId('correction-item')).toContainText('Correction')
  await expect(list.getByTestId('correction-item')).toContainText('wrong date for the launch')
})

test('the Corrections and updates list adds, edits and removes notes in the draft', async ({ page, api }) => {
  const id = await createDoc(api, 'post', post(uid('Logged ')), { publish: true })
  await openDoc(page, 'post', id)
  const list = page.getByTestId('corrections-input')
  await list.scrollIntoViewIfNeeded()
  await expect(list).toContainText('No corrections or updates yet')

  await list.getByTestId('correction-add').click()
  const add = page.getByRole('dialog', { name: 'Add a note' })
  await add.getByRole('radio', { name: 'Clarification' }).click()
  await add.getByRole('textbox', { name: 'What changed' }).fill('We made the second paragraph clearer.')
  await noOverflow(page)
  await add.getByTestId('correction-save').click()
  await expect(list.getByTestId('correction-item')).toHaveCount(1)
  await expect(list.getByTestId('correction-item')).toContainText('Clarification')
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].corrections[0].kind`, 'raw')).toBe('clarification')
  await noOverflow(page)

  await list.getByRole('button', { name: /^Edit the clarification/ }).click()
  const edit = page.getByRole('dialog', { name: 'Edit note' })
  await edit.getByRole('textbox', { name: 'What changed' }).fill('We made the second paragraph shorter.')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(list).toContainText('shorter')
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].corrections[0].text`, 'raw')).toBe('We made the second paragraph shorter.')

  await list.getByRole('button', { name: /^Remove the clarification/ }).click()
  await expect(list.getByTestId('correction-item')).toHaveCount(0)
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].corrections`, 'raw')).toBeNull()
})

test('TES-688 Schedule… with an optional note: folded by default, added to the draft dated the scheduled time', async ({ page, api }) => {
  const id = await createDoc(api, 'post', post(uid('Scheduled note ')), { publish: true })
  await openDoc(page, 'post', id)
  const title = page.getByRole('textbox', { name: 'Title', exact: true })
  await title.fill(`${await title.inputValue()}, updated`)
  await saved(page)
  await page.getByTestId('editor-footer').getByTestId('publish-menu').click()
  await page.getByTestId('schedule-item').click()
  const dialog = page.getByRole('dialog', { name: 'Schedule this document' })
  await dialog.getByLabel('Time zone').click()
  await page.getByRole('option', { name: 'UTC', exact: true }).click()
  await dialog.getByLabel('Date', { exact: true }).fill('2031-06-01')
  await dialog.getByLabel('Time', { exact: true }).fill('09:30')
  const note = dialog.getByTestId('optional-note')
  await expect(note.getByRole('textbox', { name: 'What changed' })).toHaveCount(0)
  await note.getByTestId('optional-note-toggle').click()
  await note.getByRole('textbox', { name: 'What changed' }).fill('Added the results of the second round.')
  await noOverflow(page)
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].corrections[0]{ kind, text, date }`, 'raw'))
    .toEqual({ kind: 'update', text: 'Added the results of the second round.', date: '2031-06-01T09:30:00.000Z' })
  expect(await groq(api, `*[_id == "${id}"][0].corrections`, 'raw')).toBeNull()
  await expect(page.getByTestId('corrections-input').getByTestId('correction-item')).toHaveCount(1)
  // Cancel the pending schedule (the demo project is shared).
  const pending = (await (await api.get(`/p/${PID}/v1/schedules/production?documentId=${id}&state=scheduled`)).json()).schedules as { id: string }[]
  expect(pending).toHaveLength(1)
  for (const s of pending) expect((await api.delete(`/p/${PID}/v1/schedules/production/${s.id}`)).ok()).toBeTruthy()
})
