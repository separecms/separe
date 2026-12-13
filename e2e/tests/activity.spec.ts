// 0.34 (TES-365): the activity monitor in the Studio. The project's Activity page (timeline and table, filters in the
// URL, coalesced edits, MCP tool calls with their documents, live mode, export, archive), the History sheet's Activity
// tab, and the old Audit log and Agent activity URLs. Runs on desktop and at 375 px.
// 2026-11-16: an event opens on its own page (…/activity/<event-id>, not a drawer): from the list, reload, the back link
// keeps the filters, an unknown id says not found; Server admin › Activity has the same page. Its header is one sentence
// (actor, verb, linked target, channel, time), the changed fields go by their schema titles, and the facts are one list
// beside the main column with the technical ids (and their Copy buttons) at its end.
// 0.121 (workstream H): the list is one row per request (the others folded under it), Who is one line with "for
// <person> · <channel>" under it; the event's page reads top to bottom: a short title, the outcome and the time, Copy
// link / Copy JSON / Export JSON, What happened (the error's message and hint, the tool and the route), the facts
// grouped (Who, Where, How, Origin), the technical ids, related events, and the JSON as a tree or raw text.
import { request, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { test, expect, createDoc, openDoc, seeded, studio, uid, PID, editorControl } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const rows = (page: Page) => page.getByTestId('activity-row')
// TES-371: the grid shows Who, When and Changes in their columns, or folded under the sentence on narrow screens (the other copy is hidden).
const shown = (row: Locator, id: string) => row.getByTestId(id).filter({ visible: true })
const edit = async (api: APIRequestContext, id: string, set: Record<string, unknown>) => {
  const r = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set } }] } })
  expect(r.ok(), await r.text()).toBe(true)
}
/** The newest event matching the API filters (polls: the recorder may close a coalesced edit a moment later). */
async function findEvent(api: APIRequestContext, q: Record<string, string>, pred: (e: any) => boolean = () => true) {
  let found: any = null
  await expect.poll(async () => {
    const r = await api.get(`/v1/projects/${PID}/activity?${new URLSearchParams({ range: '24h', pageSize: '50', ...q })}`)
    found = r.ok() ? (await r.json()).events.find(pred) ?? null : null
    return !!found
  }, { timeout: 10_000 }).toBe(true)
  return found
}
/** An MCP tool call with the seeded agent token. */
async function mcpCall(name: string, args: Record<string, unknown>) {
  const ctx = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${seeded.tokens!.agent}`, accept: 'application/json, text/event-stream' } })
  try {
    const r = await ctx.post('/mcp?toolsets=all', { data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    expect(r.ok(), await r.text()).toBe(true)
    return await r.json()
  } finally { await ctx.dispose() }
}

test('activity: one grid, newest first, with when, who and what', async ({ page, api }, info) => {
  const title = uid('Activity grid ')
  await createDoc(api, 'post', { title })
  await page.goto(studio('/activity'))
  await expect(page.getByTestId('activity-page')).toBeVisible()
  const table = page.getByRole('table', { name: 'Activity' })
  await expect(rows(page).first()).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Table' })).toHaveCount(0) // TES-371: no timeline/table switch
  const row = rows(page).filter({ hasText: title }).first()
  await expect(row).toBeVisible()
  await expect(shown(row, 'actor-context')).toHaveText(/Studio|API/)
  // The date and time, with the absolute moment and zone on the element.
  await expect(row.locator('time').first()).toHaveAttribute('aria-label', /\d{4}.*\(/)
  await expect(row.locator('time').first()).toHaveText(/[A-Z][a-z]{2} \d{1,2}|\d{1,2} [A-Z][a-z]{2}/)
  if (info.project.name === 'mobile') {
    await noOverflow(page)
  } else {
    for (const h of ['When', 'Who', 'What']) await expect(table.getByRole('columnheader', { name: h })).toBeVisible()
    // Newest first: the rows' times never increase down the page.
    const times = await rows(page).locator('td:first-child time').evaluateAll((els) => els.map((el) => el.getAttribute('datetime') ?? ''))
    expect(times.length).toBeGreaterThan(1)
    expect([...times].sort().reverse()).toEqual(times)
  }
})

test('activity: filters live in the URL, chips edit them and values filter on click', async ({ page, api }) => {
  const title = uid('Filtered activity ')
  await createDoc(api, 'post', { title })
  await page.goto(studio(`/activity?q=${encodeURIComponent(title)}`))
  await expect(page.getByRole('textbox', { name: 'Search activity' })).toHaveValue(title) // TES-779: the search is in the list header
  await expect(rows(page).first()).toContainText(title)
  for (const r of await rows(page).all()) await expect(r).toContainText(title)
  // A filter from the URL shows as a chip; a value excluded with the chip's editor goes to not.<dim>.
  await page.goto(studio('/activity?via=mcp'))
  await expect(page.getByTestId('filter-chip-via')).toContainText('MCP')
  for (const r of await rows(page).all()) await expect(shown(r, 'actor-context')).toContainText('MCP')
  // Click-to-filter: the actor of a row narrows the list to that actor.
  await page.goto(studio(`/activity?q=${encodeURIComponent(title)}`))
  await rows(page).first().locator('[data-drill=actor]').filter({ visible: true }).first().click()
  await expect(page).toHaveURL(/actor=/)
  await expect(page.getByTestId('filter-chip-actor')).toBeVisible()
  await page.getByRole('button', { name: 'Clear all' }).click()
  await expect(page).not.toHaveURL(/actor=|q=/)
})

test('activity: a coalesced edit shows its count, time span and changed fields', async ({ page, api }) => {
  const title = uid('Coalesced ')
  const id = await createDoc(api, 'post', { title })
  await edit(api, id, { excerpt: 'One' })
  await edit(api, id, { excerpt: 'Two' })
  await edit(api, id, { title: `${title} (edited)` })
  const ev = await findEvent(api, { target: id }, (e) => /edit/.test(e.action) && (e.count ?? 1) >= 3)
  await page.goto(studio(`/activity?target=${encodeURIComponent(id)}`))
  const row = page.locator(`[data-testid=activity-row][data-id="${ev.id}"]`)
  await expect(row.getByTestId('coalesced')).toHaveAttribute('data-count', String(ev.count))
  await expect(row.getByTestId('coalesced')).toContainText(/edited \d+ times, \d{1,2}:\d\d( ?[AP]M)?–\d{1,2}:\d\d( ?[AP]M)?/)
  // 0.121 (H): the fields by their schema titles, the paths on hover.
  await expect(shown(row, 'field-paths')).toContainText('Excerpt')
  await expect(shown(row, 'field-paths')).toContainText('Title')
  // The event's page names the changed fields by their schema titles, the path beside each.
  await page.goto(studio(`/activity/${ev.id}`))
  const fields = page.getByTestId('event-page').getByTestId('changed-fields')
  await expect(fields.locator('li[data-path="excerpt"]')).toContainText('Excerpt')
  await expect(fields.locator('li[data-path="title"]')).toContainText('Title')
  await expect(page.getByTestId('event-summary')).toHaveAttribute('data-sentence', new RegExp(`edited ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
})

