// TES-925: Organization settings › Backups. An administrator turns one policy on for every project: the dry run names
// what waits, the project's own page becomes read-only, its admin still backs up now, a failing target shows first,
// and turning the policy off gives the project its schedule back.
import { request, type APIRequestContext, type Browser } from '@playwright/test'
import { test, expect, seeded, uid } from '../support/fixtures.ts'

const PASSWORD = 'org-backups-e2e-password-1'

async function person(api: APIRequestContext, name: string) {
  const email = `${uid('orgbak-')}@example.com`
  expect((await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } })).status()).toBe(201)
  return email
}
/** The API as this person: the session cookie and its CSRF header. */
async function client(email: string) {
  const login = await request.newContext({ baseURL: seeded.url })
  const csrf = (await (await login.post('/v1/auth/login', { data: { email, password: PASSWORD } })).json()).csrfToken as string
  const storageState = await login.storageState()
  await login.dispose()
  return request.newContext({ baseURL: seeded.url, storageState, extraHTTPHeaders: { 'x-csrf-token': csrf } })
}
async function signedIn(browser: Browser, email: string) {
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport: test.info().project.use.viewport })
  expect((await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })).ok()).toBe(true)
  return ctx.newPage()
}

test('one policy for every project: the dry run, the read-only project, a failing target and off again', async ({ browser, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'the Studio is desktop first')
  test.setTimeout(120_000)
  const boss = await person(api, 'Backup Boss'), editor = await person(api, 'Project Admin')
  const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: uid('Backup Org '), slug: uid('orgbak-'), administratorEmail: boss } })
  expect(org.status(), await org.text()).toBe(201)
  const oid = (await org.json()).organization.id as string
  const as = await client(boss)
  const project = async (name: string) => {
    const r = await as.post(`/v1/organizations/${oid}/projects`, { data: { name } })
    expect(r.status(), await r.text()).toBe(201)
    return (await r.json()).project.id as string
  }
  const shop = await project('Shop'), blog = await project('Blog')
  expect((await as.post(`/v1/projects/${shop}/backup/schedules`, { data: { name: 'Nightly shop', cron: '0 3 * * *', target: 'local', retention: { keepLast: 3 } } })).ok()).toBe(true)
  const member = await api.post(`/v1/projects/${shop}/members`, { data: { email: editor, role: 'admin', currentPassword: seeded.admin!.password } })
  expect(member.ok(), await member.text()).toBe(true)

  // The administrator: no policy yet, then one on the server disk that leaves the blog out.
  const page = await signedIn(browser, boss)
  await page.goto(`/admin/organizations/${oid}/settings/backups`)
  await expect(page.getByText('No backup policy yet')).toBeVisible()
  await page.getByRole('button', { name: 'Set up the policy' }).click()
  await expect(page).toHaveURL(/\/settings\/backups\/policy$/)
  await page.getByTestId('org-backups-on').click()
  await expect(page.getByTestId('org-backups-save')).toBeDisabled() // a policy needs a target
  await page.locator('[data-target="local"]').getByRole('switch').click()
  await expect(page.getByTestId('org-backups-disk-only')).toContainText('a lost server or disk loses the websites and their backups together')
  await page.getByLabel('Leave a project out').click()
  await page.getByRole('option', { name: 'Blog' }).click()
  await expect(page.getByTestId('org-backups-save')).toBeDisabled() // and a reason
  await page.getByLabel('Why Blog is left out').fill('Its agency backs it up')
  await page.getByTestId('org-backups-save').click()
  const plan = page.getByTestId('org-backups-plan')
  await expect(plan.locator(`[data-project="${shop}"]`)).toContainText('Waits: schedule “Nightly shop”')
  await expect(plan.locator(`[data-project="${blog}"]`)).toHaveCount(0)
  expect((await (await as.get(`/v1/organizations/${oid}/backups`)).json()).policy.configured, 'the dialog changed nothing yet').toBe(false)
  await page.getByTestId('org-backups-confirm').click()
  await expect(page.getByText('Backup policy saved')).toBeVisible()

  // The overview: covered and left out, and a backup right away.
  await page.getByTestId('org-backups-tab-projects').click()
  const row = page.locator(`[data-project="${shop}"]`)
  await expect(row).toHaveAttribute('data-status', 'waiting')
  await expect(page.locator(`[data-project="${blog}"]`)).toContainText('Its agency backs it up')
  await row.getByRole('button', { name: 'Back up Shop now' }).click()
  await expect(row).toHaveAttribute('data-status', 'ok', { timeout: 30_000 })
  await page.getByTestId('org-backups-tab-history').click()
  await expect(page.getByRole('table', { name: 'Backup history' })).toContainText('Shop')

  // The project's admin sees the plan, cannot change it, backs up now, and has no way into the organization's page.
  const theirs = await signedIn(browser, editor)
  await theirs.goto(`/admin/p/${shop}/production/settings/data/backups`)
  await expect(theirs.getByTestId('organization-backups')).toContainText('sets the backups of this project')
  await expect(theirs.getByTestId('organization-backups').getByRole('link', { name: 'Organization backups' })).toHaveCount(0)
  await expect(theirs.getByTestId('schedules-wait')).toBeVisible()
  await expect(theirs.getByRole('button', { name: 'Add schedule' })).toHaveCount(0)
  await expect(theirs.getByRole('switch', { name: /Nightly shop/ })).toBeDisabled()
  await theirs.getByRole('button', { name: 'Back up now' }).click()
  await theirs.getByRole('dialog').getByLabel('Label').fill('Before the sale')
  await theirs.getByRole('dialog').getByRole('button', { name: 'Back up now' }).click()
  await expect(theirs.getByText('Before the sale').first()).toBeVisible({ timeout: 30_000 })
  // The snapshot of the policy can be restored, not deleted; their own can.
  const policyRow = theirs.getByRole('row').filter({ hasText: 'Organization backup' })
  await policyRow.getByRole('button', { name: /^Actions/ }).click()
  await expect(theirs.getByRole('menuitem', { name: /Restore/ })).toBeVisible()
  await expect(theirs.getByRole('menuitem', { name: /Delete/ })).toHaveCount(0)
  await theirs.keyboard.press('Escape')
  await theirs.goto(`/admin/organizations/${oid}/settings/backups`)
  await expect(theirs.getByTestId('org-backups-projects')).toHaveCount(0)

  // A target that cannot be reached: the project is first, with the reason.
  await page.getByTestId('org-backups-tab-policy').click()
  await page.getByRole('button', { name: 'Add target' }).click()
  const form = page.getByTestId('target-form')
  await form.getByLabel('Name').fill('offsite')
  for (const [label, value] of [['Endpoint', 'http://127.0.0.1:9'], ['Bucket', 'backups'], ['Access key ID', 'AKIAEXAMPLE1'], ['Secret access key', 'e2e-secret-value']]) await form.getByLabel(new RegExp(`^${label}( \\*)?$`)).fill(value)
  await form.getByRole('button', { name: 'Add target' }).click()
  await expect(form).toBeHidden()
  await expect(page.locator('[data-target]').filter({ hasText: 'offsite' }).getByRole('switch')).toBeChecked() // a new target is for the policy
  await page.getByTestId('org-backups-save').click()
  await expect(page.getByTestId('org-backups-save')).toBeDisabled()
  await page.getByTestId('org-backups-tab-projects').click()
  await row.getByRole('button', { name: 'Back up Shop now' }).click()
  await expect(row).toHaveAttribute('data-status', 'failing', { timeout: 60_000 })
  await expect(row).toContainText('offsite')
  await theirs.goto(`/admin/p/${shop}/production/settings/data/backups`)
  await expect(theirs.getByTestId('organization-backups')).toContainText('failed')
  await expect(theirs.locator('[data-target]').filter({ hasText: 'offsite' }).getByRole('button')).toHaveCount(0)

  // Off: the project's own schedule runs again.
  await page.getByTestId('org-backups-tab-policy').click()
  await page.getByTestId('org-backups-on').click()
  await page.getByTestId('org-backups-save').click()
  await expect(page.getByTestId('org-backups-plan').locator(`[data-project="${shop}"]`)).toContainText('Runs again: schedule “Nightly shop”')
  await page.getByTestId('org-backups-confirm').click()
  await expect(page.getByText('Backup policy off')).toBeVisible()
  await theirs.reload()
  await expect(theirs.getByRole('switch', { name: /Nightly shop/ })).toBeEnabled()
  await expect(theirs.getByTestId('organization-backups')).toHaveCount(0)
  await Promise.all([page.context().close(), theirs.context().close(), as.dispose()])
})
