// WS-C (0.12): Submissions → Create a form: fields with validation, notification, allowed website; then the endpoint and
// embed code, a test submission that shows up in Submissions, and no horizontal scroll at phone width.
// 0.17: creating a form here is a live schema change, so it runs on its own project whose schema is edited live
// (the demo's schema is managed in code: its Submissions offers no "Create a form").
import { test, expect, uid, studio, seeded } from '../support/fixtures.ts'

test('submissions: no "Create a form" while the schema is managed in code', async ({ page }) => {
  await page.goto(studio('/submissions'))
  await expect(page.getByRole('heading', { name: 'Submissions' }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create a form' })).toHaveCount(0)
})

test('submissions: no form yet and a schema managed in code: the way to add one is the code', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Code forms ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  try {
    expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'code' } })).status()).toBe(200)
    await page.goto(`/admin/p/${PID}/production/submissions`)
    await expect(page.getByTestId('forms-in-code')).toContainText('defineForm')
    await expect(page.getByRole('button', { name: 'Create a form' })).toHaveCount(0)
  } finally { await api.delete(`/v1/projects/${PID}?confirm=${PID}`) }
})

test('submissions: create a form from fields, send a test submission, see it arrive', async ({ page, api }) => {
  const title = `E2E form ${uid()}`
  const type = title.toLowerCase().split(/\s+/).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('')
  const created = await api.post('/v1/projects', { data: { name: uid('Forms ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  await page.goto(`/admin/p/${PID}/production/submissions`)
  await page.getByRole('button', { name: 'Create a form' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Create a form' })
  await expect(sheet.getByText('Stored privately in this project.')).toBeVisible()
  await sheet.getByLabel('Form name').fill(title)
  // Make the message optional and add a choice field.
  await sheet.getByRole('listitem', { name: 'Message' }).getByRole('switch').click()
  await sheet.getByRole('button', { name: 'Add a field' }).click()
  const row = sheet.getByRole('listitem', { name: 'Field 5' })
  await row.getByLabel('Label').fill('Topic')
  await sheet.getByRole('listitem', { name: 'Topic' }).getByLabel('Type').click()
  await page.getByRole('option', { name: 'Choice' }).click()
  await sheet.getByRole('listitem', { name: 'Topic' }).getByLabel(/Choices/).fill('sales\nsupport')
  await sheet.getByLabel('Email me new submissions').fill('sales@example.com')
  await sheet.getByLabel('Websites that may send this form').fill('https://www.example.com')
  const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
  expect(noScroll).toBe(true)
  await sheet.getByRole('button', { name: 'Create form' }).click()

  const ready = page.getByRole('dialog', { name: /is ready/ })
  await expect(ready).toBeVisible()
  await expect(ready).toContainText(`/p/${PID}/v1/forms/production/${type}`)
  await ready.getByRole('button', { name: 'Send a test submission' }).click()
  await expect(ready.getByRole('status')).toContainText('Received')
  await ready.getByRole('link', { name: 'View it in Submissions' }).click()
  await expect(page.getByText('Test submission').first()).toBeVisible()

  const t = (await (await api.get(`/v1/projects/${PID}/schema/types/${type}`)).json()).type
  expect(t.visibility).toBe('private')
  expect(t.fields.find((f: { name: string }) => f.name === 'topic').options.list).toEqual(['sales', 'support'])
  expect((await (await api.get(`/v1/projects/${PID}/forms/${type}`)).json()).settings.origins).toEqual(['https://www.example.com'])

  // Clean up: erase the submissions, then the type.
  const subs = (await (await api.get(`/p/${PID}/v1/forms/production/${type}/submissions`)).json()).submissions.map((d: { _id: string }) => d._id)
  if (subs.length) await api.post(`/p/${PID}/v1/forms/production/${type}/submissions/delete`, { data: { ids: subs } })
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
})

// TES-566: a Linked document field (a reference): pick the public type the page sends, create the form; a submission that
// names a published listing shows the listing's title as a link in Submissions, and an unknown id is refused.
test('submissions: a form with a linked document; the submission shows the listing by its title', async ({ page, api, playwright }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Refs ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  try {
    expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
    expect((await api.put(`/v1/projects/${PID}/schema/types/listing`, { data: { type: 'document', title: 'Listing', fields: [{ name: 'title', type: 'string' }] } })).status()).toBe(200)
    const act = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
      { actionType: 'sanity.action.document.create', publishedId: 'flat-1', attributes: { _type: 'listing', title: 'Flat in Ruzinov' } },
      { actionType: 'sanity.action.document.publish', publishedId: 'flat-1' },
    ] } })
    expect(act.status(), await act.text()).toBe(200)

    await page.goto(`/admin/p/${PID}/production/submissions`)
    await page.getByRole('button', { name: 'Create a form' }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Create a form' })
    await sheet.getByLabel('Form name').fill('Viewing requests')
    await sheet.getByRole('button', { name: 'Add a field' }).click()
    await sheet.getByRole('listitem', { name: 'Field 5' }).getByLabel('Label').fill('Listing')
    const row = sheet.getByRole('listitem', { name: 'Listing' })
    await row.getByLabel('Type').click()
    await page.getByRole('option', { name: 'Linked document' }).click()
    await row.getByRole('checkbox', { name: /Listing/ }).click()
    await row.getByRole('switch', { name: 'Required' }).click()
    const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
    expect(noScroll).toBe(true)
    await sheet.getByRole('button', { name: 'Create form' }).click()
    const ready = page.getByRole('dialog', { name: /is ready/ })
    await expect(ready).toContainText("listing: 'LISTING_ID'") // the server snippet: the page fills in the id

    const t = (await (await api.get(`/v1/projects/${PID}/schema/types/viewingRequests`)).json()).type
    expect(t.fields.find((f: { name: string }) => f.name === 'listing')).toMatchObject({ type: 'reference', to: [{ type: 'listing' }], weak: true })

    const anon = await playwright.request.newContext()
    const body = { listing: 'flat-1', name: 'Eva Reference', email: 'eva@example.com', message: 'A viewing on Friday?', consent: true }
    const ok = await anon.post(`${seeded.url}/p/${PID}/v1/forms/production/viewingRequests`, { data: body })
    expect(ok.status(), await ok.text()).toBe(201)
    const id = (await ok.json()).id as string
    const bad = await anon.post(`${seeded.url}/p/${PID}/v1/forms/production/viewingRequests`, { data: { ...body, listing: 'no-such-listing' } })
    expect(bad.status()).toBe(422)
    expect((await bad.json()).error.details[0].code).toBe('reference_missing')
    await anon.dispose()

    await page.goto(`/admin/p/${PID}/production/submissions/viewingRequests/${id}`)
    await expect(page.getByRole('link', { name: 'Flat in Ruzinov' })).toBeVisible()
    await expect(page.getByText('flat-1')).toBeVisible()
  } finally {
    await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  }
})
