// TES-585: project discussions (the `discussions` module) in the Studio, at desktop width and at 375 px (the mobile
// project). Each run creates its own project with two members: Eddie (editor) and Rita (viewer), a "Questions" category,
// and a discussion Eddie started (unread for the owner). Covered: the sidebar entry with its unread badge, the list
// (filters, category, search, empty state), a new discussion with a mention picked from the @ list, a reply, marking the
// answer, follow and unfollow, the admin's pin and lock (a locked discussion hides the composer for a viewer), the
// viewer's bell opening the discussion at the post, ⌘K "New discussion", keyboard reachability and no horizontal scroll.
import { test, expect, uid, adminApi, seeded, isPhoneWidth, sidebarTool } from '../support/fixtures.ts'
import type { APIRequestContext, Browser, Page } from '@playwright/test'

const DS = 'production'
const PASSWORD = 'discussions-e2e-password-1'

let PID = ''
let api: APIRequestContext
const people = { eddie: { email: '', id: '', name: 'Eddie Editor' }, rita: { email: '', id: '', name: 'Rita Reviewer' } }
let category = ''
let eddiesDiscussion = ''

const list = (path = '') => `/admin/p/${PID}/${DS}/discussions${path}`
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const csrfOf = new WeakMap<Page, string>()

async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  const page = await ctx.newPage()
  csrfOf.set(page, (await r.json()).csrfToken)
  return page
}
async function projectNav(page: Page) {
  if (isPhoneWidth(page)) {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    return page.getByRole('dialog').getByRole('navigation', { name: 'Project' })
  }
  return page.getByRole('navigation', { name: 'Project' }).first()
}