test('activity: an MCP tool call is one event with the agent and its documents', async ({ page, api }) => {
  const a = await createDoc(api, 'post', { title: uid('MCP one ') })
  const b = await createDoc(api, 'post', { title: uid('MCP two ') })
  await mcpCall('mutate', { strict: false, mutations: [{ patch: { id: `drafts.${a}`, set: { excerpt: 'From an agent' } } }, { patch: { id: `drafts.${b}`, set: { excerpt: 'From an agent' } } }] })
  const docsOf = (e: any): any[] => e.details?.documents ?? []
  const ev = await findEvent(api, { via: 'mcp' }, (e) => docsOf(e).some((d: any) => d.id.replace(/^drafts\./, '') === a))
  await page.goto(studio('/activity?via=mcp'))
  const row = page.locator(`[data-testid=activity-row][data-id="${ev.id}"]`)
  await expect(shown(row, 'actor-context')).toContainText('MCP')
  await row.getByTestId('documents-toggle').click()
  await expect(row.getByTestId('event-documents').locator('li')).toHaveCount(docsOf(ev).length)
  // The event's page lists the documents too, with their changed fields.
  await row.focus()
  await page.keyboard.press('Enter') // a row opens the event's page
  await expect(page).toHaveURL(new RegExp(`/activity/${ev.id}\\?via=mcp`))
  const event = page.getByTestId('event-page')
  await expect(event).toHaveAttribute('data-id', ev.id)
  await expect(event.getByTestId('event-documents')).toContainText('excerpt')
  await expect(event.getByTestId('fact-channel')).toContainText('MCP')
  await expect(event.getByTestId('event-tool')).toContainText('mutate')
  await expect(event.getByTestId('event-summary')).toHaveAttribute('data-sentence', /^.+ [a-z]+ \d+ documents via MCP$/)
})

