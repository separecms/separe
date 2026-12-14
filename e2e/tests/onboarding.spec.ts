// TES-778: a person's first minutes. New people (created here, after the server started) see the welcome on their
// first visit to a project, by role (TES-825: one step; developers and admins can open Connect your agent from it);
// the tour starts from Help, its steps work with the keyboard and Esc ends it; nothing repeats after a reload; Help
// replays both; an admin starts a member's welcome over. Every other spec keeps the welcome away
// (support/fixtures.ts WELCOME_SWITCH); these contexts turn it back on. Desktop only.
import { test, expect, seeded, studio, uid, PID, welcomeOn } from '../support/fixtures.ts'
import type { APIRequestContext, Browser, Page } from '@playwright/test'

const PASSWORD = 'e2e-welcome-password-1'

/** A new account with a role in the demo project. */
async function newMember(api: APIRequestContext, role: 'editor' | 'admin') {
  const email = `${uid(`welcome-${role}-`)}@welcome.test`
  const created = await api.post('/v1/instance/users', { data: { email, name: `Wendy ${role}`, password: PASSWORD } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const added = await api.post(`/v1/projects/${PID}/members`, { data: { email, role, currentPassword: seeded.admin!.password } }) // TES-596: admin asks for the step-up
  expect(added.ok(), await added.text()).toBeTruthy()
  return { email, id: (await created.json()).user.id as string }
}

/** Remove the accounts a test made (their tokens and welcome state go with them). */
async function remove(api: APIRequestContext, ...ids: string[]) {
  for (const id of ids) expect((await api.delete(`/v1/instance/users/${id}?force=true`)).ok()).toBe(true)
}

/** The member's own browser, with the welcome switched on (a first visit as it really is). */
async function signIn(browser: Browser, email: string): Promise<Page> {
  const { viewport } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport })
  await welcomeOn(ctx)
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), `sign in as ${email}`).toBeTruthy()
  return ctx.newPage()
}

/** Open the dashboard and wait until the Studio has read the person's welcome state. */
async function openProject(page: Page, path = '/dashboard') {
  const state = page.waitForResponse((r) => r.url().endsWith('/v1/auth/onboarding') && r.request().method() === 'GET')
  await page.goto(studio(path))
  await state
}

/** The next save of the person's welcome state (a reload before it lands would find the welcome still due). */
const saved = (page: Page) => page.waitForResponse((r) => r.url().endsWith('/v1/auth/onboarding') && r.request().method() === 'PATCH')

test('an editor: the one-step welcome by role, the tour from Help by keyboard, nothing again after a reload', async ({ browser, api }) => {
  const m = await newMember(api, 'editor')
  const page = await signIn(browser, m.email)
  try {
    await openProject(page)
    const dialog = page.getByTestId('welcome-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAttribute('data-welcome-role', 'editor')
    await expect(dialog.getByRole('heading', { name: 'Welcome, Wendy' })).toBeVisible()
    await expect(dialog.getByTestId('welcome-lead')).toContainText('You write and publish content here')
    await expect(dialog.getByTestId('welcome-actions').locator('[data-action]')).toHaveCount(3)
    await expect(dialog.getByTestId('welcome-agent')).toHaveCount(0) // TES-825: no agent step for editors
    await expect(dialog.getByTestId('welcome-done')).toBeFocused()

    const done = saved(page)
    await page.keyboard.press('Enter')
    expect((await (await done).json()).welcome.status).toBe('done')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('tour-step')).toHaveCount(0) // TES-825: the tour starts from Help

    // The tour: up to five stops; → and ← move, the focus stays on Next. A stop whose control is not on screen is left
    // out: the seeded server has no AI model, so there is no Ask button and the tour has four stops.
    await openProject(page, '/help')
    await page.getByTestId('help-welcome').getByTestId('help-tour-start').click()
    const ask = await page.getByTestId('assistant-open-topbar').isVisible()
    const ids = ['projects', 'content', ...(ask ? ['ask'] : []), 'tasks', 'help']
    const step = page.getByTestId('tour-step')
    await expect(step).toHaveAttribute('data-step', 'projects')
    await expect(step.getByTestId('tour-progress')).toHaveText(`Step 1 of ${ids.length}`)
    await expect(step.getByTestId('tour-next')).toBeFocused()
    await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-anchor', 'project-switcher')
    await expect(step.getByTestId('tour-back')).toBeDisabled()
    for (const id of ids.slice(1)) {
      await page.keyboard.press('ArrowRight')
      await expect(step).toHaveAttribute('data-step', id)
      await expect(step.getByTestId('tour-next')).toBeFocused()
    }
    await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-anchor', 'account') // TES-822: Help is in the account menu
    await page.keyboard.press('ArrowLeft')
    await expect(step).toHaveAttribute('data-step', 'tasks')
    await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-anchor', /^(nav-tasks|search)$/)
    await page.keyboard.press('ArrowRight')
    await expect(step.getByTestId('tour-next')).toHaveText('Done')
    const stored = saved(page)
    await page.keyboard.press('Enter')
    await expect(step).toHaveCount(0)
    const state = await (await stored).json()
    expect(state.tour.status).toBe('done')
    expect(state.tour.seen).toEqual(expect.arrayContaining(ids))

    await openProject(page)
    await expect(page.getByTestId('nav-tools')).toBeVisible()
    await expect(page.getByTestId('welcome-dialog')).toHaveCount(0)
    await expect(page.getByTestId('tour-step')).toHaveCount(0)
  } finally { await page.context().close(); await remove(api, m.id) }
})

