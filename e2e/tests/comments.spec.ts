// TES-521: comments (the `comments` module) in the Studio, at desktop width and at 375 px (the mobile project). Each run
// creates its own project with a live schema: `article` (a form with comments), `wiki` (a Notion-style page with
// comments) and `memo` (no comments), and a reviewer with the viewer role. Covered: the panel's empty state, a thread
// with a mention picked from the @ list, a thread on a field and on a block, the anchor jumping to its block, resolve
// and reopen, edit and Trash with restore (TES-649: from the one Trash screen), the count in the header and in the document list, the reviewer's bell
// (open at the comment, marked read), a type without comments, and the module off for the
// project, and the comment kinds in Account › Notifications. TES-879: mentions and replies are the Inbox's Updates. TES-538: an admin deletes a trashed comment forever from
// Trash › Comments (a dialog confirms; a viewer has no such button), a deleted account's comments show "Former member",
// and the open threads on calendar entries and timeline rows. No horizontal scroll anywhere.
import { test, expect, uid, adminApi, seeded, type APIRequestContext } from '../support/fixtures.ts'
import type { Browser, Page } from '@playwright/test'

const DS = 'production'
const PASSWORD = 'comments-e2e-password-1'
const SHOTS = process.env.SEPARE_E2E_SHOTS

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: key + 's', text, marks: [] }] })
const schema = { types: [
  { name: 'article', type: 'document', title: 'Article', options: { comments: true }, fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'summary', type: 'text', title: 'Summary' },
    { name: 'stage', type: 'string', title: 'Stage', options: { list: ['idea', 'review'] } },
    { name: 'due', type: 'date', title: 'Due' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
  ] },
  { name: 'wiki', type: 'document', title: 'Wiki page', editor: { mode: 'document' }, options: { comments: true }, fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
  ] },
  { name: 'memo', type: 'document', title: 'Memo', options: { comments: false }, fields: [{ name: 'title', type: 'string', title: 'Title' }] }, // TES-623: opted out
] }

let PID = ''
let api: APIRequestContext
let reviewer = { email: '', id: '', name: '' }

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Comments ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
  const name = 'Rita Reviewer'
  const email = `${uid('rita-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  reviewer = { email, name, id: (await u.json()).user.id }
  const m = await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'viewer' } })
  expect(m.status(), await m.text()).toBeLessThan(300)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

async function create(type: string, attributes: Record<string, unknown>) {
  const id = uid(type + '-')
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  return id
}
async function open(page: Page, type: string, id: string, query = '') {
  await page.goto(`/admin/p/${PID}/${DS}/content/${type}/${id}${query}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const panel = (page: Page) => page.getByTestId('comments-panel')
