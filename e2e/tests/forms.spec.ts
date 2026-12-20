// Forms and submissions (0.15: one website form = one type, read in Submissions, not the desk): a public submission lands
// in Submissions; status changes from the Submissions screen and from the editor's submission bar. TES-826: Content does not list
// them, the editor of a submission has Apply changes instead of Publish, and a form with studioCreate lets admins add one by hand.
import { test, expect, uid, groq, seeded, PID, studio } from '../support/fixtures.ts'
import type { APIRequestContext } from '@playwright/test'
import { readFileSync } from 'node:fs'

async function submit(request: APIRequestContext, name: string, token?: string) {
  const res = await request.post(`${seeded.url}/p/${PID}/v1/forms/production/contact`, {
    data: { _formTitle: 'Get in touch', name, email: `${name.replace(/\W+/g, '.').toLowerCase()}@example.com`, message: `Hello from ${name}`, consent: true },
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
  expect(res.status(), await res.text()).toBe(201)
  const body = await res.json()
  expect(body.warnings, 'a form of its own: no deprecation warning').toBeUndefined()
  return body.id as string
}

const statusOf = (api: APIRequestContext, id: string) => groq(api, `*[_id == $id][0]._submission.status`, 'raw', { id })

test('public form submission appears in Submissions; change its status there', async ({ page, api, playwright }) => {
  const name = uid('Visitor ')
  const anon = await playwright.request.newContext() // no session, no token: the public endpoint
  const id = await submit(anon, name)
  await anon.dispose()

  await page.goto(studio('/submissions/contact'))
  await page.getByRole('textbox', { name: 'Search submissions' }).fill(name)
  const row = page.getByRole('link', { name: new RegExp(`^${name}`) })
  await expect(row).toContainText('New')
  // Classic marks a new row with a dot (Calm does not: calm-studio.spec.ts).
  await expect(page.getByTestId('submission-row').filter({ hasText: name }).getByTestId('submission-unread-dot')).toBeVisible()
  await row.click()
  await expect(page).toHaveURL(new RegExp(`/submissions/contact/${id}`))
  await expect(page.getByText(`Hello from ${name}`).first()).toBeVisible()

  await page.getByRole('radiogroup', { name: 'Submission status' }).getByRole('radio', { name: 'In progress' }).click()
  await expect.poll(() => statusOf(api, id)).toBe('in_progress')
  await expect(page.getByRole('link', { name: new RegExp(`^${name}`) })).toContainText('In progress')
})

test('submissions are read in the Submissions screen, not in Content; resolve a server submission from the editor', async ({ page, api, playwright }) => {
  const name = uid('Lead ')
  const server = await playwright.request.newContext() // the website's server action: write-only token, no session
  const id = await submit(server, name, seeded.tokens!.forms)
  await server.dispose()

  await page.goto(studio('/content'))
  await expect(page.getByRole('link', { name: 'Content collections' }).first()).toBeVisible()
  // TES-826 (owner): forms live in Submissions; the demo's Content structure lists none of them.
  await expect(page.getByRole('main').getByRole('link', { name: /Form submissions/ })).toHaveCount(0)
  await expect(page.getByRole('main').getByRole('link', { name: /^(Contact requests|Newsletter signups|Quote requests)\b/ })).toHaveCount(0)

  // The editor (opened from the document URL) still has the submission bar.
  await page.goto(studio(`/content/contact/${id}`))
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(name)
  await page.getByRole('radiogroup', { name: 'Submission status' }).getByRole('radio', { name: 'Resolved' }).click()
  await expect.poll(() => statusOf(api, id)).toBe('resolved')
})

// 0.54: the open submission's actions sit next to its name: export it alone (CSV or JSON) and open it in the editor.
// TES-826: the editor of a submission has Apply changes, no release picker and no AI actions.
test('submissions: export one submission and open it in the editor without publishing or releases', async ({ page }) => {
  await page.goto(studio('/submissions/contact'))
  await page.locator('a[href*="/submissions/contact/"]:not([href*="/submissions/contact/settings"])').first().click()
  const id = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!)
  await page.getByRole('button', { name: 'Export this submission' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'JSON' }).click()])
  expect(download.suggestedFilename()).toBe(`contact-${id}.json`)
  const rows = JSON.parse(readFileSync(await download.path(), 'utf8'))
  expect(rows.map((d: { _id: string }) => d._id)).toEqual([id])
  await page.getByRole('link', { name: 'Open in editor' }).click()
  await expect(page).toHaveURL(new RegExp(`/content/.*${id}`))
  await expect(page.getByTestId('editor-footer')).toBeVisible()
  await expect(page.getByTestId('editor-title-block')).toContainText('Contact requests')
  await expect(page.getByTestId('publish-button')).toHaveText(/Apply changes/)
  await expect(page.getByTestId('release-picker')).toHaveCount(0)
  await expect(page.getByTestId('editor-ai-menu')).toHaveCount(0)
  await expect(page.getByTestId('field-ai-assist')).toHaveCount(0)
})

