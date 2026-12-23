// 2026-11-16 (detail pages, batch B): processes that opened in side sheets have pages or full-width views of their own,
// with a shareable URL that survives a reload, a back link that keeps the list's filters and a not-found state:
// an automation run (/automations/<id>/runs/<run>), an automation's Versions tab (/automations/<id>/versions), a
// document's History (?history=…), a translation job (/translations/jobs/<id>) and a form's settings
// (/submissions/<form>/settings). Desktop and 375 px.
import { test, expect, uid, groq, createDoc, studio, PID, editorControl } from '../support/fixtures.ts'
import type { APIRequestContext, Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

/** A manual automation with one `set` step; saved twice (two versions) when `twice`. */
async function automation(api: APIRequestContext, opts: { twice?: boolean } = {}) {
  const id = uid('e2e-detail-')
  const definition = (title: string) => ({ id, title, trigger: { type: 'manual', on: ['automation'] }, steps: [{ id: 'remember', type: 'set', with: { note: 'from e2e' } }] })
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: definition(`Detail ${id}`) } })
  expect(res.ok(), await res.text()).toBeTruthy()
  if (opts.twice) {
    const again = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: definition(`Detail ${id} renamed`) } })
    expect(again.ok(), await again.text()).toBeTruthy()
  }
  return id
}

