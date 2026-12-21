// TES-861: the role matrix in the Studio. Each person of the demo signs in (their own browser context) and the screens
// match test/role-matrix.ts: the project sidebar's tools (rows and More), the members table (emails, account status,
// Invite member), Server admin in the account menu, and the editor of a post (read only, publish allowed or not). The
// same matrix is checked over HTTP and MCP by test/role-matrix.test.ts. Desktop only.
import { test, expect, seeded, studio, openDoc } from '../support/fixtures.ts'
import type { Browser, Page } from '@playwright/test'
import { PEOPLE, permissionsIn, person, type Person } from '../../test/role-matrix.ts'

test.describe.configure({ mode: 'parallel' })

async function signIn(browser: Browser, p: Person) {
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  const r = await context.request.post('/v1/auth/login', { data: { email: p.email, password: 'demo' } })
  expect(r.status(), await r.text()).toBe(200)
  return context
}

/** The tools of the project sidebar: its rows and the items of More (plugin pages and pins left out). */
async function sidebarTools(page: Page): Promise<string[]> {
  const nav = page.getByRole('navigation', { name: 'Project' }).first()
  await expect(nav.getByTestId('nav-more')).toBeVisible()
  const rows = await nav.getByTestId('nav-tools').locator('[data-nav]').evaluateAll((els) => els.map((e) => e.getAttribute('data-nav') ?? ''))
  await nav.getByTestId('nav-more').click()
  const more = page.getByTestId('nav-more-popover')
  await expect(more).toBeVisible()
  const items = await more.locator('[data-testid^="more-"]').evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').slice('more-'.length)))
  await page.keyboard.press('Escape')
  return [...rows.filter((k) => k !== 'more' && !k.startsWith('pin:')), ...items.filter((k) => !k.startsWith('pin-') && !k.startsWith('/'))].sort()
}

for (const p of PEOPLE.filter((x) => x.nav)) {
  test(`${p.key} (${p.is}): the Demo site as the role matrix says`, async ({ browser }) => {
    const context = await signIn(browser, p)
    const page = await context.newPage()
    const perms = permissionsIn(p, 'demo')

    await page.goto(studio('/dashboard'))
    await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
    expect(await sidebarTools(page), 'the sidebar tools').toEqual([...p.nav!].sort())

    // Server admin is in the account menu of the instance admin only.
    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await expect(page.getByRole('menuitem', { name: 'Log out' })).toBeVisible()
    await expect(page.getByTestId('account-server-admin')).toHaveCount(p.serverAdmin ? 1 : 0)
    await page.keyboard.press('Escape')

    // The members: emails for admins and who may publish (TES-865); account status and Invite member are for admins.
    await page.goto(studio('/settings/members/members'))
    await expect(page.getByText(person('leo').email, { exact: true })).toHaveCount(p.sees.memberEmails ? 1 : 0)
    await expect(page.getByText(person('freya').name, { exact: true })).toBeVisible() // the person from the other organization is a member too
    await expect(page.getByRole('columnheader', { name: /^Status/ })).toHaveCount(p.sees.memberAccounts ? 1 : 0)
    await expect(page.getByTestId('invite-members')).toHaveCount(perms.includes('admin') ? 1 : 0)

    // A post in the editor: read only for viewers; the Publish button only works with content:publish.
    const readsPosts = !p.projects.demo?.readTypes || p.projects.demo.readTypes.includes('post')
    if (readsPosts) {
      await openDoc(page, 'post', 'hello-world')
      if (!perms.includes('content:write')) {
        await expect(page.getByText('Read only.', { exact: true })).toBeVisible()
        await expect(page.getByTestId('publish-button')).toHaveCount(0)
      } else if (!perms.includes('content:publish')) await expect(page.getByTestId('publish-button')).toBeDisabled()
      else await expect(page.getByTestId('publish-button')).toHaveCount(1)
    }
    await context.close()
  })
}

test('an organization administrator without a project role opens the Acme website; the Demo site is not found for him', async ({ browser }) => {
  const context = await signIn(browser, person('daniel'))
  const page = await context.newPage()
  const acme = seeded.organizations!.acme!
  await page.goto(`/admin/p/${acme.projectId}/production/dashboard`)
  await expect(page.getByRole('heading', { name: 'Acme website', level: 1 })).toBeVisible()
  const tools = await sidebarTools(page)
  expect(tools).toContain('activity') // admin of the project through the organization role
  // TES-902: a project the person is not in is a project that does not exist for them: the not-found state, not "no access".
  await page.goto(studio('/dashboard'))
  await expect(page.getByTestId('full-page-state')).toHaveAttribute('data-state', 'not_found')
  await expect(page.getByRole('heading', { name: 'Project not found' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toHaveCount(0)
  await context.close()
})
