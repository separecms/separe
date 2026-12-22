// WS-T (TES-246): the Translations page: jobs, review, glossary. Runs at desktop and 375 px. No machine
// translation provider is called: jobs use the "agent" provider, and the test submits the agent's work over the API.
import { test, expect, uid, groq, createDoc, studio, PID, sidebarTool } from '../support/fixtures.ts'
import type { APIRequestContext, Page } from '@playwright/test'

const T = `/v1/projects/${PID}/translation`

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

/** Start an agent job for one post and submit its translation like an MCP agent would. */
async function translatedDraft(api: APIRequestContext, title: string) {
  const author = await groq(api, '*[_type == "author"][0]._id')
  const id = await createDoc(api, 'post', { title, slug: uid('tr-'), publishedAt: '2026-11-02T09:00:00Z', author: { _type: 'reference', _ref: author }, _lang: 'en', _sites: ['main'] }, { publish: true })
  const job = await (await api.post(`${T}/jobs`, { data: { ids: [id], targetLocales: ['de'], provider: 'agent' } })).json()
  expect(job.id, JSON.stringify(job)).toBeTruthy()
  await expect.poll(async () => (await (await api.get(`${T}/jobs/${job.id}`)).json()).status).toBe('waiting')
  const work = await (await api.get(`${T}/work?job=${job.id}`)).json()
  const item = work.items[0]
  const translations = Object.fromEntries(item.segments.map((s: { id: string; text: string }) => [s.id, `DE ${s.text}`]))
  const sub = await api.post(`${T}/jobs/${job.id}/submit`, { data: { documentId: id, locale: 'de', translations } })
  expect(sub.ok(), await sub.text()).toBeTruthy()
  return { id, jobId: job.id as string }
}

test('translations page: tabs, new job estimate, glossary term', async ({ page, isMobile }) => {
  await page.goto(studio(''))
  // TES-641: one row of tabs (Status, Jobs, Review, Glossary, Dictionary, then Settings); the jobs are translations/jobs.
  if (!isMobile) {
    await (await sidebarTool(page, 'translations')).click() // TES-822: a row of the sidebar or an item of More
    await page.getByTestId('translations-tab-jobs').click()
  } else await page.goto(studio('/translations/jobs'))
  await expect(page).toHaveURL(/\/translations\/jobs$/)
  await expect(page.getByRole('heading', { name: 'Translation jobs' })).toBeVisible()
  const strip = page.getByRole('tablist', { name: 'Translations' })
  await expect(strip.getByRole('tab')).toHaveText([/Status/, /Jobs/, /Review/, /Glossary/, /Dictionary/, /Settings/]) // TES-824: Settings last, for admins
  await expect(page.getByRole('tablist')).toHaveCount(1)
  await noHorizontalScroll(page)

  await page.getByTestId('new-job').click()
  const dialog = page.getByTestId('new-job-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Provider' }).click()
  await page.getByRole('option', { name: /Agent \(MCP\)/ }).click()
  await dialog.getByRole('button', { name: 'Estimate' }).click()
  await expect(dialog.getByTestId('job-estimate')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await page.getByRole('tab', { name: /Glossary/ }).click()
  await expect(page).toHaveURL(/\/translations\/glossary$/)
  const term = uid('Brand')
  await page.getByTestId('translation-hub').getByRole('button', { name: 'Add term' }).first().click()
  const td = page.getByTestId('term-dialog')
  await td.getByLabel('Term').fill(term)
  await td.getByRole('switch', { name: 'Do not translate' }).click()
  await td.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('glossary-tab').getByText(term)).toBeVisible()
  await noHorizontalScroll(page)

  // TES-517: translation memory and XLIFF are gone (no Memory tab, no Export or Import).
  await expect(page.getByRole('tab', { name: /Memory/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Import' })).toHaveCount(0)
})

test('review queue: accept keeps the agent translation as a draft; publish is its own confirmed step', async ({ page, api }) => {
  const title = uid('Review me ')
  const { id } = await translatedDraft(api, title)
  await page.goto(studio('/translations/review'))
  const queue = page.getByTestId('review-queue')
  await expect(queue.getByRole('link', { name: title, exact: true })).toBeVisible()
  await noHorizontalScroll(page)
  await queue.getByRole('button', { name: new RegExp(`^Accept .*${title}.*\\(de\\)`) }).click()
  await expect(page.getByText('Accepted 1 translation')).toBeVisible()
  await expect(queue.getByRole('button', { name: new RegExp(`^Accept .*${title}`) })).toHaveCount(0)
  expect(await groq(api, '*[_translationOf == $id && _lang == "de"][0].title', 'published', { id })).toBeNull()

  // TES-936: the job's page still publishes the accepted draft, after a dialog that checked it.
  await page.goto(studio('/translations/jobs'))
  await page.getByRole('link', { name: new RegExp('post|Blog', 'i') }).first().click()
  const item = page.getByTestId('job-item').filter({ hasText: title })
  await expect(item.getByTestId('job-item-status')).toHaveText('Accepted, not published')
  await item.getByRole('button', { name: /^Publish / }).click()
  await page.getByTestId('translations-publish-confirm').click()
  await expect.poll(() => groq(api, '*[_translationOf == $id && _lang == "de"][0].title', 'published', { id })).toBe(`DE ${title}`)
  await expect(item.getByTestId('job-item-status')).toHaveText('Accepted')
})
