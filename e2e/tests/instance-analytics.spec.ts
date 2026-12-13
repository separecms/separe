// WS-A (TES-251, TES-252, TES-253): instance analytics for instance admins (account menu, per-project breakdown, project
// filter, the shared tabs), and on a project's analytics settings page (TES-517, 0.70): alert rules in its Alerts
// section and erasing the data with a typed confirmation in its Recording section.
import { test, expect, uid, adminNav } from '../support/fixtures.ts'

const noOverflow = async (page: import('@playwright/test').Page) => {
  const overflow = await page.evaluate(() => {
    // 0.17: the page sits inside Settings or Admin, whose padding its edge-to-edge tab strip bleeds into: measure the
    // element that scrolls (the nearest ancestor that clips or scrolls), not the page's own box.
    let box = (document.querySelector('[data-testid="analytics-page"]') as HTMLElement).parentElement
    while (box && getComputedStyle(box).overflowX === 'visible') box = box.parentElement
    const scroller = box ?? document.documentElement
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, scroller.scrollWidth - scroller.clientWidth)
  })
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('instance analytics: overview by project, project filter and tabs', async ({ page }) => {
  // 0.17: Server admin › Analytics (account menu → Server admin).
  await page.goto('/admin/projects')
  // TES-474: the top bar renders again once the session and the organization arrive; open the menu after that.
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible()
  await page.getByRole('button', { name: /^Account menu for / }).click()
  await page.getByRole('menuitem', { name: 'Server admin' }).click()
  await (await adminNav(page)).getByTestId('admin-nav-analytics').click()
  await expect(page).toHaveURL(/\/admin\/instance\/analytics/)
  await page.goto('/admin/instance/analytics?range=7d')
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true, level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'By project' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Demo site/ }).first()).toBeVisible()
  await expect(page.getByRole('img', { name: 'Requests over time', exact: true })).toBeVisible()
  await expect(page.locator('[data-slot=skeleton]')).toHaveCount(0)
  await noOverflow(page)
  // Narrow to one project from the breakdown.
  await page.getByRole('button', { name: /Demo site/ }).first().click()
  await expect(page).toHaveURL(/project=/)
  // The project is a filter like the others: a chip, and the picker shows it.
  await expect(page.getByTestId('filter-chip-project')).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Project' })).toContainText('Demo site')
  await expect(page.getByRole('tablist', { name: 'Analytics views' }).getByRole('tab')).toHaveText(['Overview', 'Requests', 'Queries', 'Usage'])
  for (const tab of ['Queries', 'Requests', 'Usage']) {
    await page.getByRole('tab', { name: tab }).click()
    await expect(page).toHaveURL(new RegExp(`/analytics/${tab.toLowerCase()}`))
    await expect(page.locator('[data-slot=skeleton]')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByRole('alert')).toHaveCount(0)
    await noOverflow(page)
  }
  // Requests groups across projects: by project (instance only) and by endpoint.
  await page.goto('/admin/instance/analytics/requests?range=7d&groupBy=project')
  await expect(page.getByRole('table', { name: 'Requests by project' })).toContainText('Demo site')
  await noOverflow(page)
  await page.getByTestId('requests-group').click()
  await page.getByRole('option', { name: 'Endpoint', exact: true }).click()
  await expect(page).toHaveURL(/groupBy=route/)
  await expect(page.getByRole('table', { name: 'Requests by endpoint' }).locator('tbody tr').first()).toBeVisible()
  await noOverflow(page)
  // The instance page has no settings: alert rules are per project, and a removed tab opens the overview.
  await page.goto('/admin/instance/analytics/alerts')
  await expect(page).toHaveURL(/\/instance\/analytics\/overview$/)
  await page.goto('/admin/instance/analytics/settings')
  await expect(page).toHaveURL(/\/instance\/analytics\/overview$/)
  await expect(page.getByRole('button', { name: 'Add rule' })).toHaveCount(0)
})

test('project analytics settings: alert rules, test alert and erase with typed confirmation', async ({ page, api }) => {
  const created = await (await api.post('/v1/projects', { data: { name: uid('Alerts ') } })).json()
  const pid = created.project.id
  await page.goto(`/admin/p/${pid}/production/analytics/settings/alerts`)
  await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toHaveAttribute('aria-selected', 'true') // TES-824
  await expect(page.getByRole('heading', { name: 'Alerts', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Add rule' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Threshold (responses)').fill('3')
  await dialog.getByLabel('Name (optional)').fill('Too many 5xx')
  await dialog.getByRole('button', { name: 'Add rule' }).click()
  await expect(page.getByRole('list', { name: 'Alert rules' })).toContainText('Too many 5xx')
  await page.getByLabel('Add an alert email address').fill('ops@example.com')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Save alert rules' }).click()
  await expect(page.getByText('Alert rules saved')).toBeVisible()
  const saved = await (await api.get(`/v1/projects/${pid}/analytics/settings`)).json()
  expect(saved.settings.alerts.rules[0]).toMatchObject({ metric: 'server_errors', threshold: 3, label: 'Too many 5xx' })
  expect(saved.settings.alerts.email).toEqual(['ops@example.com'])
  await page.getByRole('button', { name: 'Send a test alert' }).click()
  await expect(page.getByText('Test alert sent')).toBeVisible()
  await noOverflow(page)

  // Erase (the Recording section of the same page): the button stays disabled until the project id is typed.
  await page.getByRole('tab', { name: 'Recording' }).click()
  await expect(page).toHaveURL(/\/analytics\/settings$/)
  await noOverflow(page)
  await page.getByRole('button', { name: 'Erase analytics data…' }).click()
  const erase = page.getByRole('dialog')
  await expect(erase.getByText(/logged requests/)).toBeVisible()
  const confirm = erase.getByRole('button', { name: 'Erase analytics data' })
  await expect(confirm).toBeDisabled()
  await erase.getByLabel(/to confirm/).fill('wrong')
  await expect(confirm).toBeDisabled()
  await erase.getByLabel(/to confirm/).fill(pid)
  await confirm.click()
  await expect(page.getByText('Analytics data erased')).toBeVisible()
  const audit = await (await api.get(`/v1/projects/${pid}/activity?action=analytics.erased`)).json()
  expect(audit.events.some((e: any) => e.action === 'analytics.erased')).toBe(true)
  await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
})