test('automation run: a page of its own; reload; back keeps the filters; not found', async ({ page, api }) => {
  const id = await automation(api)
  try {
    expect((await api.patch(`/v1/projects/${PID}/automations/${id}`, { data: { enabled: true } })).ok()).toBeTruthy()
    const started = await api.post(`/v1/projects/${PID}/automations/${id}/run`, { data: {} })
    expect(started.ok(), await started.text()).toBeTruthy()
    const body = await started.json()
    const runId = (body.run ?? body).id as string
    expect(runId).toBeTruthy()
    await expect.poll(async () => { const r = await (await api.get(`/v1/projects/${PID}/automation-runs/${runId}`)).json(); return (r.run ?? r).status }, { timeout: 20_000 }).toBe('succeeded')

    // The automation's Runs tab, filtered to succeeded runs (in the URL).
    await page.goto(studio(`/automations/${id}/runs?runs.status=succeeded`))
    const row = page.getByTestId('run-list').locator(`[data-run="${runId}"]`)
    await expect(row).toBeVisible()
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/automations/${id}/runs/${runId}\\?runs\\.status=succeeded`))
    const run = page.getByTestId('run-page')
    await expect(run).toHaveAttribute('data-state', 'ready')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(run.getByRole('heading', { level: 1 })).toContainText('Succeeded')
    await expect(run.getByTestId('run-facts')).toContainText('v1')
    await expect(run.getByTestId('run-trigger')).toBeVisible()
    const step = run.locator('[data-step="remember"]')
    await expect(step).toHaveAttribute('data-status', 'succeeded')
    await step.getByRole('button').first().click()
    await expect(step.getByTestId('step-timing')).toContainText('Attempt')
    await expect(run.getByTestId('retry-run')).toBeVisible()
    await noOverflow(page)

    // Reload keeps the page; back returns to the filtered list.
    await page.reload()
    await expect(page.getByTestId('run-page')).toHaveAttribute('data-state', 'ready')
    await page.getByTestId('run-back').click()
    await expect(page).toHaveURL(new RegExp(`/automations/${id}/runs\\?runs\\.status=succeeded$`))
    await expect(page.getByRole('combobox', { name: 'Filter by status' })).toHaveText(/Succeeded/)
    await expect(page.getByTestId('run-list').locator(`[data-run="${runId}"]`)).toBeVisible()

    // From the project's run history, back goes there.
    await page.goto(studio('/automations?view=runs'))
    await page.getByTestId('run-list').locator(`[data-run="${runId}"]`).click()
    await expect(page).toHaveURL(new RegExp(`/automations/${id}/runs/${runId}\\?view=runs`))
    await expect(page.getByTestId('run-back')).toHaveText('All runs')
    await page.getByTestId('run-back').click()
    await expect(page).toHaveURL(/\/automations\?view=runs$/)

    await page.goto(studio(`/automations/${id}/runs/no-such-run`))
    await expect(page.getByTestId('run-page')).toHaveAttribute('data-state', 'not-found')
    await expect(page.getByText('Run not found')).toBeVisible()
    await noOverflow(page)
  } finally {
    await api.delete(`/v1/projects/${PID}/automations/${id}`)
  }
})

test('automation versions: a tab with a side-by-side diff; the version is in the URL; restore as draft', async ({ page, api }) => {
  const id = await automation(api, { twice: true })
  try {
    await page.goto(studio(`/automations/${id}`))
    await page.getByTestId('versions-tab').click()
    await expect(page).toHaveURL(new RegExp(`/automations/${id}/versions`))
    const view = page.getByTestId('versions-view')
    await expect(view.getByTestId('version-row')).toHaveCount(2)
    await view.locator('[data-testid="version-row"][data-version="1"]').click()
    await expect(page).toHaveURL(/[?&]version=1/)
    const detail = view.getByTestId('version-detail')
    await expect(detail).toHaveAttribute('data-version', '1')
    await expect(detail.getByTestId('version-changes')).toHaveText('2 changed lines')
    const diff = detail.getByTestId('version-diff')
    await expect(diff).toHaveAttribute('data-layout', isPhone(page) ? 'unified' : 'side-by-side')
    if (!isPhone(page)) await expect(diff.locator('[data-kind="change"]')).toHaveCount(1)
    await expect(diff).toContainText(`"title": "Detail ${id}"`)
    await noOverflow(page)

    // Reload keeps the tab and the version.
    await page.reload()
    await expect(page.getByTestId('version-detail')).toHaveAttribute('data-version', '1')
    await expect(page.locator('[data-testid="version-row"][data-version="1"]')).toHaveAttribute('aria-current', 'true')

    // Restore v1 as a new draft version (TES-774, after a confirmation): v3 equals v1, so v1 against the working draft
    // has no differences, and the diff waits behind Show the JSON.
    await page.getByTestId('restore-version').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click()
    await expect(view.getByTestId('version-row')).toHaveCount(3)
    await view.locator('[data-testid="version-row"][data-version="1"]').click()
    await expect(page.getByTestId('version-changes')).toHaveText('No differences')
    await expect(page.getByTestId('version-same')).toContainText('This version is the same as the working draft')
    await expect(page.getByTestId('version-diff')).toHaveCount(0)
    await page.getByTestId('version-show-json').click()
    await expect(page.getByTestId('version-diff')).toBeVisible()
  } finally {
    await api.delete(`/v1/projects/${PID}/automations/${id}`)
  }
})

test('document history: a full-width view; unknown revision; Activity in the URL; Escape and back return to the document', async ({ page, api }) => {
  const id = await createDoc(api, 'author', { name: uid('History view ') })
  try {
    await page.goto(studio(`/content/author/${id}`))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await editorControl(page, 'history')
    const view = page.getByTestId('history-view')
    await expect(view).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // Desktop: the timeline with the newest revision open (TES-950); the desk collapsed its list panes to strips.
    if (!isPhone(page)) {
      await expect(view.getByTestId('history-compare')).toHaveAttribute('data-state', 'ready')
      await expect(page.locator('[data-desk-pane][data-collapsed]').first()).toBeVisible()
    }
    const rev = view.getByTestId('history-revision').first()
    await rev.click()
    await expect(view.getByTestId('history-compare')).toHaveAttribute('data-state', 'ready')
    // Phones show the comparison alone; wider views keep the timeline beside it.
    if (isPhone(page)) await expect(view.getByTestId('history-timeline')).toBeHidden()
    else await expect(view.getByTestId('history-timeline')).toBeVisible()
    await view.getByTestId('history-against-current').click()
    await expect(view.getByTestId('history-summary')).toHaveText('Identical to the current version')
    await noOverflow(page)
    await page.reload()
    await expect(page.getByTestId('history-compare')).toHaveAttribute('data-state', 'ready')
    await page.getByTestId('history-back').click()
    await expect(page.getByTestId('history-view')).toHaveCount(0)
    await expect(page.getByTestId('editor-footer')).toBeVisible()

    await page.goto(studio(`/content/author/${id}?history=no-such-revision`))
    await expect(view.getByTestId('history-compare')).toHaveAttribute('data-state', 'not-found')
    await expect(view.getByText('Revision not found')).toBeVisible()
    await noOverflow(page)
    // On phones the comparison replaces the timeline; "All revisions" returns to it.
    if (isPhone(page)) await view.getByRole('button', { name: 'All revisions' }).click()
    await expect(view.getByTestId('history-revision').first()).toBeVisible()
    await view.getByTestId('history-tab-activity').click()
    await expect(page).toHaveURL(/[?&]history=activity/)
    await expect(view).toHaveAttribute('data-tab', 'activity')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('history-view')).toHaveCount(0)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
  } finally {
    await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
  }
})

test('translation job: a page of its own; accept a translation there; reload; back; not found', async ({ page, api }) => {
  const T = `/v1/projects/${PID}/translation`
  const title = uid('Job page ')
  const author = await groq(api, '*[_type == "author"][0]._id')
  const id = await createDoc(api, 'post', { title, slug: uid('job-'), publishedAt: '2026-11-02T09:00:00Z', author: { _type: 'reference', _ref: author }, _lang: 'en', _sites: ['main'] }, { publish: true })
  const job = await (await api.post(`${T}/jobs`, { data: { ids: [id], targetLocales: ['de'], provider: 'agent' } })).json()
  expect(job.id, JSON.stringify(job)).toBeTruthy()
  await expect.poll(async () => (await (await api.get(`${T}/jobs/${job.id}`)).json()).status).toBe('waiting')
  const work = await (await api.get(`${T}/work?job=${job.id}`)).json()
  const translations = Object.fromEntries(work.items[0].segments.map((s: { id: string; text: string }) => [s.id, `DE ${s.text}`]))
  expect((await api.post(`${T}/jobs/${job.id}/submit`, { data: { documentId: id, locale: 'de', translations } })).ok()).toBeTruthy()

  await page.goto(studio('/translations/jobs'))
  await page.locator(`[data-job="${job.id}"]`).click()
  await expect(page).toHaveURL(new RegExp(`/translations/jobs/${job.id}$`))
  const jp = page.getByTestId('job-page')
  await expect(jp).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(jp.getByTestId('job-facts')).toContainText('agent')
  const item = jp.locator(`[data-testid="job-item"][data-document="${id}"][data-locale="de"]`)
  await expect(item).toHaveAttribute('data-status', 'translated')
  await expect(item.getByTestId('job-item-status')).toHaveText('In review')
  await noOverflow(page)
  await page.reload()
  await expect(page.getByTestId('job-page')).toHaveAttribute('data-state', 'ready')

  // Accept from the job page keeps the draft; Publish… is its own confirmed step.
  await item.getByRole('button', { name: new RegExp(`^Accept .*${title}.*\\(German\\)`) }).click()
  await expect(item).toHaveAttribute('data-status', 'accepted')
  await expect(item.getByTestId('job-item-status')).toHaveText('Accepted, not published')
  expect(await groq(api, '*[_translationOf == $id && _lang == "de"][0].title', 'published', { id })).toBeNull()
  await item.getByRole('button', { name: `Publish ${title} (German)…` }).click()
  await page.getByTestId('translations-publish-confirm').click()
  await expect(page.getByTestId('translations-publish-dialog')).toHaveCount(0)
  await expect.poll(() => groq(api, '*[_translationOf == $id && _lang == "de"][0].title', 'published', { id })).toBe(`DE ${title}`)

  await page.getByTestId('job-back').click()
  await expect(page).toHaveURL(/\/translations\/jobs$/)
  await expect(page.getByTestId('jobs-list')).toBeVisible()

  await page.goto(studio('/translations/jobs/no-such-job'))
  await expect(page.getByTestId('job-page')).toHaveAttribute('data-state', 'not-found')
  await expect(page.getByText('Job not found')).toBeVisible()
  await noOverflow(page)
})

test('form settings: a page of its own from Submissions; reload; back keeps the status filter; not found', async ({ page }) => {
  await page.goto(studio('/submissions/contact?status=in_progress'))
  if (isPhone(page)) await expect(page.getByRole('heading', { name: /Contact/ })).toBeVisible()
  await page.getByTestId('form-settings-link').click()
  await expect(page).toHaveURL(/\/submissions\/contact\/settings\?status=in_progress$/)
  const settings = page.getByTestId('form-settings-page')
  await expect(settings).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(settings.getByRole('heading', { level: 1 })).toContainText('Form settings')
  await expect(settings.getByTestId('form-endpoint')).toContainText('/forms/production/contact')
  await expect(settings.getByTestId('form-protection')).toContainText('Rate limit')
  await expect(settings.getByTestId('form-retention')).toContainText('Retention')
  await expect(settings.getByTestId('form-statuses')).toContainText('in_progress')
  await noOverflow(page)
  await page.reload()
  await expect(page.getByTestId('form-settings-page')).toHaveAttribute('data-state', 'ready')
  await page.getByTestId('form-settings-back').click()
  await expect(page).toHaveURL(/\/submissions\/contact\?status=in_progress$/)
  await expect(page.getByRole('tab', { name: /In progress/ })).toHaveAttribute('data-state', 'active')

  await page.goto(studio('/submissions/no-such-form/settings'))
  await expect(page.getByTestId('form-settings-page')).toHaveAttribute('data-state', 'not-found')
  await expect(page.getByText('Form not found')).toBeVisible()
  await noOverflow(page)
})