test.beforeAll(async ({ browser }) => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Discussions ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  for (const [key, role] of [['eddie', 'editor'], ['rita', 'viewer']] as const) {
    const email = `${uid(`${key}-`)}@example.com`
    const u = await api.post('/v1/instance/users', { data: { email, name: people[key].name, password: PASSWORD } })
    expect(u.status(), await u.text()).toBe(201)
    people[key] = { ...people[key], email, id: (await u.json()).user.id }
    const m = await api.post(`/v1/projects/${PID}/members`, { data: { email, role } })
    expect(m.status(), await m.text()).toBeLessThan(300)
  }
  const c = await api.post(`/v1/projects/${PID}/discussions/categories`, { data: { name: 'Questions', color: 'blue' } })
  expect(c.status(), await c.text()).toBe(201)
  category = (await c.json()).category.id
  // Eddie starts one (as Eddie: a person's session), so it is unread for the owner.
  const eddie = await signIn(browser, people.eddie.email)
  const d = await eddie.request.post(`/v1/projects/${PID}/discussions`, { headers: { 'x-csrf-token': csrfOf.get(eddie)! },
    data: { title: 'Where do we keep the brand assets?', body: 'I could not find the logo files. **Help?**', categoryId: category } })
  expect(d.status(), await d.text()).toBe(201)
  eddiesDiscussion = (await d.json()).discussion.id
  await eddie.context().close()
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

test('the sidebar entry with its unread badge, the list, filters, category, search and the empty state', async ({ page }) => {
  await page.goto(`/admin/p/${PID}/${DS}/content`)
  // TES-822: a row of the sidebar or an item of More on desktop, the sheet's entry on a phone.
  const entry = isPhoneWidth(page) ? (await projectNav(page)).locator('[data-nav="discussions"]') : await sidebarTool(page, 'discussions')
  await expect(entry).toBeVisible()
  await expect(entry).toContainText('1 unread')
  await entry.click()
  await expect(page.getByTestId('discussions-page')).toBeVisible()
  const row = page.getByTestId('discussion-row').filter({ hasText: 'Where do we keep the brand assets?' })
  await expect(row).toHaveAttribute('data-unread', 'true')
  await expect(row.getByTestId('discussion-category')).toHaveText('Questions')
  await expect(row.getByTestId('discussion-unread')).toBeVisible()
  await noSideScroll(page)

  // Filters: unanswered lists it; answered has nothing, so it is not offered (TES-825); then back to all.
  const pick = async (f: string) => {
    if (await page.getByTestId('discussion-filter').isVisible()) await page.getByTestId(`discussion-filter-${f}`).click()
    else { await page.getByTestId('discussion-filter-select').click(); await page.getByRole('option', { name: new RegExp(`^${f === 'all' ? 'All' : f[0].toUpperCase() + f.slice(1)}`) }).click() }
  }
  await page.getByTestId('discussion-filter-select').click()
  await expect(page.getByRole('option', { name: /^Answered/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await pick('unanswered')
  await expect(row).toBeVisible()
  await pick('all')
  // Search: posts too, any case.
  await page.getByTestId('discussion-search').fill('LOGO')
  await expect(row).toBeVisible()
  await page.getByTestId('discussion-search').fill('no such words')
  await expect(page.getByTestId('discussions-empty')).toBeVisible()
  await page.getByTestId('discussion-search').fill('')
  await expect(row).toBeVisible()
  // Opening it marks it read: the badge goes.
  await row.getByTestId('discussion-link').click()
  await expect(page.getByTestId('discussion-title')).toHaveText('Where do we keep the brand assets?')
  await page.goto(list())
  await expect(page.getByTestId('discussion-row').filter({ hasText: 'brand assets' })).toHaveAttribute('data-unread', 'false')
})

test('a new discussion with a mention, a reply, the answer, follow and unfollow, and the history', async ({ page }) => {
  await page.goto(list())
  await page.getByTestId('discussion-new').click()
  const dialog = page.getByTestId('new-discussion-dialog')
  await expect(dialog).toBeVisible()
  // The title is required.
  const input = dialog.getByTestId('comment-input')
  await input.fill('Is the style guide final? ')
  await dialog.getByTestId('comment-submit').click()
  await expect(dialog.getByText('Give the discussion a title.')).toBeVisible()
  await dialog.getByTestId('new-discussion-title').fill('Style guide review')
  // Typed again from an empty field, as the comments spec does: the @ list opens on the typed keys.
  await input.fill('')
  await input.click()
  await input.pressSequentially('Is the style guide final? @Rit')
  const mentions = dialog.getByTestId('mention-list')
  await expect(mentions.getByRole('option', { name: /Rita Reviewer/ })).toBeVisible()
  await input.press('Enter')
  await dialog.getByTestId('comment-submit').click()
  await expect(page.getByTestId('discussion-title')).toHaveText('Style guide review')
  await expect(page.getByTestId('discussion-first-post')).toContainText('@Rita Reviewer')
  await expect(page.getByTestId('discussion-unfollow')).toBeVisible() // the author follows
  await noSideScroll(page)

  // A reply, numbered #1.
  const reply = page.getByTestId('discussion-reply-composer').getByTestId('comment-input')
  await reply.fill('Yes: final since Monday.')
  await page.getByTestId('discussion-reply-composer').getByTestId('comment-submit').click()
  const first = page.getByTestId('discussion-reply').first()
  await expect(first).toContainText('Yes: final since Monday.')
  await expect(first.getByTestId('discussion-reply-number')).toHaveText('#1')
  // Mark it as the answer (the author), then take it back.
  await first.getByTestId('comment-menu').click()
  await page.getByTestId('discussion-mark-answer').click()
  await expect(first.getByTestId('discussion-answer-badge')).toBeVisible()
  await expect(page.getByTestId('discussion-answered-link')).toContainText('Answered in #1')
  // The first menu has closed (its exit animation done) before the trigger is pressed again.
  await expect(page.getByRole('menu')).toBeHidden()
  await first.getByTestId('comment-menu').click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.getByTestId('discussion-unmark-answer').click()
  await expect(first.getByTestId('discussion-answer-badge')).toBeHidden()
  // Unfollow and follow again.
  await page.getByTestId('discussion-unfollow').click()
  await expect(page.getByTestId('discussion-follow')).toBeVisible()
  await page.getByTestId('discussion-follow').click()
  await expect(page.getByTestId('discussion-unfollow')).toBeVisible()
  // The history of changes.
  await page.getByTestId('discussion-history').click()
  const sheet = page.getByTestId('discussion-history-sheet')
  await expect(sheet.getByTestId('discussion-history-list')).toContainText(/started the discussion/i)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})

test('the admin pins and locks; the viewer reads, sees the lock and opens the bell at the post', async ({ page, browser }) => {
  await page.goto(list(`/${eddiesDiscussion}`))
  await expect(page.getByTestId('discussion-aside')).toBeVisible()
  await page.getByTestId('discussion-pin').click()
  await expect(page.getByTestId('discussion-pin')).toHaveAttribute('data-state', 'checked')
  await page.getByTestId('discussion-lock').click()
  await expect(page.getByTestId('discussion-lock')).toHaveAttribute('data-state', 'checked')
  await page.goto(list())
  const top = page.getByTestId('discussion-row').first()
  await expect(top).toHaveAttribute('data-discussion', eddiesDiscussion) // pinned first
  await expect(top.getByTestId('discussion-pinned')).toBeVisible()
  await expect(top.getByTestId('discussion-locked')).toBeVisible()

  const rita = await signIn(browser, people.rita.email)
  try {
    // The mention from the previous test is in Rita's bell; it opens the discussion at the post. The mention made her
    // a follower, so the later reply of that test is there too, as a reply.
    await rita.goto(list())
    await expect(rita.getByTestId('discussion-new')).toHaveCount(0) // a viewer reads only
    await rita.getByTestId('comment-notifications').click()
    await expect(rita.locator('[data-testid="comment-notification"][data-reason="reply"]').filter({ hasText: 'Style guide review' })).toBeVisible()
    // TES-824: one thread in the bell; the earlier mention is under "1 more in this thread".
    const thread = rita.getByTestId('notification-thread').filter({ hasText: 'Style guide review' })
    await expect(thread).toHaveCount(1)
    await thread.getByTestId('notification-thread-more').click()
    const n = rita.locator('[data-testid="comment-notification"][data-reason="mention"]').filter({ hasText: 'Style guide review' })
    await expect(n).toBeVisible()
    await n.click()
    await expect(rita.getByTestId('discussion-title')).toHaveText('Style guide review')
    await expect(rita).toHaveURL(/\?post=/)
    // A locked discussion: no composer, a note instead.
    await rita.goto(list(`/${eddiesDiscussion}`))
    await expect(rita.getByTestId('discussion-locked-note')).toContainText('locked')
    await expect(rita.getByTestId('discussion-reply-composer')).toHaveCount(0)
    await expect(rita.getByTestId('discussion-pin')).toHaveCount(0)
    await noSideScroll(rita)
  } finally { await rita.context().close() }
  await page.goto(list(`/${eddiesDiscussion}`))
  await page.getByTestId('discussion-lock').click()
  await page.getByTestId('discussion-pin').click()
  await expect(page.getByTestId('discussion-pin')).toHaveAttribute('data-state', 'unchecked')
})

test('keyboard: ⌘K "New discussion" opens the composer; the list is reachable with Tab', async ({ page }) => {
  test.skip(test.info().project.name === 'mobile', 'the palette shortcut is a desktop keyboard flow')
  await page.goto(list())
  await expect(page.getByTestId('discussion-list')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('New discussion')
  await page.getByRole('option', { name: /New discussion/ }).first().click()
  await expect(page.getByTestId('new-discussion-dialog')).toBeVisible()
  await expect(page.getByTestId('new-discussion-title')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('new-discussion-dialog')).toBeHidden()
  // Tab from the search reaches a discussion's link; Enter opens it.
  await page.getByTestId('discussion-search').focus()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    if (await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'discussion-link')) break
  }
  await expect(page.locator(':focus')).toHaveAttribute('data-testid', 'discussion-link')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('discussion-page')).toBeVisible()
})