// TES-826: a form with studioCreate (Consultation requests in the demo) lets a project admin add a submission by hand.
test('submissions: a project admin adds a consultation by hand; a form without studioCreate has no button', async ({ page, api }) => {
  await page.goto(studio('/submissions/contact'))
  await expect(page.getByRole('heading', { name: /Contact requests/ }).first()).toBeVisible()
  await expect(page.getByTestId('submission-new')).toHaveCount(0)
  await page.goto(studio('/submissions/consultation'))
  await page.getByTestId('submission-new').click()
  await expect(page).toHaveURL(/\/content\/consultation\//)
  const id = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!)
  const name = uid('Phone ')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('phone.booking@example.com')
  await expect(page.getByTestId('publish-button')).toHaveText(/Add submission/)
  await expect.poll(() => groq(api, `*[_id == $id][0].name`, 'raw', { id: `drafts.${id}` })).toBe(name)
})

// TES-486: Submissions as a work queue: assign to yourself, a follow-up date, an internal note, "Assigned to me".
test('submissions: assign a submission to me, set a follow-up and add a note; it shows under Assigned to me', async ({ page, api, playwright }) => {
  const name = uid('Queue ')
  const anon = await playwright.request.newContext()
  const id = await submit(anon, name)
  await anon.dispose()
  const meta = () => groq(api, `*[_id == $id][0]._submission{assignee, followUp, "notes": notes[].text}`, 'raw', { id })

  await page.goto(studio(`/submissions/contact/${id}`))
  await expect(page.getByText(`Hello from ${name}`).first()).toBeVisible()
  await page.getByTestId('assignee-picker').click()
  await page.getByTestId('assignee-option').filter({ hasText: '(you)' }).click()
  await expect.poll(async () => (await meta())?.assignee).toBeTruthy()
  await page.getByTestId('follow-up-input').fill('2026-01-15')
  await expect.poll(async () => (await meta())?.followUp).toBe('2026-01-15')
  await page.getByTestId('submission-note-input').fill('Called back, sends the specs tomorrow')
  await page.getByTestId('submission-note-add').click()
  await expect(page.getByTestId('submission-note')).toContainText('Called back, sends the specs tomorrow')
  await expect.poll(async () => (await meta())?.notes).toEqual(['Called back, sends the specs tomorrow'])

  // The list: "Assigned to me" and "Follow-up due" both find it. TES-779: they are filters of the list header, with chips.
  await page.goto(studio('/submissions/contact?assignee=me'))
  await page.getByRole('textbox', { name: 'Search submissions' }).fill(name)
  const row = page.getByRole('link', { name: new RegExp(`^${name}`) })
  await expect(row).toBeVisible()
  await expect(page.getByTestId('filter-chip-assignee')).toContainText('Assigned to me')
  await page.getByTestId('filter-chip-assignee').getByRole('button', { name: /^Edit filter/ }).click()
  await page.getByRole('option', { name: 'Unassigned' }).click()
  await expect(page).toHaveURL(/assignee=none/)
  await expect(row).toHaveCount(0)
  await page.getByTestId('filter-chip-assignee').getByRole('button', { name: 'Remove filter Assignee' }).click()
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Follow-up/ }).click()
  await page.getByRole('option', { name: 'Follow-up due' }).click()
  await expect(page).toHaveURL(/due=1/)
  await expect(row).toBeVisible()
})

