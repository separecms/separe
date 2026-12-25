// TES-779, TES-822: the Studio's looks. Classic is the default; the account menu's Appearance switches to Calm and back
// (per person, kept in this browser). A look is a style only: in both, the sidebar shows the role's tools, the pins and
// More; pins come from More, the pinned rows, the Structure item's ⋯, the document menu and ⌘K; settings have a
// search; Help and Server admin are in the account menu. Desktop only.
import { test, expect, seeded, studio, PID } from '../support/fixtures.ts'
import type { Browser, Page } from '@playwright/test'

const PINS = `/v1/views/pin?scope=project:${PID}`

/** A signed-in page of another member, in the Classic look (the default) or Calm. */
async function signIn(browser: Browser, email: string, look: 'calm' | 'classic' = 'classic'): Promise<Page> {
  const { viewport } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport })
  if (look === 'calm') await ctx.addInitScript(() => localStorage.setItem('separe.look', 'calm'))
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: 'demo' } })
  expect(r.ok(), `sign in as ${email}`).toBeTruthy()
  return ctx.newPage()
}

/** Remove every pin of the signed-in person in the demo project (pins are stored on the server). */
async function clearPins(page: Page) {
  const { csrfToken } = await (await page.request.get('/v1/auth/me')).json()
  const { views } = await (await page.request.get(PINS)).json()
  for (const v of views) expect((await page.request.delete(`/v1/views/pin/${v.id}?scope=project:${PID}`, { headers: { 'x-csrf-token': csrfToken } })).ok()).toBeTruthy()
}

test('Appearance switches to Calm and back; the choice is kept after a reload', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.locator('html')).not.toHaveAttribute('data-calm')
  // TES-822: the one sidebar and top bar in Classic too: the role's tools and More; Help and Server admin in the account menu.
  await expect(page.getByTestId('nav-more')).toBeVisible()
  await expect(page.getByTestId('nav-section-content')).toHaveCount(0)
  await expect(page.getByTestId('topbar-help')).toHaveCount(0)
  await expect(page.getByTestId('server-admin-link')).toHaveCount(0)

  await page.getByRole('button', { name: /^Account menu for/ }).click()
  await page.getByTestId('account-appearance').click()
  await expect(page.getByTestId('appearance-high-contrast')).toHaveAttribute('data-disabled', '') // a setting of Calm
  await page.getByTestId('appearance-calm').click()
  await expect(page.locator('html')).toHaveAttribute('data-calm', '')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.getByRole('button', { name: /^Account menu for/ }).click()
  await page.getByTestId('account-appearance').click()
  await page.getByTestId('appearance-high-contrast').click()
  await expect(page.locator('html')).toHaveAttribute('data-calm', 'high')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  // The same top bar and sidebar in Calm.
  await expect(page.getByTestId('topbar-help')).toHaveCount(0)
  await expect(page.getByTestId('server-admin-link')).toHaveCount(0)
  await expect(page.getByTestId('nav-more')).toBeVisible()
  await expect(page.getByTestId('nav-section-content')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-calm', 'high')
  // `?` still opens the keyboard shortcuts, which link to Help (once the Studio is up after the reload).
  await expect(page.getByTestId('nav-more')).toBeVisible()
  await page.keyboard.press('?')
  await expect(page.getByTestId('shortcuts-sheet').getByRole('link', { name: 'Studio guide' })).toBeVisible()
  await page.keyboard.press('Escape')

  // ⌘K switches back.
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('dialog').getByRole('combobox').fill('classic look')
  await page.getByRole('option', { name: 'Switch to the Classic look' }).click()
  await expect(page.locator('html')).not.toHaveAttribute('data-calm')
  await expect(page.getByTestId('nav-more')).toBeVisible()
  await page.reload()
  await expect(page.locator('html')).not.toHaveAttribute('data-calm')
})