test('activity: an event opens on its own page; reload, back keeps the filters, links to the document and its diff', async ({ page, api }, info) => {
  const title = uid('Event page ')
  const id = await createDoc(api, 'author', { name: title }, { publish: true })
  const ev = await findEvent(api, { target: id, action: 'document.published' })
  // From the list, filtered to this document: the row opens the event's own address, with the filters.
  await page.goto(studio(`/activity?target=${id}&range=24h`))
  const row = page.locator(`[data-testid=activity-row][data-id="${ev.id}"]`)
  await row.click({ position: { x: 4, y: 4 } })
  await expect(page).toHaveURL(new RegExp(`/activity/${ev.id}\\?target=${id}&range=24h$`))
  const event = page.getByTestId('event-page')
  await expect(event).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(event.getByRole('heading', { level: 1 })).toContainText(title)
  // What happened: one sentence (who, the verb, the linked target, the channel); when, relative and exact with the zone.
  await expect(event.getByTestId('event-summary')).toHaveAttribute('data-sentence', new RegExp(`^.+ published ${title} (in the Studio|via the API)$`))
  await expect(event.getByTestId('event-sentence-target')).toHaveAttribute('href', new RegExp(`/content/author/${id}`))
  await expect(event.getByTestId('event-when')).toContainText(/(ago|just now) · .*\d{4}.*\(.+\)/)
  await expect(event.getByTestId('outcome-badge').first()).toHaveAttribute('data-outcome', 'success')
  // The facts grouped once each: Who, Where (the target), How (channel, event type); the ids in full with Copy.
  const facts = event.getByTestId('event-facts')
  for (const f of ['event-who', 'event-where', 'event-how', 'fact-channel', 'fact-target']) await expect(facts.getByTestId(f), f).toBeVisible()
  await expect(facts.getByTestId('fact-action')).toContainText('document.published')
  await expect(event.getByTestId('event-target-link')).toHaveAttribute('href', new RegExp(`/content/author/${id}`))
  await expect(event.getByTestId('event-id')).toContainText(ev.id)
  await expect(event.getByRole('button', { name: 'Copy event id' })).toBeVisible()
  // Related events: the section when there are some, otherwise one quiet line.
  await expect(event.getByTestId('event-related')).toHaveAttribute('data-state', /^(ready|empty)$/)
  await expect(event.getByRole('link', { name: 'Open document' })).toHaveAttribute('href', new RegExp(`/content/author/${id}`))
  if (info.project.name === 'mobile') await noOverflow(page)
  // Reload keeps the page; the JSON shows as a tree.
  await page.reload()
  await expect(event).toHaveAttribute('data-id', ev.id)
  await expect(event.getByTestId('raw-json')).toContainText(ev.id)
  // Back to the list with the same filters.
  await event.getByTestId('event-back').click()
  await expect(page).toHaveURL(new RegExp(`/activity\\?target=${id}&range=24h$`))
  await expect(row).toBeVisible()
  // The diff of this revision.
  if (ev.revision) {
    await page.goto(studio(`/activity/${ev.id}`))
    await page.getByTestId('open-diff').click()
    await expect(page.getByTestId('history-compare')).toHaveAttribute('data-state', 'ready') // the document's History view (2026-11-16)
  }
})

test('activity: an unknown event id says not found, with a way back', async ({ page }, info) => {
  await page.goto(studio('/activity/aud_no_such_event?range=30d'))
  await expect(page.getByTestId('event-page')).toHaveAttribute('data-state', 'not-found')
  await expect(page.getByText('Event not found')).toBeVisible()
  if (info.project.name === 'mobile') await noOverflow(page)
  await page.getByRole('link', { name: 'Back to Activity' }).click()
  await expect(page).toHaveURL(/\/activity\?range=30d$/)
  await expect(page.getByTestId('activity-page')).toBeVisible()
})

test('activity: live mode shows a new event after an edit', async ({ page, api }) => {
  const title = uid('Live activity ')
  await page.goto(studio('/activity?live=1'))
  await expect(page.getByTestId('live-status')).toHaveAttribute('data-mode', /live|polling/)
  await createDoc(api, 'post', { title })
  await expect(rows(page).filter({ hasText: title }).first()).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.getByTestId('live-status')).toHaveAttribute('data-mode', 'paused')
})