// TES-799, TES-797: a form's own fields as filters with counts, the period, Group by; All forms searches every form.
test('TES-907: Clear filters with no matches takes the search and the period away in one click', async ({ page }) => {
  // Two writes of the URL in one click (the list's filters, then the period): the second builds on the first.
  await page.goto(studio(`/submissions/contact?q=${uid('nothing-')}&range=24h`))
  await expect(page.getByTestId('no-matches')).toBeVisible()
  await page.getByTestId('no-matches-clear').click()
  await expect(page).not.toHaveURL(/[?&]q=/)
  await expect(page).not.toHaveURL(/[?&]range=/)
  await expect(page.getByTestId('submission-row').first()).toBeVisible()
})

test('submissions: filter by a form field and the period; All forms finds a submission of any form', async ({ page, playwright }) => {
  const name = uid('Across ')
  const anon = await playwright.request.newContext()
  const id = await submit(anon, name)
  await anon.dispose()

  // The newsletter's Topics (a multi-select) is a filter, with the count of each value.
  await page.goto(studio('/submissions/newsletter'))
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Topics/ }).click()
  await page.getByRole('option', { name: /^Events/ }).click()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/field\.topics=Events/)
  await expect(page.getByTestId('filter-chip-field.topics')).toContainText('Events')
  await expect(page.getByTestId('submission-row').first()).toBeVisible()
  // The period: a preset, then Any time again; both in the URL.
  await page.getByTestId('period-picker').click()
  await page.getByRole('option', { name: 'Last 30 days' }).click()
  await expect(page).toHaveURL(/range=30d/)
  await page.getByTestId('period-picker').click()
  await page.getByTestId('period-any-time').click()
  await expect(page).not.toHaveURL(/range=/)
  // Group by status: a heading per status.
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-display-group').click()
  await page.getByRole('option', { name: 'Status' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/group=status/)
  await expect(page.getByTestId('submissions-group').first()).toBeVisible()

  // All forms: one search across the forms; the row names its form and opens the submission.
  await page.getByTestId('inbox-all-forms').click()
  await expect(page).toHaveURL(/\/submissions\/all-forms/)
  const list = page.getByTestId('submissions-all-forms')
  await list.getByRole('textbox', { name: 'Search every form' }).fill(name)
  await expect(page).toHaveURL(/[?&]q=/)
  const row = list.getByTestId('submission-row').filter({ hasText: name })
  await expect(list.getByTestId('submission-row')).toHaveCount(1)
  await expect(row).toHaveCount(1)
  await expect(row.getByTestId('submission-form')).toHaveText('Contact requests')
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-display-group').click()
  await page.getByRole('option', { name: 'Form' }).click()
  await page.keyboard.press('Escape')
  await expect(list.getByTestId('submissions-group')).toContainText('Contact requests')
  await row.getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/submissions/all-forms/${id}\\?.*form=contact`))
  await expect(page.getByText(`Hello from ${name}`).first()).toBeVisible()
})

// TES-742: the demo's "Route quote requests" automation adds a note; the note names the automation, not "Former member".
test('submissions: a note written by an automation names the automation', async ({ page, api, playwright }) => {
  const company = uid('Routed Co ')
  const server = await playwright.request.newContext()
  const res = await server.post(`${seeded.url}/p/${PID}/v1/forms/production/quoteRequest`, {
    data: { company, name: 'Tess Tester', email: 'tess@example.com', services: ['Web design'], budget: '€15,000–50,000', message: 'A website, please.', consent: true },
    headers: { authorization: `Bearer ${seeded.tokens!.forms}` },
  })
  expect(res.status(), await res.text()).toBe(201)
  const id = (await res.json()).id as string
  await server.dispose()
  await expect.poll(() => groq(api, `count(*[_id == $id][0]._submission.notes)`, 'raw', { id }), { timeout: 15_000 }).toBe(1)
  await page.goto(studio(`/submissions/quoteRequest/${id}`))
  const note = page.getByTestId('submission-note')
  await expect(note).toContainText(`Routed by the automation: ${company}`)
  await expect(note.getByTestId('submission-note-automation')).toHaveText('Automation “Route quote requests”')
  await expect(note).not.toContainText('Former member')
})
