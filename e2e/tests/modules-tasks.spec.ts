// 0.17 (WS-C): Server admin → Modules (the seeded instance turns every module on) and All tasks (TES-879: the Inbox's
// tasks tab) with its views, at the desktop and phone widths, without horizontal scroll. The modules are not toggled here: the instance setting is shared
// by every spec running at the same time.
import type { Page } from '@playwright/test'
import { test, expect, studio, PID, uid, seeded, createDoc, groq } from '../support/fixtures.ts'

/** TES-879: pick a view of All tasks (the View control). */
async function pickView(page: Page, name: RegExp) {
  await page.getByTestId('tasks-view').click()
  await page.getByRole('option', { name }).click()
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('Server admin → Modules & plugins lists the optional modules with their switches', async ({ page, api }) => {
  const view = await (await api.get('/v1/instance/modules')).json()
  await page.goto('/admin/instance/modules')
  await expect(page.getByRole('tab', { name: /^Modules/ })).toHaveAttribute('aria-selected', 'true')
  const list = page.getByTestId('modules-list')
  for (const m of view.modules as { name: string; title: string; enabled: boolean; manage?: { label: string; path: string } }[]) {
    // TES-537, TES-629: a module whose switch is on its own page (magic link: Sign-in methods; reachability probe: Site
    // address) is not a row; a line under the list links there.
    if (m.manage) { await expect(list.locator(`[data-module="${m.name}"]`)).toHaveCount(0); await expect(page.getByTestId('modules-elsewhere').getByRole('link', { name: m.manage.label })).toHaveAttribute('href', `/admin${m.manage.path}`); continue }
    const sw = list.locator(`[data-module="${m.name}"]`).getByRole('switch').first() // its own: the switches of its parts come after it
    await expect(sw).toBeVisible()
    await expect(sw).toHaveAttribute('aria-checked', String(m.enabled))
    await expect(sw).toBeEnabled() // TES-517: no variable locks the list
  }
  await noHorizontalScroll(page)
  // TES-517: the project has the same list, with the same layout, in Settings › Modules & plugins (TES-888: every
  // module of the server's list).
  await page.goto(`/admin/p/${PID}/production/settings/plugins`)
  const mine = page.getByTestId('project-modules-list')
  await expect(mine.locator('[data-module]').first()).toBeVisible()
  const shown = await mine.locator('[data-module]').evaluateAll((els) => els.map((el) => el.getAttribute('data-module')))
  expect(shown.every((n) => (view.modules as { name: string }[]).some((m) => m.name === n))).toBe(true)
  expect(shown.length).toBe((view.modules as unknown[]).length)
  for (const n of shown) await expect(mine.locator(`[data-module="${n}"]`).getByRole('switch').first()).toBeVisible()
  await noHorizontalScroll(page)
  // The project view lists the same modules for the project.
  const project = await (await api.get(`/v1/projects/${PID}`)).json()
  expect(project.modules.map((m: { name: string }) => m.name).sort()).toEqual(view.modules.map((m: { name: string }) => m.name).sort())
})

test('All tasks: agent drafts, requests and automations in one tab of the Inbox; the old address redirects', async ({ page }) => {
  await page.goto(studio('/tasks'))
  await expect(page).toHaveURL(/\/inbox\?tab=tasks$/)
  await expect(page.getByTestId('inbox-tab-tasks')).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('tasks-view').click()
  for (const v of [/^All/, /Agent drafts/, /Requests/, /Automations/]) await expect(page.getByRole('option', { name: v })).toBeVisible()
  await page.keyboard.press('Escape')
  // TES-779: All comes first: every open task with the list header; its search and filters use the route's names.
  await expect(page.getByTestId('tasks-view')).toContainText('All')
  await expect(page.getByTestId('tasks-all-list')).toBeVisible()
  await page.getByRole('textbox', { name: 'Search tasks' }).fill('nothing-matches-this')
  await expect(page).toHaveURL(/q=nothing-matches-this/)
  await expect(page.getByTestId('no-matches')).toBeVisible()
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Waiting/ }).click()
  await page.getByRole('option', { name: 'A week or longer' }).click()
  await expect(page).toHaveURL(/olderThanDays=7/)
  await expect(page.getByTestId('list-count')).toHaveText('0 tasks')
  await pickView(page, /Requests/)
  await expect(page).toHaveURL(/tab=tasks&view=requests/)
  await pickView(page, /Automations/)
  await expect(page.getByTestId('automation-tasks')).toBeVisible()
  await page.getByRole('radio', { name: 'Closed' }).click()
  await expect(page).toHaveURL(/view=automations&show=closed/)
  await noHorizontalScroll(page)
  // An old address with a view lands on the same view.
  await page.goto(studio('/tasks?tab=automations&view=closed'))
  await expect(page).toHaveURL(/\/inbox\?tab=tasks&view=automations&show=closed$/)
  await expect(page.getByRole('radio', { name: 'Closed' })).toHaveAttribute('aria-checked', 'true')
})