test('activity: export downloads the events of the current filters', async ({ page, api }) => {
  const title = uid('Exported ')
  await createDoc(api, 'post', { title })
  await page.goto(studio(`/activity?q=${encodeURIComponent(title)}`))
  await expect(rows(page).first()).toBeVisible()
  await page.getByTestId('list-display').click() // TES-779: Export is in Display
  await page.getByTestId('export-menu').click()
  const [nd] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-ndjson').click()])
  const lines = (await (await nd.createReadStream()).toArray().then((b) => Buffer.concat(b).toString('utf8'))).trim().split('\n').filter(Boolean)
  expect(lines.length).toBeGreaterThan(0)
  expect(lines.every((l) => JSON.parse(l).summary?.includes(title) || l.includes(title))).toBe(true)
})

test('activity: admins see the archived months and the settings', async ({ page }, info) => {
  await page.goto(studio('/activity/archive'))
  await expect(page.getByTestId('activity-archive')).toBeVisible()
  await expect(page.getByText('Admins only')).toHaveCount(0)
  await expect(page.getByRole('table', { name: 'Archived months' })).toBeVisible() // rows, or the empty state inside it
  // TES-517: the settings are a tab of the page, as on the organization.
  await page.getByTestId('activity-tab-settings').click()
  await expect(page).toHaveURL(/\/activity\/settings$/)
  await expect(page.getByTestId('activity-settings')).toBeVisible()
  // TES-517 (B14): a project's retention is edited on Settings › Data retention; the panel shows it with a link.
  await expect(page.getByTestId('activity-settings').getByTestId('kept-for')).toContainText(/\d+ days/)
  await expect(page.getByTestId('activity-settings').getByRole('link', { name: 'Change in Data retention' })).toHaveAttribute('href', /\/settings\/retention$/)
  // TES-370: the archive switch hides the archive controls while it is off (not saved here), keyboard included.
  const archive = page.getByRole('switch', { name: 'Keep an archive' })
  await expect(archive).toBeChecked()
  await expect(page.getByLabel('Keep archive files for')).toBeVisible()
  await archive.click()
  await expect(archive).not.toBeChecked()
  await expect(page.getByLabel('Keep archive files for')).toHaveCount(0)
  await expect(page.getByText(/are deleted for good/)).toBeVisible()
  await archive.focus()
  await page.keyboard.press('Space')
  await expect(archive).toBeChecked()
  await expect(page.getByLabel('Keep archive files for')).toBeVisible()
  if (info.project.name === 'mobile') await noOverflow(page)
})

test('activity: a document\'s History has an Activity tab', async ({ page, api }) => {
  const title = uid('Doc activity ')
  const id = await createDoc(api, 'post', { title })
  await edit(api, id, { excerpt: 'Changed for the history tab' })
  await findEvent(api, { target: id })
  await openDoc(page, 'post', id)
  await editorControl(page, 'history')
  await page.getByTestId('history-tab-activity').click()
  await expect(page.getByTestId('document-activity-row').first()).toBeVisible()
  // ?history=activity opens it directly.
  await page.goto(studio(`/content/post/${id}?history=activity`))
  await expect(page.getByTestId('document-activity')).toBeVisible()
})

test('activity: Server admin › Activity and the organization page', async ({ page }, info) => {
  await page.goto('/admin/instance/activity')
  await expect(page.getByTestId('activity-page')).toHaveAttribute('data-scope', 'instance')
  await expect(page.getByTestId('activity-tab-settings')).toBeVisible()
  // TES-370: the server says where instance archives go: the data folder only.
  await page.getByTestId('activity-tab-settings').click()
  await expect(page.getByTestId('archive-targets-none')).toContainText("This server's data folder only")
  // An event of the instance log opens on its page under Server admin › Activity.
  await page.getByTestId('activity-tab-events').click()
  const first = rows(page).first()
  const evId = await first.getAttribute('data-id')
  await first.click({ position: { x: 4, y: 4 } })
  await expect(page).toHaveURL(new RegExp(`/instance/activity/${evId}`))
  await expect(page.getByTestId('event-page')).toHaveAttribute('data-id', evId!)
  await page.getByTestId('event-back').click()
  await expect(page).toHaveURL(/\/instance\/activity(\?|$)/)
  const orgId = (seeded.organizations as Record<string, { id: string }> | undefined)?.demo?.id
  if (orgId) {
    await page.goto(`/admin/organizations/${orgId}/settings/activity`)
    await expect(page.getByTestId('activity-page')).toHaveAttribute('data-scope', 'organization')
  }
  if (info.project.name === 'mobile') await noOverflow(page)
})

