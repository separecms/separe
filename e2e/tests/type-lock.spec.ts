// TES-684: a locked document type (the type_locks module, on in the demo). The demo's policies are locked in the schema
// (options.locked): Content shows a padlock next to them, the list has no New button, and their editor is read-only
// with a notice. An editor gets no unlock control; an admin unlocks the type for an hour, edits, and locks it again.
// The lock is the project's state, shared by every test that runs at the same time, so this file runs once (desktop
// project) and checks 375 px in its own page; the module switch is not toggled here (test/type-lock.test.ts covers it).
import type { Browser, Page } from '@playwright/test'
import { test, expect, uid, openDoc, studio, adminApi, seeded, PID } from '../support/fixtures.ts'

const PASSWORD = 'type-lock-e2e-password-1'
const DOC = 'privacy-policy'
let editorEmail = ''

test.describe.configure({ mode: 'serial' })
test.skip(() => test.info().project.name === 'mobile', 'the lock is shared state: one run, with a 375 px check inside')

test.beforeAll(async () => {
  const api = await adminApi()
  editorEmail = `${uid('lock-editor-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email: editorEmail, name: uid('Lock Editor '), password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  const m = await api.post(`/v1/projects/${PID}/members`, { data: { email: editorEmail, role: 'editor' } })
  expect(m.status(), await m.text()).toBeLessThan(300)
  await api.dispose()
})

// Whatever happened, the type goes back to the schema's lock and the test's draft is gone.
test.afterAll(async () => {
  const api = await adminApi()
  await api.put(`/v1/projects/${PID}/type-locks/policy`, { data: { locked: false } })
  await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.discard', draftId: `drafts.${DOC}`, publishedId: DOC }] } })
  await api.delete(`/v1/projects/${PID}/type-locks/policy`)
  await api.dispose()
})

async function signIn(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  return ctx.newPage()
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const notice = (page: Page) => page.getByTestId('type-lock-notice')

test('a locked type: the padlock in Content and the list, no New button, a read-only editor with the notice', async ({ page }) => {
  await page.goto(studio('/content'))
  const item = page.locator('[data-desk-item]').filter({ hasText: 'Policies' })
  await expect(item.getByTestId('type-lock-icon')).toBeVisible()
  await item.click()
  // TES-822: the type's list opens wide on desktop (the database view), the list pane on a phone.
  const list = page.getByTestId('desk-list').or(page.getByTestId('pages-database'))
  await expect(list.getByTestId('type-lock-icon').first()).toBeVisible()
  await expect(page.getByTestId('doc-list-new')).toHaveCount(0)
  await expect(page.getByTestId('database-new')).toHaveCount(0)
  await expect(list.getByRole('button', { name: 'New', exact: true })).toHaveCount(0)

  await openDoc(page, 'policy', DOC)
  await expect(notice(page)).toHaveAttribute('data-state', 'locked')
  await expect(notice(page)).toContainText('This type is locked. Documents cannot be edited.')
  await expect(notice(page)).toContainText('Locked in the schema')
  await expect(page.getByTestId('publish-button')).toHaveCount(0) // TES-820: a read-only editor has no Publish
  await expect(page.getByRole('textbox', { name: 'Summary' })).not.toBeEditable()
  // The admin's control is in the notice; at 375 px everything fits without horizontal scroll.
  await expect(notice(page).getByTestId('type-unlock')).toBeVisible()
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(notice(page)).toBeVisible()
  await noSideScroll(page)
})

test('an editor reads the notice but has no unlock control', async ({ browser }) => {
  const page = await signIn(browser, editorEmail)
  await openDoc(page, 'policy', DOC)
  await expect(notice(page)).toHaveAttribute('data-state', 'locked')
  await expect(notice(page).getByTestId('type-unlock')).toHaveCount(0)
  await expect(page.getByTestId('publish-button')).toHaveCount(0)
  await page.context().close()
})

test('an admin unlocks the type for an hour, edits, and locks it again', async ({ page }) => {
  await openDoc(page, 'policy', DOC)
  await notice(page).getByTestId('type-unlock').click()
  await page.getByTestId('type-unlock-1h').click()
  await expect(notice(page)).toHaveAttribute('data-state', 'unlocked-until')
  await expect(notice(page)).toContainText(/Unlocked until .+, then locked again/)
  const summary = page.getByRole('textbox', { name: 'Summary' })
  await expect(summary).toBeEditable()
  await summary.fill('What personal data the demo collects, and how to have it deleted.')
  await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
  // Lock now: back to the schema's lock; the editor is read-only again.
  await notice(page).getByTestId('type-lock-again').click()
  await expect(notice(page)).toHaveAttribute('data-state', 'locked')
  await expect(summary).not.toBeEditable()
  await expect(page.getByTestId('publish-button')).toHaveCount(0)
})
