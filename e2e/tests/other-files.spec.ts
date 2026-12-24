// TES-587: Media › Attachments at 1440 and 375 px. The Library / Attachments switch (which never moves), the filter bar, the sources of the demo (comment
// attachments, form uploads), the person filter, the side sheet with a preview and "Used in", copy to the library, a
// delete with its dry run, the orphans report (the demo's refused CV; cancelled, so it stays), Media › Storage by
// source, and Server admin › Database & storage › Stored files. Each test makes what it changes (its own unsent upload), so the seed stays.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid, studio, PID } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => Math.max(...[document.documentElement, ...document.querySelectorAll('[data-testid=media-page]')].map((el) => el.scrollWidth - el.clientWidth)))
  expect(overflow).toBeLessThanOrEqual(1)
}
/** An unsent comment upload of the demo admin on a handbook page: it shows as "Not sent". */
async function pendingUpload(api: APIRequestContext, name: string): Promise<string> {
  const res = await api.post(`/p/${PID}/v1/comments/production/attachments?documentId=handbook-onboarding&filename=${encodeURIComponent(name)}`, { data: png(24, 16), headers: { 'content-type': 'application/octet-stream' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  return (await res.json()).attachment.id as string
}

test('the switch, the sources, a file in the side sheet and the person filter', async ({ page }) => {
  await page.goto(studio('/media'))
  await page.getByTestId('media-switch-other').click()
  await expect(page).toHaveURL(/files=other/)
  const list = page.getByTestId('other-files-list')
  await expect(list).toBeVisible()
  await noHorizontalScroll(page)

  // The pane lists where the files came from; the text above the list explains the source that is shown.
  const sources = page.getByTestId('attachment-sources')
  const about = page.getByTestId('attachments-about')
  await expect(sources.locator('[aria-current="true"]')).toContainText('All attachments')
  await expect(about).toContainText('came with a comment, a discussion, a form or a private document')
  await sources.getByRole('button', { name: /^Comment attachments/ }).click()
  await expect(page).toHaveURL(/of\.source=comments/)
  await expect(sources.locator('[aria-current="true"]')).toContainText('Comment attachments')
  await expect(about).toContainText('Files attached to comments')
  await expect(list.locator('tbody tr[data-source="forms"]')).toHaveCount(0)
  await sources.getByRole('button', { name: /^All attachments/ }).click()
  await expect(page).not.toHaveURL(/of\.source/)

  // Form uploads only: the brief a visitor sent with the consultation form.
  // The filter bar is the library's: Filter, a chip per filter.
  await page.getByTestId('add-filter').click()
  await page.getByTestId('filter-dim-source').click()
  await expect(page.getByRole('option', { name: /Comment attachments/ })).toBeVisible()
  await page.getByRole('option', { name: /Form uploads/ }).click()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByTestId('filter-chip-source')).toContainText('Form uploads')
  await expect(page).toHaveURL(/of\.source=forms/)
  const row = list.locator('tr', { hasText: 'tatra-outdoor-brief.pdf' })
  await expect(row).toBeVisible()
  await row.getByText('tatra-outdoor-brief.pdf').click()
  const sheet = page.getByTestId('other-file-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Website visitor')).toBeVisible()
  await expect(sheet.locator('iframe[title^="PDF"]')).toBeVisible()
  await expect(sheet.getByRole('link', { name: /Consultation requests/ })).toHaveAttribute('href', /\/submissions\/consultation\//)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()

  // Files of this person: the CV of Sofia's application, nothing else.
  await page.getByTestId('filter-chip-source').getByRole('button', { name: /^Remove filter/ }).click()
  await page.getByTestId('add-filter').click()
  await page.getByTestId('filter-dim-person').click()
  await page.getByLabel('Files of this person').fill('sofia.rossi@example.com')
  await page.getByRole('button', { name: 'Show files' }).click()
  await expect(page).toHaveURL(/of\.person=sofia/)
  await expect(list.locator('tbody tr')).toHaveCount(1)
  await expect(list).toContainText('sofia-rossi-cv.pdf')
  await expect(page.getByTestId('filter-chip-person')).toContainText('sofia.rossi@example.com')
  await noHorizontalScroll(page)
  await page.getByTestId('list-clear-filters').click()
  await expect(page).not.toHaveURL(/of\.person/)
})

test('Library and Attachments: the switch, the search and the filters stay where they are', async ({ page }) => {
  for (const width of [1024, 1100, 1280, 1680]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(studio('/media'))
    const at = async () => {
      const box = async (l: ReturnType<Page['locator']>) => { const b = (await l.boundingBox())!; return [Math.round(b.x), Math.round(b.y)] }
      return { tabs: await box(page.getByTestId('media-files-switch')), search: await box(page.getByRole('searchbox').or(page.getByRole('textbox', { name: /^Search (assets|attachments)$/ })).first()) }
    }
    await expect(page.getByTestId('media-header')).toBeVisible()
    const library = await at()
    await page.getByTestId('media-switch-other').click()
    await expect(page.getByTestId('other-files-header')).toBeVisible()
    expect(await at(), `${width} px`).toEqual(library)
    await page.getByTestId('media-switch-library').click()
    await expect(page.getByTestId('media-header')).toBeVisible()
    expect(await at(), `${width} px, back`).toEqual(library)
  }
})

test('copy to the library and delete with a dry run', async ({ page, api }) => {
  const name = `note-${uid()}.png`
  const id = await pendingUpload(api, name)
  await page.goto(studio(`/media?files=other&of.q=${encodeURIComponent(name)}`))
  const list = page.getByTestId('other-files-list')
  const row = list.locator('tr', { hasText: name })
  await expect(row).toBeVisible()

  // Copy to the library: a library asset in no folder, with alt text.
  await row.getByRole('checkbox').click()
  await page.getByTestId('bulk-copy').click()
  const copy = page.getByTestId('copy-to-library-dialog')
  await expect(copy.getByText('Private asset')).toBeVisible()
  await copy.getByLabel(/Media library/).click()
  await expect(copy.getByText('This makes a private file public')).toBeVisible()
  await copy.getByLabel('Alt text').fill('A small test square')
  await copy.getByTestId('copy-submit').click()
  await expect(page.getByText(/Copied 1 file to the media library/)).toBeVisible()
  const lib = await (await api.get(`/p/${PID}/v1/assets/production?search=${encodeURIComponent(name)}`)).json()
  expect(lib.assets.some((a: { altText?: string }) => a.altText === 'A small test square')).toBeTruthy()

  // Delete: the dialog shows the dry run and the source's rule; the row goes. (On a phone the toast lies over the bar.)
  await page.getByTestId('bulk-delete').dispatchEvent('click')
  const del = page.getByTestId('delete-files-dialog')
  await expect(del.getByText(/1 file goes/)).toBeVisible()
  await expect(del.getByText(/Comment attachments:/)).toBeVisible()
  await del.getByTestId('delete-files-confirm').click()
  await expect(page.getByText(/Deleted 1 file/)).toBeVisible()
  await expect(list.locator('tr', { hasText: name })).toHaveCount(0)
  const gone = await api.get(`/v1/projects/${PID}/files/${encodeURIComponent(`comments:production:${id}`)}`)
  expect(gone.status()).toBe(404)
})

test('the orphans report lists the refused CV; storage by source in Media › Storage and Server admin', async ({ page }) => {
  await page.goto(studio('/media?files=other'))
  await page.getByTestId('orphans-open').click()
  const sheet = page.getByTestId('orphans-sheet')
  await expect(sheet.getByTestId('orphans-list').locator('li')).toHaveCount(1)
  await expect(sheet.getByText(/Form upload or private file/)).toBeVisible()
  // Clean up asks first; cancelled here, so the demo keeps its orphan.
  await sheet.getByTestId('orphans-clean').click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('orphaned file')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(sheet.getByTestId('orphans-list').locator('li')).toHaveCount(1)
  await page.keyboard.press('Escape')

  await page.goto(studio('/media?view=storage'))
  await expect(page.getByTestId('source-usage')).toContainText('Comment attachments')
  await expect(page.getByTestId('source-usage')).toContainText('Form uploads')
  await noHorizontalScroll(page)

  await page.goto('/admin/instance/database/files')
  await expect(page.getByTestId('instance-storage')).toBeVisible()
  await expect(page.getByTestId('instance-storage-projects')).toContainText('Demo site')
})