// TES-485: saved filters, what is recorded, the instance's logging limits and the document tab's filters.
test('activity: saved filters apply in one click; settings say what is recorded; Admin has the limits', async ({ page, api }, info) => {
  const name = uid('Agent failures ')
  await page.goto(studio('/activity?via=mcp&outcome=denied,failed'))
  await expect(page.getByTestId('filter-chip-via')).toBeVisible()
  await page.getByTestId('saved-filters').click()
  await page.getByLabel('Save the current filters as').fill(name)
  await page.getByTestId('saved-filters-save').click()
  await expect(page.getByTestId('saved-filters-list').getByText(name, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  // Clear, then apply it again from the menu.
  await page.goto(studio('/activity'))
  await expect(page.getByTestId('filter-chip-via')).toHaveCount(0)
  await page.getByTestId('saved-filters').click()
  await page.getByTestId('saved-filters-list').getByText(name, { exact: true }).click()
  await expect(page).toHaveURL(/via=mcp/)
  await expect(page.getByTestId('filter-chip-outcome')).toBeVisible()
  if (info.project.name === 'mobile') await noOverflow(page)
  // Clean up over the API (each run saves a new name).
  const list = await (await api.get(`/v1/views/activity?scope=project:${PID}`)).json()
  for (const f of list.views.filter((x: { name: string }) => x.name === name)) await api.delete(`/v1/views/activity/${f.id}`)
  // The project's settings list the categories; security and access cannot be turned off.
  await page.goto(studio('/activity/settings'))
  await expect(page.getByTestId('activity-categories')).toBeVisible()
  await expect(page.getByTestId('activity-category-security')).toBeDisabled()
  await expect(page.getByTestId('activity-category-content')).toBeEnabled()
  await expect(page.getByTestId('activity-agent-reads')).not.toBeChecked()
  if (info.project.name === 'mobile') await noOverflow(page)
  // Server admin › Activity › Limits.
  await page.goto('/admin/instance/activity/limits')
  await expect(page.getByTestId('logging-limits')).toBeVisible()
  await expect(page.getByTestId('limit-category-access')).toBeDisabled()
  await expect(page.getByTestId('logging-limits-save')).toBeDisabled()
  if (info.project.name === 'mobile') await noOverflow(page)
})

test('activity: a document\'s Activity tab filters by outcome', async ({ page, api }) => {
  const title = uid('Doc activity filter ')
  const id = await createDoc(api, 'post', { title })
  await findEvent(api, { target: id })
  await page.goto(studio(`/content/post/${id}?history=activity`))
  await expect(page.getByTestId('document-activity-filters')).toBeVisible()
  await expect(page.getByTestId('document-activity-row').first()).toBeVisible()
  await page.getByRole('combobox', { name: 'Outcome' }).click()
  await page.getByRole('option', { name: 'Denied or failed' }).click()
  await expect(page.getByText('No events match these filters.')).toBeVisible()
})

// 0.121 (H): a failed agent call reads as what happened: the route it called, the message and what to do, the code once.
test('activity: a failed MCP call shows its route, message and hint; Copy JSON, Export JSON and the JSON tree work', async ({ page, api }, info) => {
  const path = `/v1/projects/${PID}/${uid('no-such-route-')}`
  await mcpCall('call_api', { method: 'GET', path })
  const ev = await findEvent(api, { action: 'mcp.tool', outcome: 'failed' }, (e) => e.details?.args?.path === path)
  expect(ev.details.message, 'the message is recorded').toBeTruthy()
  // The list: the outcome once, then the sentence with the route and the message (never the code twice).
  await page.goto(studio('/activity?outcome=failed&range=24h'))
  const row = page.locator(`[data-testid=activity-row][data-id="${ev.id}"]`)
  await expect(row.getByTestId('outcome-badge')).toHaveText('Failed')
  await expect(row).toContainText(`Tried to call GET ${path}`)
  await expect(row).not.toContainText('not_found')
  await row.click({ position: { x: 4, y: 4 } })
  const event = page.getByTestId('event-page')
  await expect(event).toHaveAttribute('data-outcome', 'failed')
  await expect(event.getByTestId('event-title')).toHaveText(`Tried to call GET ${path}`)
  await expect(event.getByTestId('event-error')).toContainText(ev.details.message)
  await expect(event.getByTestId('event-error')).toContainText('not_found')
  if (ev.details.hint) await expect(event.getByTestId('event-hint')).toContainText(ev.details.hint)
  await expect(event.getByTestId('event-route')).toContainText(`GET ${path}`)
  await expect(event.getByTestId('event-tool')).toContainText('call_api')
  // A project token acts for nobody: the page says so, and who created it.
  await expect(event.getByTestId('fact-behalf')).toContainText('No person: a project token')
  await expect(event.getByTestId('fact-token-of')).toBeVisible()
  // Export JSON downloads the event as <id>.json.
  const [dl] = await Promise.all([page.waitForEvent('download'), event.getByTestId('export-json').click()])
  expect(dl.suggestedFilename()).toBe(`${ev.id}.json`)
  const saved = JSON.parse((await (await dl.createReadStream()).toArray().then((b) => Buffer.concat(b).toString('utf8'))))
  expect(saved.id).toBe(ev.id)
  expect(saved.details.message).toBe(ev.details.message)
  // The JSON tree opens a branch from the keyboard; Raw shows the text.
  const json = event.getByTestId('raw-json')
  const details = json.getByRole('button', { name: /Expand "details"/ })
  await details.focus()
  await page.keyboard.press('Enter')
  await expect(json.getByRole('button', { name: /Collapse "details"/ })).toBeVisible()
  await expect(json).toContainText('"message"')
  await event.getByTestId('json-raw-mode').click()
  await expect(json).toHaveAttribute('data-mode', 'raw')
  await expect(json.locator('pre')).toContainText(`"id": "${ev.id}"`)
  await expect(event.getByRole('button', { name: 'Copy JSON' }).first()).toBeVisible()
  if (info.project.name === 'mobile') await noOverflow(page)
})

// 0.121 (H): an agent connection names its person in the list and on the page; one request is one row.
test('activity: an agent acting for a person says for whom; a request\'s events fold under one row', async ({ page, api }, info) => {
  const list = await (await api.get(`/v1/projects/${PID}/activity?actorKind=agent&group=request&pageSize=200`)).json()
  const forPerson = list.events.find((e: any) => e.actor.onBehalfOf?.name)
  test.skip(!forPerson, 'the seed has no event of an agent connection')
  const person = forPerson.actor.onBehalfOf
  // Filtering by the person lists what agents did for them.
  await page.goto(studio(`/activity?actor=${person.id}&actorKind=agent&range=30d`))
  const row = rows(page).first()
  await expect(shown(row, 'actor-context')).toContainText(`for ${person.name}`)
  await expect(shown(row, 'actor-context')).toContainText('MCP')
  // A request with several events is one row; the others open under it.
  const folded = list.events.find((e: any) => e.folded?.length && e.actor.onBehalfOf)
  if (folded) {
    const lead = page.locator(`[data-testid=activity-row][data-id="${folded.id}"]`)
    await expect(lead).toHaveAttribute('data-folded', String(folded.folded.length))
    await lead.getByTestId('folded-toggle').click()
    await expect(page.getByTestId('folded-events').getByTestId('folded-event')).toHaveCount(folded.folded.length)
  }
  if (info.project.name === 'mobile') await noOverflow(page)
  // The page: who, and for whom.
  await page.goto(studio(`/activity/${forPerson.id}`))
  const event = page.getByTestId('event-page')
  await expect(event.getByTestId('event-person')).toHaveText(person.name)
  await expect(event.getByTestId('fact-behalf')).toContainText(person.name)
  await expect(event.getByTestId('fact-credential')).toBeVisible()
  if (info.project.name === 'mobile') await noOverflow(page)
})

// TES-716: the Who filter offers people first (agents acted for them included, with how many), then agents and tokens.
test('activity: the Who filter lists people, the ones agents acted for included', async ({ page, api }, info) => {
  const facets = await (await api.get(`/v1/projects/${PID}/activity/facets?dim=actor&range=30d&limit=100`)).json()
  const person = facets.facets.actor.find((f: any) => f.kind === 'user' && f.onBehalf)
  test.skip(!person, 'the seed has no event of an agent acting for a person')
  await page.goto(studio('/activity?range=30d'))
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Who/ }).click()
  const people = page.getByTestId('facet-group-People')
  await expect(people).toBeVisible()
  const option = people.getByRole('option').filter({ hasText: person.label })
  await expect(option).toContainText(/by agents for them|Only agents acted for them/)
  await expect(page.getByTestId('facet-group-Agents')).toBeVisible()
  if (info.project.name === 'mobile') await noOverflow(page)
  await option.click()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(new RegExp(`actor=${person.value}`))
  await expect(page.getByTestId('filter-chip-actor')).toContainText(person.label)
  await expect(rows(page).first()).toBeVisible()
})