// TES-796, TES-797: decide several tasks at once. The confirm step lists what happens to each (the route's dry run);
// rejecting takes a reason. Display groups All by kind; the per-kind tabs have the list header.
test('Tasks: select agent drafts, check, then reject them together with a reason', async ({ page, api, playwright }) => {
  const tag = uid('Bulk ')
  const agent = await playwright.request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${seeded.tokens!.agent}` } })
  const ids = [await createDoc(agent, 'author', { name: `${tag} One` }), await createDoc(agent, 'author', { name: `${tag} Two` })]
  await agent.dispose()

  await page.goto(studio(`/inbox?tab=tasks&q=${encodeURIComponent(tag)}`))
  const table = page.getByTestId('tasks-all-list')
  await expect(page.getByTestId('list-count')).toHaveText('2 tasks')
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-display-group').click()
  await page.getByRole('option', { name: 'Kind' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/group=kind/)
  await expect(table.getByTestId('table-group')).toHaveCount(1)
  await table.getByTestId('select-all').click()
  const bar = page.getByTestId('tasks-selection')
  await expect(bar).toContainText('2 selected')
  await bar.getByTestId('tasks-bulk-reject').click()
  const dialog = page.getByTestId('tasks-bulk-dialog')
  await expect(dialog.getByTestId('tasks-bulk-item')).toHaveCount(2)
  await expect(dialog.getByTestId('tasks-bulk-item').first()).toHaveAttribute('data-ok', 'true')
  await expect(dialog.getByTestId('tasks-bulk-list')).toContainText('it moves to the Trash')
  await dialog.getByTestId('tasks-bulk-reason').fill('Off topic')
  await dialog.getByTestId('tasks-bulk-confirm').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Rejected 2 tasks' })).toBeVisible()
  await expect(page.getByTestId('list-count')).toHaveText('0 tasks')
  for (const id of ids) await expect.poll(() => groq(api, '*[_id == $id][0]._id', 'raw', { id: `drafts.${id}` })).toBeNull()

  // A per-kind view: the list header with its own search in the URL.
  await pickView(page, /Agent drafts/)
  await expect(page.getByTestId('tasks-drafts-header')).toBeVisible()
  await page.getByTestId('tasks-drafts-header').getByRole('textbox').fill('nothing-matches-this')
  await expect(page).toHaveURL(/q=nothing-matches-this/)
})

// TES-771: the one Inbox (desktop). The demo seed gives demo@example.com an update of every kind, one snoozed, and the
// approval rule "Two people approve publishing policies". The rules are not saved here: the project is shared by every
// spec running at the same time; the dry run and Reset are.
test('Inbox: the bell opens it; Needs you holds the asks; Updates, snooze and wake, My work; the approval rules with their dry run', async ({ page }) => {
  await page.goto(studio('/content'))
  // TES-879: the bell links to the Inbox and carries the one count, Needs you; the sidebar's Inbox has no number.
  const bell = page.getByTestId('inbox-button')
  await expect(bell).toHaveAttribute('data-needs', /^[1-9]/) // once the counts have loaded
  const needs = Number(await bell.getAttribute('data-needs'))
  await expect(page.getByTestId('inbox-button-count')).toHaveText(needs > 99 ? '99+' : String(needs))
  await expect(page.getByTestId('nav-badge-inbox')).toHaveCount(0)
  await page.getByTestId('inbox-button').click()
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(page.getByTestId('inbox-tab-needs')).toHaveAttribute('aria-selected', 'true')
  // A review request asks the person: it waits in Needs you until read, and is an update too.
  await expect(page.getByTestId('inbox-list-needs').locator('[data-kind="review.requested"]').first()).toBeVisible()
  await expect(page.getByTestId('inbox-tab-needs')).toContainText(String(needs))
  await page.getByTestId('inbox-tab-updates').click()
  await expect(page).toHaveURL(/\/inbox\?tab=updates/)
  await expect(page.getByTestId('inbox-tab-updates')).toHaveAttribute('aria-selected', 'true')
  const row = page.getByTestId('inbox-list-updates').locator('[data-kind="review.requested"]').first()
  await expect(row).toBeVisible()
  await expect(row.getByTestId('inbox-item-link')).toHaveAttribute('href', /\/content\/post\/hello-world$/)
  // Snooze it, find it under Show › Snoozed, wake it.
  await row.getByTestId('inbox-snooze').click()
  await page.getByTestId('inbox-snooze-tomorrow').click()
  await expect(page.getByTestId('inbox-list-updates').locator('[data-kind="review.requested"]')).toHaveCount(0)
  await page.getByTestId('inbox-show-snoozed').click()
  await expect(page).toHaveURL(/show=snoozed/)
  const snoozed = page.getByTestId('inbox-list-updates').locator('[data-kind="review.requested"]').first()
  await expect(snoozed).toBeVisible()
  await expect(page.getByTestId('inbox-list-updates').locator('[data-kind="views.matched"]')).toBeVisible() // seeded snoozed
  await snoozed.getByTestId('inbox-wake').click()
  await expect(page.getByTestId('inbox-list-updates').locator('[data-kind="review.requested"]')).toHaveCount(0)
  await page.getByTestId('inbox-show-open').click()
  await expect(page.getByTestId('inbox-list-updates').locator('[data-kind="review.requested"]').first()).toBeVisible()
  // TES-853: a comment mention (not an Inbox notification) marks unread and read again from its row.
  const mention = page.getByTestId('inbox-list-updates').locator('[data-id^="cnt_"]').first()
  await expect(mention).toBeVisible()
  const id = (await mention.getAttribute('data-id'))!
  const byId = page.getByTestId('inbox-list-updates').locator(`[data-id="${id}"]`)
  const was = await byId.getAttribute('data-read')
  for (const read of was === 'true' ? ['false', 'true'] : ['true', 'false']) {
    await byId.hover()
    await byId.getByTestId(read === 'true' ? 'inbox-read' : 'inbox-unread').click()
    await expect(byId).toHaveAttribute('data-read', read)
  }
  // The kind filter and the search keep their state in the address.
  await page.getByRole('textbox', { name: 'Search the Inbox' }).fill('nothing-matches-this')
  await expect(page.getByTestId('no-matches')).toBeVisible()
  await page.getByRole('textbox', { name: 'Search the Inbox' }).fill('')
  // Needs you and My work.
  await page.getByTestId('inbox-tab-needs').click()
  await expect(page.getByTestId('inbox-needs')).toBeVisible()
  await page.getByTestId('inbox-tab-mine').click()
  await expect(page.getByTestId('inbox-mine')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Scheduled by me' })).toBeVisible()
  await noHorizontalScroll(page)
  await page.screenshot({ path: test.info().outputPath('inbox-mine.png'), fullPage: true }) // for the visual pass

  // Settings › Members › Approvals: the two seeded rules; add one, check it (dry run), reset.
  await page.goto(studio('/settings/members/approvals'))
  const rules = page.getByTestId('approval-rules')
  await expect(rules.locator('[data-testid="approval-rule"][data-id="two-for-policies"]')).toBeVisible()
  await page.getByTestId('approval-rules-add').click()
  await expect(rules.getByTestId('approval-rule')).toHaveCount(3)
  await page.getByTestId('approval-rules-check').click()
  await expect(rules.getByTestId('approval-rule-affected').first()).toBeVisible()
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(rules.getByTestId('approval-rule')).toHaveCount(2)
  await page.screenshot({ path: test.info().outputPath('approval-rules.png'), fullPage: true })
})

// TES-931: a person's draft that an agent changed: the card shows the agent's change only; Approve keeps it and publishes
// nothing, Reject undoes it and keeps the person's text, Publish names the document and asks first.
test('Agent drafts: approve keeps the change, reject undoes only it, publish is its own confirmed step', async ({ page, api, playwright }) => {
  const tag = uid('Safe ')
  const agent = await playwright.request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${seeded.tokens!.agent}` } })
  const ids: string[] = []
  for (const n of ['Keep', 'Undo', 'Live']) {
    const id = await createDoc(api, 'author', { name: `${tag} ${n}`, role: 'Editor' })
    ids.push(id)
    const r = await agent.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', draftId: `drafts.${id}`, publishedId: id, patch: { set: { role: `Agent ${n}` } } }] } })
    expect(r.ok(), await r.text()).toBe(true)
  }
  await agent.dispose()
  const [keep, undo, live] = ids
  const role = (id: string) => groq(api, '*[_id == $id][0].role', 'raw', { id })
  const card = (id: string) => page.locator(`[data-testid="review-item"][data-id="${id}"]`)

  await page.goto(studio(`/inbox?tab=tasks&view=drafts&q=${encodeURIComponent(tag)}`))
  await expect(page.getByTestId('review-item')).toHaveCount(3)
  await expect(card(keep).getByTestId('review-changes').getByRole('listitem')).toHaveCount(1) // the role, not the whole draft
  await expect(card(keep)).toContainText('Agent Keep')

  await card(keep).getByTestId('review-approve').click()
  await expect(card(keep)).toHaveCount(0)
  expect(await role(`drafts.${keep}`)).toBe('Agent Keep')
  expect(await role(keep)).toBeNull()

  await card(undo).getByTestId('review-reject').click()
  const dialog = page.getByTestId('tasks-bulk-dialog')
  await expect(dialog).toContainText('is undone. Everything else stays in the draft')
  await dialog.getByTestId('tasks-bulk-confirm').click()
  await expect(card(undo)).toHaveCount(0)
  expect(await groq(api, '*[_id == $id][0]{name, role}', 'raw', { id: `drafts.${undo}` })).toEqual({ name: `${tag} Undo`, role: 'Editor' })

  await card(live).getByTestId('review-publish').click()
  const publish = page.getByTestId('review-publish-dialog')
  await expect(publish).toContainText(`Publish “${tag} Live”?`)
  await expect(publish.getByTestId('review-publish-fields')).toContainText('Name')
  await page.keyboard.press('Escape')
  expect(await role(live)).toBeNull()
  await card(live).getByTestId('review-publish').click()
  await publish.getByTestId('review-publish-confirm').click()
  await expect(card(live)).toHaveCount(0)
  expect(await role(live)).toBe('Agent Live')
})