test('an admin: the admin welcome, replay from Help, and starting a member\'s welcome over', async ({ browser, api }) => {
  const admin = await newMember(api, 'admin')
  const member = await newMember(api, 'editor')
  const page = await signIn(browser, admin.email)
  const theirs = await signIn(browser, member.email)
  try {
    await openProject(page)
    const dialog = page.getByTestId('welcome-dialog')
    await expect(dialog).toHaveAttribute('data-welcome-role', 'admin')
    await expect(dialog.getByTestId('welcome-lead')).toContainText('You run this project')
    await expect(dialog.locator('[data-action="members"]')).toBeVisible()
    // Developers and admins can connect their agent from the welcome (the full connect dialog).
    await dialog.getByTestId('welcome-agent').click()
    await expect(page.getByTestId('connect-clients')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('connect-clients')).toHaveCount(0)
    await expect(dialog).toBeVisible()
    const skipped = saved(page)
    await page.keyboard.press('Escape')
    expect((await (await skipped).json()).welcome.status).toBe('skipped')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('tour-step')).toHaveCount(0) // skipped: no tour
    // TES-835: the demo project requires two-factor authentication of its admins; the prompt waits for the welcome.
    const prompt = page.getByTestId('two-factor-prompt')
    await expect(prompt).toBeVisible()
    await prompt.getByTestId('two-factor-remind-later').click()
    await expect(prompt).toHaveCount(0)

    // Help › Welcome and tour.
    await openProject(page, '/help')
    await expect(page.getByTestId('welcome-dialog')).toHaveCount(0)
    const card = page.getByTestId('help-welcome')
    await card.getByTestId('help-tour-start').click()
    await expect(page.getByTestId('tour-step')).toHaveAttribute('data-step', 'projects')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tour-step')).toHaveCount(0)
    await card.getByTestId('help-welcome-open').click()
    await expect(page.getByTestId('welcome-dialog')).toHaveAttribute('data-welcome-role', 'admin')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('welcome-dialog')).toHaveCount(0)

    // The member has finished theirs.
    await openProject(theirs)
    await expect(theirs.getByTestId('welcome-dialog')).toBeVisible()
    const theirSkip = saved(theirs)
    await theirs.keyboard.press('Escape')
    await theirSkip
    await expect(theirs.getByTestId('welcome-dialog')).toHaveCount(0)

    // Settings › Members: the row's menu starts it over.
    await page.goto(studio('/settings/members'))
    await page.getByRole('button', { name: `Actions for ${member.email}` }).click()
    const reset = page.waitForResponse((r) => r.url().endsWith(`/members/${member.id}/onboarding`) && r.request().method() === 'DELETE')
    await page.getByTestId('member-reset-welcome').click()
    expect((await reset).ok()).toBeTruthy()
    await expect(page.getByText('sees the welcome again')).toBeVisible()

    await openProject(theirs)
    await expect(theirs.getByTestId('welcome-dialog')).toBeVisible()
  } finally { await page.context().close(); await theirs.context().close(); await remove(api, admin.id, member.id) }
})
