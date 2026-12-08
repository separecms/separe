// TES-364: Studio lists that can grow page on the server with the shared DataTable: page numbers, page size, total,
// sortable headers, all in the URL (reload and back keep them). Runs on desktop and at 375 px.
import { test, expect, studio, uid, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const pager = (page: Page) => page.getByRole('navigation', { name: 'Pagination' })

test('API tokens: pages of 25, next page and page size in the URL, sort by name', async ({ page, api }, info) => {
  const mobile = info.project.name === 'mobile'
  const prefix = uid('Paged ')
  const ids: string[] = []
  for (let i = 0; i < 30; i++) {
    const r = await api.post(`/v1/projects/${PID}/tokens`, { data: { label: `${prefix} ${String(i).padStart(2, '0')}`, role: 'viewer' } })
    expect(r.ok(), await r.text()).toBeTruthy()
    ids.push((await r.json()).token.id)
  }
  try {
    await page.goto(studio('/settings/api/tokens?pageSize=25'))
    const table = page.getByRole('table', { name: 'API tokens' })
    await expect(table.getByTestId('token-row')).toHaveCount(25)
    await expect(pager(page)).toContainText(/1–25 of \d+ tokens/)
    await noOverflow(page)

    await pager(page).getByRole('button', { name: 'Next page' }).click()
    await expect(page).toHaveURL(/[?&]page=2/)
    await expect(pager(page)).toContainText(/26–\d+ of \d+ tokens/)
    await page.reload()
    await expect(pager(page)).toContainText(/26–\d+ of \d+ tokens/)

    // A new page size goes back to page 1 and is kept in the URL.
    await pager(page).getByRole('combobox', { name: 'Rows per page' }).click()
    await page.getByRole('option', { name: '100' }).click()
    await expect(page).toHaveURL(/pageSize=100/)
    await expect(page).not.toHaveURL(/[?&]page=2/)
    await expect(pager(page)).toContainText(/1–\d+ of \d+ tokens/)
    // The rows of the bigger page arrive after the URL changes: poll instead of counting once.
    await expect.poll(() => table.getByTestId('token-row').count()).toBeGreaterThanOrEqual(30)

    // Sorting by the name column (ascending first) puts our tokens in order.
    if (!mobile) {
      await table.getByRole('button', { name: 'Token', exact: true }).click()
      await expect(page).toHaveURL(/sort=label&order=asc/)
      await expect(table.getByRole('columnheader', { name: 'Token' })).toHaveAttribute('aria-sort', 'ascending')
      const labels = (await table.getByTestId('token-row').allInnerTexts()).map((t) => t.split('\n')[0]).filter((t) => t.startsWith(prefix))
      expect(labels).toEqual([...labels].sort())
    }
    await noOverflow(page)
  } finally {
    for (const id of ids) await api.delete(`/v1/projects/${PID}/tokens/${id}`)
  }
})

test('Server admin › Users: server search and paging, a user opens from page 2 and goes back to it', async ({ page, api }, info) => {
  test.skip(info.project.name === 'mobile', 'one run is enough; the 375 px layout is covered by the tokens list')
  const tag = uid('pg')
  for (let i = 0; i < 27; i++) {
    const r = await api.post('/v1/instance/users', { data: { email: `${tag}-${String(i).padStart(2, '0')}@paging.test`, name: `${tag} ${i}`, password: 'paging-password-1' } })
    expect(r.ok(), await r.text()).toBeTruthy()
  }
  await page.goto(`/admin/instance/users?pageSize=25`)
  await page.getByRole('textbox', { name: 'Search users' }).fill(tag)
  const table = page.getByRole('table', { name: 'Users' })
  await expect(pager(page)).toContainText('1–25 of 27 users')
  await expect(table.getByTestId('user-row')).toHaveCount(25)
  await pager(page).getByRole('button', { name: 'Page 2' }).click()
  await expect(table.getByTestId('user-row')).toHaveCount(2)
  await expect(page).toHaveURL(/page=2/)
  await table.getByTestId('user-row').first().click()
  await expect(page.getByTestId('user-page')).toHaveAttribute('data-state', 'ready')
  await page.getByTestId('user-back').click()
  await expect(page).toHaveURL(/page=2/)
  await expect(page.getByRole('textbox', { name: 'Search users' })).toHaveValue(tag)
  await expect(table.getByTestId('user-row')).toHaveCount(2)
})

// 0.34 (TES-365): the activity log replaced Settings › Members › Audit log; its table view pages the same way.
test('Activity grid: pages with a total, newest first (TES-371: no other sort)', async ({ page }) => {
  await page.goto(studio('/activity?range=30d'))
  const table = page.getByRole('table', { name: 'Activity' })
  await expect(table.locator('tbody tr').first()).toBeVisible()
  await expect(pager(page)).toContainText(/of [\d,]+ rows/) // 0.121: one row per request (group=request), so the pager counts rows; a full run has more than 999 by now
  await expect(table.locator('thead button')).toHaveCount(0)
  await noOverflow(page)
})

// 0.32: Members and Roles share the ['roles', pid] cache entry; Members used to store only the array there and crashed
// (`custom.map is not a function`) after a visit to the Roles tab.
test('Members still render after the Roles tab (shared roles cache)', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(studio('/settings/members/roles'))
  await expect(page.getByRole('tab', { name: 'Roles', selected: true })).toBeVisible()
  // The section's tabs: the Members page has an inner tab of the same name.
  const sectionTabs = page.getByRole('tablist', { name: 'Members pages' })
  await sectionTabs.getByRole('tab', { name: 'Members' }).click()
  await expect(sectionTabs.getByRole('tab', { name: 'Members', selected: true })).toBeVisible()
  await expect(page.getByRole('table')).toBeVisible()
  expect(errors).toEqual([])
})