async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  const page = await ctx.newPage()
  csrfOf.set(page, (await r.json()).csrfToken)
  return page
}
/** The session's CSRF token, for writes with page.request (TES-538 tests write comments as a person). */
const csrfOf = new WeakMap<Page, string>()
const asPerson = (page: Page) => ({ 'x-csrf-token': csrfOf.get(page) ?? '' })
/** With SEPARE_E2E_SHOTS=<folder>: a screenshot at 375 px (mobile) or 1280 px (desktop). */
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  const mobile = test.info().project.name === 'mobile'
  if (!mobile) await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}-${mobile ? 375 : 1280}.png` })
}

test('a thread with a mention, a thread on a field, resolve, reopen, edit, Trash and restore', async ({ page }) => {
  const id = await create('article', { title: 'Spring launch', summary: 'Three new plans for spring.', body: [block('a1', 'We launch on Monday.')] })
  await open(page, 'article', id)
  const button = page.getByTestId('open-comments')
  await expect(button).toBeVisible()
  await button.click()
  await expect(panel(page)).toBeVisible()
  await expect(page.getByTestId('comments-empty')).toBeVisible()
  await noSideScroll(page)

  // A new thread on the document that mentions the reviewer, picked from the @ list with the keyboard.
  const input = page.getByTestId('comment-new').getByTestId('comment-input')
  await input.click()
  await input.pressSequentially('Can you check the dates? @Rit')
  const list = page.getByTestId('mention-list')
  await expect(list).toBeVisible()
  await expect(list.getByRole('option', { name: /Rita Reviewer/ })).toBeVisible()
  await input.press('Enter')
  await expect(list).toBeHidden()
  await expect(input).toHaveValue('Can you check the dates? @Rita Reviewer ')
  await page.getByTestId('comment-new').getByTestId('comment-submit').click()
  const thread = panel(page).getByTestId('comment-thread').first()
  await expect(thread).toBeVisible()
  await expect(thread.getByTestId('comment-mention')).toHaveText('@Rita Reviewer')
  await expect(page.getByTestId('open-comments-count')).toHaveText('1')
  const stored = await (await api.get(`/p/${PID}/v1/comments/${DS}?documentId=${id}`)).json()
  expect(stored.threads[0].comments[0].body).toBe(`Can you check the dates? <@${reviewer.id}>`)

  // A thread on a field, started from its label.
  if (await panel(page).evaluate((el) => getComputedStyle(el).position === 'absolute')) await page.getByTestId('comments-close').click() // over the form on narrow screens
  const summary = page.locator('[data-editor-form] [data-path="summary"]')
  await summary.hover()
  await summary.getByTestId('field-comment').click()
  const draft = page.getByTestId('comment-draft')
  await expect(draft).toBeVisible()
  await expect(draft.getByTestId('comment-anchor')).toContainText('Summary')
  await draft.getByTestId('comment-input').fill('Name the three plans.')
  await draft.getByTestId('comment-submit').click()
  await expect(draft).toBeHidden()
  await expect(panel(page).getByTestId('comment-thread')).toHaveCount(2)
  await expect(page.getByTestId('open-comments-count')).toHaveText('2')
  await shot(page, 'comments-panel')

  // Resolve the field thread, find it under Resolved, reopen it.
  const onField = panel(page).getByTestId('comment-thread').filter({ hasText: 'Name the three plans.' })
  await onField.getByTestId('comment-resolve').click()
  await expect(panel(page).getByTestId('comment-thread')).toHaveCount(1)
  await page.getByTestId('comments-tab-resolved').click()
  const resolved = panel(page).getByTestId('comment-thread').filter({ hasText: 'Name the three plans.' })
  await expect(resolved).toContainText('Resolved by')
  await resolved.getByTestId('comment-reopen').click()
  await expect(page.getByTestId('comments-empty')).toBeVisible()
  await page.getByTestId('comments-tab-open').click()
  await expect(panel(page).getByTestId('comment-thread')).toHaveCount(2)

  // Edit your own comment; then move it to the Trash, find it there and restore it.
  const tid = await panel(page).getByTestId('comment-thread').filter({ hasText: 'Name the three plans.' }).getAttribute('data-thread')
  const first = panel(page).locator(`[data-thread="${tid}"]`) // while editing, its text is in the box
  await first.getByTestId('comment-menu').click()
  await page.getByTestId('comment-edit').click()
  const edit = first.getByTestId('comment-edit-composer').getByTestId('comment-input')
  await edit.fill('Name the three plans and their prices.')
  await edit.press('ControlOrMeta+Enter')
  await expect(first.getByTestId('comment-body')).toHaveText('Name the three plans and their prices.')
  await expect(first).toContainText('(edited)')
  await first.getByTestId('comment-menu').click()
  await page.getByTestId('comment-trash').click()
  await expect(panel(page).getByTestId('comment-thread')).toHaveCount(1)
  // TES-649: the one Trash screen, Comments.
  await page.goto(`/admin/p/${PID}/${DS}/trash`)
  await page.getByTestId('trash-kind-comments').click()
  await expect(page).toHaveURL(/kind=comments/)
  const trashed = page.getByTestId('team-trash-row').filter({ hasText: 'Name the three plans and their prices.' })
  await expect(trashed).toHaveCount(1)
  await expect(trashed).toContainText('Spring launch')
  await noSideScroll(page)
  await trashed.getByTestId('team-trash-restore').click()
  await expect(trashed).toHaveCount(0)
  await open(page, 'article', id, '?comments')
  await expect(panel(page).getByTestId('comment-thread')).toHaveCount(2)
  await noSideScroll(page)

  // The document list beside the document shows the open threads.
  await open(page, 'article', id)
  const row = page.getByTestId('desk-list').getByTestId('doc-list').locator(`li[data-id="${id}"]`)
  await expect(row.getByTestId('row-comments')).toHaveText('2')
  await noSideScroll(page)
})

test('a block of a Notion-style page: comment from the block menu, the anchor shows the block', async ({ page }) => {
  const id = await create('wiki', { title: 'Onboarding', body: [block('k1', 'Day one: accounts.'), block('k2', 'Day two: the style guide.')] })
  await open(page, 'wiki', id)
  const editor = page.getByTestId('pt-page-editor').locator('[contenteditable=true]')
  await editor.getByText('Day two: the style guide.').click()
  await page.getByTestId('pt-handle-grip').click() // the menu of the block with the caret
  await page.getByTestId('pt-comment-block').click()
  const draft = page.getByTestId('comment-draft')
  await expect(draft).toBeVisible()
  await expect(draft.getByTestId('comment-anchor')).toContainText('Body')
  await expect(draft.getByTestId('comment-anchor')).toContainText('Day two: the style guide.')
  await draft.getByTestId('comment-input').fill('Link the style guide here.')
  await draft.getByTestId('comment-submit').click()
  const thread = panel(page).getByTestId('comment-thread').first()
  await expect(thread).toContainText('Link the style guide here.')
  const stored = await (await api.get(`/p/${PID}/v1/comments/${DS}?documentId=${id}`)).json()
  expect(stored.threads[0].anchor).toEqual({ field: 'body', block: 'k2', text: 'Day two: the style guide.' })
  await noSideScroll(page)
  await shot(page, 'comments-block')
  // The anchor leads to the block (?block=<key>).
  await thread.getByTestId('comment-anchor').click()
  await expect(page).toHaveURL(/[?&]block=k2/)
})

test('the reviewer: the bell counts the waiting thread, the Inbox lists the mention, opens the document at the comment and marks it read; Account › Notifications', async ({ browser }) => {
  const id = await create('article', { title: 'Pricing page' })
  const r = await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body: `Please review the table, <@${reviewer.id}>.` } })
  expect(r.status(), await r.text()).toBe(201)
  const commentId = (await r.json()).comment.id
  const page = await signIn(browser, reviewer.email)
  await page.goto(`/admin/p/${PID}/${DS}/content/memo`)
  // TES-879: the bell carries Needs you (the mention's thread waits for the reviewer's answer) and opens the Inbox.
  await expect(page.getByTestId('inbox-button-count')).toHaveText(/^[1-9]/)
  await page.getByTestId('inbox-button').click()
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(page.getByTestId('inbox-list-needs').getByTestId('inbox-item').filter({ hasText: 'Pricing page' })).toHaveAttribute('data-kind', 'thread.mention')
  // The mention itself is an update, unread; it counts once (its thread).
  await page.getByTestId('inbox-tab-updates').click()
  const item = page.getByTestId('inbox-list-updates').getByTestId('inbox-item').filter({ hasText: 'Pricing page' })
  await expect(item).toHaveAttribute('data-read', 'false')
  await expect(item).toContainText('mentioned you on')
  await noSideScroll(page)
  await shot(page, 'comments-bell')
  await item.getByTestId('inbox-item-link').click()
  await expect(page).toHaveURL(new RegExp(`comment=${commentId}`))
  // TES-623: every comment opens in the side panel.
  const discussion = panel(page)
  await expect(discussion).toBeVisible()
  await expect(discussion.locator(`[data-comment="${commentId}"]`)).toBeVisible()
  // A viewer comments too (comments are not content writes) but cannot edit someone else's comment.
  await expect(discussion.locator(`[data-comment="${commentId}"]`).getByTestId('comment-menu')).toHaveCount(0)
  const thread = discussion.getByTestId('comment-thread').first()
  await thread.getByTestId('comment-reply').click()
  await thread.getByTestId('comment-reply-composer').getByTestId('comment-input').fill('Done, two typos fixed.')
  await thread.getByTestId('comment-reply-composer').getByTestId('comment-submit').click()
  await expect(thread).toContainText('Done, two typos fixed.')
  // Opened: the mention is read; answered: the thread no longer waits (Needs you).
  await expect.poll(async () => (await page.request.get(`/v1/projects/${PID}/inbox?tab=updates&unread=true`).then((x) => x.json())).items.some((i: { notification?: { comment?: { id: string } } }) => i.notification?.comment?.id === commentId)).toBe(false)
  await expect.poll(async () => (await page.request.get(`/v1/projects/${PID}/inbox`).then((x) => x.json())).items.some((i: { source: string; path: string }) => i.source === 'thread' && i.path.includes(`/${id}?`))).toBe(false)

  // Account › Notifications lists the two comment kinds (TES-530's page switches them).
  await page.goto('/admin/account/notifications')
  await expect(page.getByText('Comment mentions', { exact: true })).toBeVisible()
  await expect(page.getByText('Comment replies', { exact: true })).toBeVisible()
  await noSideScroll(page)
  await page.context().close()
})

test('no comments: a type that opts out (options.comments: false), and the module off for the project', async ({ page }) => {
  const memo = await create('memo', { title: 'Board memo' })
  await open(page, 'memo', memo)
  await expect(page.getByTestId('open-comments')).toHaveCount(0)
  await expect(page.getByTestId('field-comment')).toHaveCount(0)
  const article = await create('article', { title: 'Off switch' })
  expect((await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: { 'workspace.comments': false } } })).ok()).toBe(true)
  try {
    await open(page, 'article', article)
    await expect(page.getByTestId('open-comments')).toHaveCount(0)
    await expect(page.getByTestId('field-comment')).toHaveCount(0)
    // TES-482 (N3), TES-879: the bell stays (page mentions notify without comments); the Inbox lists no comment item.
    await page.getByTestId('inbox-button').click()
    await page.getByTestId('inbox-tab-updates').click()
    await expect(page.getByTestId('inbox-updates')).toBeVisible()
    await expect(page.locator('[data-testid="inbox-item"][data-kind^="comments."]')).toHaveCount(0)
    await open(page, 'article', article, '?comments')
    await expect(panel(page)).toHaveCount(0)
  } finally {
    expect((await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: { 'workspace.comments': true } } })).ok()).toBe(true)
  }
  await open(page, 'article', article)
  await expect(page.getByTestId('open-comments')).toBeVisible()
})

test('the type builder: Settings › Comments is a switch, and says when the module is off', async ({ page }) => {
  const settings = async (type: string) => {
    await page.goto(`/admin/p/${PID}/${DS}/schema/${type}`)
    await page.getByTestId('edit-fields').click()
    await page.getByTestId('type-builder').getByRole('tab', { name: 'Settings' }).click()
    const section = page.getByTestId('type-settings').getByTestId('type-option-comments')
    await section.scrollIntoViewIfNeeded()
    return section
  }
  let section = await settings('memo')
  await expect(page.getByTestId('type-option-comments-state')).toHaveText('Off')
  await section.getByRole('switch', { name: 'People can comment' }).click()
  await expect(page.getByTestId('type-option-comments-state')).toHaveText('On')
  await noSideScroll(page)
  expect((await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: { 'workspace.comments': false } } })).ok()).toBe(true)
  try {
    section = await settings('article')
    await expect(page.getByTestId('type-option-comments-state')).toHaveText('On (module off)')
    await expect(section.getByTestId('comments-module-off')).toBeVisible()
  } finally {
    expect((await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: { 'workspace.comments': true } } })).ok()).toBe(true)
  }
})

test('replies hang under the first comment: "N replies", a long thread folds its middle, Reply opens under them', async ({ page }) => {
  const id = await create('article', { title: 'Long thread' })
  const r = await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body: 'Which hero image do we use?' } })
  expect(r.status(), await r.text()).toBe(201)
  const threadId = (await r.json()).comment.id
  for (let i = 1; i <= 5; i++) expect((await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, threadId, body: `Reply number ${i}` } })).status()).toBe(201)
  await open(page, 'article', id, '?comments')
  const thread = panel(page).locator(`[data-thread="${threadId}"]`)
  const replies = thread.getByTestId('comment-replies')
  await expect(replies.getByTestId('comment-reply-count')).toHaveText('5 replies')
  // The first reply and the last two show; the two in the middle fold behind a button.
  await expect(replies.getByTestId('comment')).toHaveCount(3)
  await expect(replies).toContainText('Reply number 1')
  await expect(replies).not.toContainText('Reply number 2')
  await expect(replies).toContainText('Reply number 5')
  const more = replies.getByTestId('comment-show-replies')
  await expect(more).toHaveText('Show 2 more replies')
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(replies.getByTestId('comment')).toHaveCount(5)
  await expect(more).toHaveCount(0)
  await expect(page.locator(':focus')).toContainText('Reply number 2') // keyboard focus moves on to the first reply it showed
  // Reply opens its composer at the end of the replies, indented with them.
  await thread.getByTestId('comment-reply').click()
  await expect(replies.getByTestId('comment-reply-composer')).toBeVisible()
  await noSideScroll(page)
  await shot(page, 'comments-replies')
})

test('cards and rows: the open threads on gallery cards, board cards, list rows and table rows', async ({ page }) => {
  const id = await create('article', { title: 'Card with comments', stage: 'review' })
  const quiet = await create('article', { title: 'Card without comments', stage: 'review' })
  for (const body of ['First point', 'Second point']) expect((await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body } })).status()).toBe(201)
  const views = (v: string) => `/v1/views/documents/${v}?scope=project:${PID}&dataset=${DS}`
  for (const [v, body] of Object.entries({
    'art-gallery': { type: 'article', name: 'Gallery', kind: 'gallery' },
    'art-board': { type: 'article', name: 'Board', kind: 'board', groupBy: 'stage' },
    'art-list': { type: 'article', name: 'List', kind: 'list' },
    'art-table': { type: 'article', name: 'Table', kind: 'table' },
  })) { const r = await api.put(views(v), { data: body }); expect(r.ok(), await r.text()).toBe(true) }
  const phone = (page.viewportSize()?.width ?? 1440) < 640
  const open = (v: string) => page.goto(`/admin/p/${PID}/${DS}/content/article?view=${v}`)
  await open('art-gallery')
  await expect(page.locator(`[data-testid=gallery-card][data-id="${id}"]`).getByTestId('row-comments')).toHaveText('2')
  await expect(page.locator(`[data-testid=gallery-card][data-id="${quiet}"]`)).toBeVisible()
  await expect(page.locator(`[data-testid=gallery-card][data-id="${quiet}"]`).getByTestId('row-comments')).toHaveCount(0)
  await noSideScroll(page)
  await open('art-board')
  // A phone's desk pane shows a board as rows (a board needs the width).
  await expect(page.locator(phone ? `li[data-id="${id}"]` : `[data-testid=board-card][data-id="${id}"]`).getByTestId('row-comments')).toHaveText('2')
  await open('art-list')
  await expect(page.locator(`li[data-id="${id}"]`).getByTestId('row-comments')).toHaveText('2')
  await noSideScroll(page)
  // TES-840: the wide list's table rows too (a phone's pane shows a table as rows).
  await open('art-table')
  const tableRow = (doc: string) => page.locator(phone ? `li[data-id="${doc}"]` : `[data-testid=view-row][data-id="${doc}"]`)
  await expect(tableRow(id).getByTestId('row-comments')).toHaveText('2')
  await expect(tableRow(quiet)).toBeVisible()
  await expect(tableRow(quiet).getByTestId('row-comments')).toHaveCount(0)
  await noSideScroll(page)
})

test('calendar entries and timeline rows show the open threads (TES-538)', async ({ page }) => {
  expect((await api.patch(`/v1/projects/${PID}`, { data: { settings: { timeZone: 'UTC' } } })).ok()).toBe(true)
  const today = new Date().toISOString().slice(0, 10)
  const id = await create('article', { title: 'Dated with comments', due: today })
  const quiet = await create('article', { title: 'Dated without comments', due: today })
  for (const body of ['One', 'Two', 'Three']) expect((await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body } })).status()).toBe(201)
  // A resolved thread does not count.
  const done = await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body: 'Resolved one' } })
  expect((await api.post(`/p/${PID}/v1/comments/${DS}/${(await done.json()).comment.id}/resolve`, { data: { resolved: true } })).ok()).toBe(true)
  const views = (v: string) => `/v1/views/documents/${v}?scope=project:${PID}&dataset=${DS}`
  for (const [v, body] of Object.entries({
    'art-cal': { type: 'article', name: 'Calendar', kind: 'calendar', date: 'due' },
    'art-tl': { type: 'article', name: 'Timeline', kind: 'timeline', date: 'due' },
  })) { const r = await api.put(views(v), { data: body }); expect(r.ok(), await r.text()).toBe(true) }
  const phone = (page.viewportSize()?.width ?? 1440) < 640
  const open = (v: string) => page.goto(`/admin/p/${PID}/${DS}/content/article?view=${v}`)
  await open('art-cal')
  const entry = (doc: string) => page.getByTestId('view-calendar').locator(`[data-testid=calendar-entry][data-entry="${doc}"]`)
  await expect(entry(id).getByTestId('row-comments')).toHaveText('3')
  await expect(entry(id)).toHaveAccessibleName(/3 open comment threads/)
  await expect(entry(quiet)).toBeVisible()
  await expect(entry(quiet).getByTestId('row-comments')).toHaveCount(0)
  await noSideScroll(page)
  await shot(page, 'comments-calendar')
  await open('art-tl')
  const row = (doc: string) => page.getByTestId('view-timeline').locator(`[data-testid=view-timeline-row][data-id="${doc}"]`)
  await expect(row(id).getByTestId('row-comments')).toHaveText('3')
  await expect(row(quiet)).toBeVisible()
  await expect(row(quiet).getByTestId('row-comments')).toHaveCount(0)
  await noSideScroll(page)
})

test('Trash › Comments: an admin deletes a comment forever after a dialog; a viewer cannot (TES-538, TES-649)', async ({ page, browser }) => {
  const id = await create('article', { title: 'Purge me' })
  const post = async (data: Record<string, unknown>) => { const r = await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, ...data } }); expect(r.status(), await r.text()).toBe(201); return (await r.json()).comment.id as string }
  const root = await post({ body: 'A first comment with a reply' })
  await post({ threadId: root, body: 'The reply stays' })
  const leaf = await post({ body: 'A stray remark' })
  for (const c of [root, leaf]) expect((await api.delete(`/p/${PID}/v1/comments/${DS}/${c}`)).ok()).toBe(true)
  await page.goto(`/admin/p/${PID}/${DS}/trash?kind=comments`)
  const items = page.getByTestId('team-trash-row').filter({ hasText: 'Purge me' })
  await expect(items).toHaveCount(2)
  const stray = items.filter({ hasText: 'A stray remark' })
  await expect(stray.getByTestId('team-trash-purge')).toBeVisible()
  await noSideScroll(page)
  await shot(page, 'comments-purge')
  // Cancel keeps it; Delete forever removes it.
  await stray.getByTestId('team-trash-purge').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Delete this comment forever?')
  await shot(page, 'comments-purge-dialog')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(items).toHaveCount(2)
  await stray.getByTestId('team-trash-purge').click()
  await dialog.getByRole('button', { name: 'Delete forever' }).click()
  await expect(items).toHaveCount(1)
  expect((await api.get(`/p/${PID}/v1/comments/${DS}/${leaf}`)).status()).toBe(404)
  // The first comment with a reply: purged, the thread keeps its place.
  const first = items.filter({ hasText: 'A first comment with a reply' })
  await first.getByTestId('team-trash-purge').click()
  await expect(dialog).toContainText('the thread keeps an empty place for it')
  await dialog.getByRole('button', { name: 'Delete forever' }).click()
  await expect(items).toHaveCount(0)
  await open(page, 'article', id, '?comments')
  const thread = panel(page).getByTestId('comment-thread')
  await expect(thread.getByTestId('comment-trashed')).toBeVisible()
  await expect(thread).toContainText('The reply stays')

  // A viewer restores their own comment from the Trash but has no Delete forever.
  const viewer = await signIn(browser, reviewer.email)
  const mine = await viewer.request.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body: 'Reviewer note' }, headers: asPerson(viewer) })
  expect(mine.status(), await mine.text()).toBe(201)
  expect((await viewer.request.delete(`/p/${PID}/v1/comments/${DS}/${(await mine.json()).comment.id}`, { headers: asPerson(viewer) })).ok()).toBe(true)
  await viewer.goto(`/admin/p/${PID}/${DS}/trash?kind=comments`)
  const own = viewer.getByTestId('team-trash-row')
  await expect(own).toHaveCount(1)
  await expect(own).toContainText('Reviewer note')
  await expect(own.getByTestId('team-trash-restore')).toBeVisible()
  await expect(own.getByTestId('team-trash-purge')).toHaveCount(0)
  await viewer.context().close()
})

test('a deleted account: its comments show "Former member" with a neutral avatar (TES-538)', async ({ page, browser }) => {
  const email = `${uid('leaver-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email, name: 'Lee Leaver', password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  const leaverId = (await u.json()).user.id
  expect((await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'editor' } })).status()).toBeLessThan(300)
  const id = await create('article', { title: 'Left behind' })
  const leaver = await signIn(browser, email)
  const c = await leaver.request.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body: 'Notes from Lee' }, headers: asPerson(leaver) })
  expect(c.status(), await c.text()).toBe(201)
  await leaver.context().close()
  // A second person who leaves: two mentions of former members stay two people when the comment is edited.
  const email2 = `${uid('leaver2-')}@example.com`
  const u2 = await api.post('/v1/instance/users', { data: { email: email2, name: 'Lou Leaver', password: PASSWORD } })
  const leaver2Id = (await u2.json()).user.id
  expect((await api.post(`/v1/projects/${PID}/members`, { data: { email: email2, role: 'editor' } })).status()).toBeLessThan(300)
  const thanks = await api.post(`/p/${PID}/v1/comments/${DS}`, { data: { documentId: id, body: `Thanks, <@${leaverId}> and <@${leaver2Id}>` } })
  expect(thanks.status(), await thanks.text()).toBe(201)
  const thanksId = (await thanks.json()).comment.id
  for (const uidToDelete of [leaverId, leaver2Id]) expect((await api.delete(`/v1/instance/users/${uidToDelete}?force=true`)).ok()).toBe(true)
  await open(page, 'article', id, '?comments')
  const theirs = panel(page).getByTestId('comment').filter({ hasText: 'Notes from Lee' })
  await expect(theirs).toContainText('Former member')
  await expect(theirs.getByTestId('comment-former-avatar')).toBeVisible()
  await expect(panel(page).getByTestId('comment-mention')).toHaveText(['@Former member', '@Former member'])
  await expect(panel(page)).not.toContainText('Lee Leaver')
  await noSideScroll(page)
  const mine = panel(page).locator(`[data-comment="${thanksId}"]`)
  await mine.getByTestId('comment-menu').click()
  await page.getByTestId('comment-edit').click()
  const edit = panel(page).getByTestId('comment-edit-composer').getByTestId('comment-input')
  await expect(edit).toHaveValue('Thanks, @Former member and @Former member (2)')
  await edit.fill('Thanks, @Former member and @Former member (2) for everything')
  await edit.press('ControlOrMeta+Enter')
  await expect(panel(page).getByTestId('comment-edit-composer')).toHaveCount(0)
  await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/comments/${DS}/${thanksId}`)).json()).thread.comments.find((x: { id: string }) => x.id === thanksId).body)
    .toBe(`Thanks, <@${leaverId}> and <@${leaver2Id}> for everything`)
})