test("an editor's sidebar: Dashboard, Content, Media, Craft, Tasks, the pins and a searchable More", async ({ browser }) => {
  const page = await signIn(browser, 'mira@example.com')
  try {
    await clearPins(page)
    await page.goto(studio('/dashboard'))
    const tools = page.getByTestId('nav-tools')
    await expect(tools.locator('[data-nav]')).toHaveText([/^Dashboard/, /^Content/, /^Media/, /^Craft/, /^Inbox/, /^More/])
    // Only Tasks is a pill; other counts are quiet numbers in More.
    await page.getByTestId('nav-more').click()
    const more = page.getByTestId('nav-more-popover')
    await expect(more.getByTestId('more-releases')).toBeVisible()
    await expect(more.getByTestId('more-submissions')).toContainText(/\d+ new/)
    await expect(more).toContainText('Everything is also in')
    await more.getByTestId('nav-more-search').fill('calen')
    await expect(more.locator('[data-more-link]')).toHaveText(['Calendar'])
    await more.getByTestId('nav-more-search').fill('zzz')
    await expect(more).toContainText('No tool matches')
    await more.getByTestId('nav-more-search').fill('')
    // Arrow keys move from the search into the list; Enter opens the tool.
    await more.getByTestId('nav-more-search').press('ArrowDown')
    await expect(more.locator('[data-more-link]').first()).toBeFocused()

    // Pin Releases from More, open it from the sidebar, unpin it from its row.
    await more.getByTestId('more-pin-releases').click()
    await expect(page.getByTestId('nav-pinned')).toContainText('Releases')
    await expect(more.getByTestId('more-pin-releases')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await page.getByTestId('nav-pinned').getByRole('link', { name: 'Releases' }).click()
    await expect(page.getByTestId('nav-pinned').getByRole('link', { name: 'Releases' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('nav-more')).not.toHaveAttribute('aria-current', /.+/) // the pin is the open tool, not More
    await expect(page).toHaveURL(/\/releases$/)
    await page.getByTestId('nav-pinned').getByRole('listitem').first().hover()
    await page.getByTestId('pin-menu').click()
    await page.getByTestId('pin-unpin').click()
    await expect(page.getByTestId('nav-pinned')).toHaveCount(0)
  } finally { await clearPins(page); await page.context().close() }
})

test('pin a Structure place from its ⋯, a document from its menu and ⌘K; unpin from the same menus', async ({ browser }) => {
  const page = await signIn(browser, 'mira@example.com')
  try {
    await clearPins(page)
    await page.goto(studio('/content'))
    const row = page.locator('[data-desk-item][data-opens="documents"]').first()
    const title = (await row.innerText()).trim()
    await row.hover()
    await row.locator('xpath=..').getByTestId('structure-item-menu').click()
    await page.getByRole('menuitem', { name: 'Pin to the sidebar' }).click()
    await expect(page.getByTestId('nav-pinned')).toContainText(title)

    // ⌘K on the open list offers "Unpin this place" now.
    await row.click()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('dialog').getByRole('combobox').fill('unpin')
    await page.getByRole('option', { name: /Unpin this place/ }).click()
    await expect(page.getByTestId('nav-pinned')).toHaveCount(0)

    // The editor's document menu pins the open document (TES-792: the header's Document panels menu holds the
    // document's actions; the footer's ⋯ keeps the publishing ones).
    const { result: id } = await (await page.request.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('*[_type=="post"][0]._id')}`)).json()
    await page.goto(studio(`/content/post/${id}`))
    await page.getByTestId('editor-panels-menu').click()
    await page.locator('[data-action="document.pin"]').click()
    await expect(page.getByTestId('nav-pinned').getByRole('link')).toHaveCount(1)
    await page.getByTestId('editor-panels-menu').click()
    await expect(page.locator('[data-action="document.pin"]')).toHaveText('Unpin from the sidebar')
    await page.keyboard.press('Escape')
  } finally { await clearPins(page); await page.context().close() }
})

test('TES-822: the Calm look has the same sidebar and pin entries', async ({ browser }) => {
  const page = await signIn(browser, 'mira@example.com', 'calm')
  try {
    await page.goto(studio('/content'))
    await expect(page.locator('html')).toHaveAttribute('data-calm', '')
    await expect(page.getByTestId('nav-tools').locator('[data-nav]')).toHaveText([/^Dashboard/, /^Content/, /^Media/, /^Craft/, /^Inbox/, /^More/])
    const row = page.locator('[data-desk-item][data-opens="documents"]').first()
    await row.hover()
    await expect(row.locator('xpath=..').getByTestId('structure-item-menu')).toBeVisible()
  } finally { await page.context().close() }
})

test('settings: grouped by task, with a search over pages, the settings in them and plugins', async ({ browser }) => {
  const page = await signIn(browser, seeded.admin!.email)
  try {
    await page.goto(studio('/settings/general'))
    const nav = page.getByRole('navigation', { name: 'Settings sections' })
    await expect(nav.getByRole('heading', { level: 2 })).toHaveText(['Project', 'Content and AI', 'People and access', 'Data and safety', 'Delivery and extensions'])
    await page.getByTestId('settings-search').fill('webhook')
    const results = page.getByTestId('settings-search-results').getByRole('link')
    await expect(results.first()).toHaveText(/^Webhooks\s*API$/) // the page, then where it is
    await expect(results.filter({ hasText: 'Channels' })).toHaveCount(1) // TES-842: Notifications sends to chat webhooks
    await page.getByTestId('settings-search').press('ArrowDown')
    await expect(results.first()).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/settings\/api\/webhooks$/)
    await expect(page.getByTestId('settings-search')).toHaveValue('')
    await page.getByTestId('settings-search').fill('no such setting')
    await expect(nav).toContainText('No setting matches')
    await page.getByTestId('settings-search').press('Escape')
    await expect(nav.getByRole('heading', { level: 2 })).toHaveCount(5)

    // The words people use, and the settings of a plugin.
    const find = async (q: string, name: RegExp) => { await page.getByTestId('settings-search').fill(q); await expect(results.filter({ hasText: name }).first(), q).toBeVisible() }
    await find('2fa', /^Two-factor/)
    await find('schema', /^Schema/)
    await find('sitemap', /^Sitemap and robots\.txt/)
    await find('seo', /^SEO/)
    await find('agent', /^Agents/)
    // A setting inside a page: the page opens there, with the keyboard focus on it.
    await find('agent', /^Connect an agent/)
    await results.filter({ hasText: /^Connect an agent/ }).click()
    await expect(page).toHaveURL(/\/settings\/api\/connections#connect-agent$/)
    await expect(page.locator('#connect-agent')).toBeFocused()
    // Further down a page: its own scroller moves, never the app's frame with the top bar.
    await page.goto(studio('/settings/media#m-alt'))
    await expect(page.locator('#m-alt')).toBeFocused()
    await expect(page.locator('#m-alt')).toBeInViewport()
    expect((await page.getByRole('button', { name: /^Account menu for/ }).boundingBox())!.y).toBeGreaterThanOrEqual(0)
    await page.goto(studio('/settings/api/connections'))
    await page.getByTestId('connections-ai-agents').click() // and from there to Separe's own agents, and back
    await expect(page).toHaveURL(/\/settings\/ai\/agents$/)
    await page.getByTestId('agents-connect').click()
    await expect(page.locator('#connect-agent')).toBeInViewport()
    // One folded away under Advanced: it unfolds.
    await page.goto(studio('/settings/websites#preview-origins'))
    await expect(page.locator('#preview-origins')).toBeVisible()

    // Nothing here matches: the search goes on in the palette.
    await page.getByTestId('settings-search').fill('handbook')
    await page.getByTestId('settings-search-everything').click()
    await expect(page.getByRole('dialog').getByRole('combobox')).toHaveValue('handbook')
    await page.keyboard.press('Escape')

    // Server admin: the same search over its pages and sub-pages.
    await page.goto('/admin/instance/health')
    await page.getByTestId('admin-nav-search').fill('vacuum')
    await expect(page.getByTestId('admin-nav-search-results').getByRole('link')).toHaveText([/^Database & storage/, /^Maintenance\s*Database & storage$/])
    await page.getByTestId('admin-nav-search').press('Enter')
    await expect(page).toHaveURL(/\/admin\/instance\/database$/)
  } finally { await page.context().close() }
})

test('settings search: someone without the rights does not find what only an admin has', async ({ browser }) => {
  const page = await signIn(browser, 'rahul@example.com') // a viewer
  try {
    await page.goto(studio('/settings/members'))
    await expect(page.getByTestId('members-policy')).toHaveCount(0)
    const results = page.getByTestId('settings-search-results').getByRole('link')
    await page.getByTestId('settings-search').fill('member')
    await expect(results.filter({ hasText: /^Members/ }).first()).toBeVisible()
    await expect(results.filter({ hasText: 'Member emails' })).toHaveCount(0)
    for (const q of ['webhook', 'backup', 'smtp', 'cors']) {
      await page.getByTestId('settings-search').fill(q)
      await expect(page.getByRole('navigation', { name: 'Settings sections' }), q).toContainText('No setting matches')
    }
    // Two-factor: their own, in Account, not the project's policy.
    await page.getByTestId('settings-search').fill('2fa')
    await expect(results).toHaveText([/^Security\s*Account$/])
  } finally { await page.context().close() }
})

// TES-800, TES-822: one Assigned to me view across the forms (the assignee filter, in the URL), in both looks. The unread
// dot is a style of Classic: Calm shows new rows bold without it (the form's count stays).
test('Submissions: Assigned to me is one view across forms; the unread dot is Classic style', async ({ page }) => {
  await page.goto(studio('/submissions/quoteRequest'))
  await expect(page.locator('html')).not.toHaveAttribute('data-calm')
  await expect(page.getByTestId('submission-unread-dot').first()).toBeVisible()
  await expect(page.getByTestId('inbox-mine')).toHaveCount(1)
  await page.evaluate(() => { localStorage.setItem('separe.look', 'calm') })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-calm')
  const unread = page.locator('[data-testid="submission-row"][data-unread="true"]')
  await expect(unread.first()).toBeVisible()
  await expect(page.getByTestId('submission-unread-dot').first()).toBeHidden()
  await expect(page.getByTestId('submissions-unread').first()).toBeVisible()
  const mine = page.getByTestId('inbox-mine')
  await expect(mine).toHaveCount(1)
  await expect(mine).toHaveAttribute('href', /\/submissions\/all-forms\?assignee=me$/)
  await mine.click()
  await expect(page).toHaveURL(/\/submissions\/all-forms\?assignee=me/)
  await expect(mine).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('filter-chip-assignee')).toContainText('Assigned to me')
  await expect(page.getByTestId('submissions-all-forms').getByTestId('submission-row').first()).toBeVisible()
})
