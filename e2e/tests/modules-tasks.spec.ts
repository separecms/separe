// 0.17 (WS-C): Server admin → Modules (the seeded instance turns every module on) and the Tasks screen with its tabs, at the
// desktop and phone widths, without horizontal scroll. The modules are not toggled here: the instance setting is shared
// by every spec running at the same time.
import type { Page } from '@playwright/test'
import { test, expect, studio, PID } from '../support/fixtures.ts'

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
    const sw = list.locator(`[data-module="${m.name}"]`).getByRole('switch')
    await expect(sw).toBeVisible()
    await expect(sw).toHaveAttribute('aria-checked', String(m.enabled))
    await expect(sw).toBeEnabled() // TES-517: no variable locks the list
  }
  await noHorizontalScroll(page)
  // TES-517: the project has the same list, with the same layout, in Settings › Modules & plugins (the server's list
  // without the modules that exist for the whole server only).
  await page.goto(`/admin/p/${PID}/production/settings/plugins`)
  const mine = page.getByTestId('project-modules-list')
  await expect(mine.locator('[data-module]').first()).toBeVisible()
  const shown = await mine.locator('[data-module]').evaluateAll((els) => els.map((el) => el.getAttribute('data-module')))
  expect(shown.every((n) => (view.modules as { name: string }[]).some((m) => m.name === n))).toBe(true)
  // The modules that exist for the whole server only (magic_link, reach_probe) are not in the project's list.
  expect(shown.length).toBe((view.modules as { instanceOnly?: boolean }[]).filter((m) => !m.instanceOnly).length)
  for (const n of shown) await expect(mine.locator(`[data-module="${n}"]`).getByRole('switch')).toBeVisible()
  await noHorizontalScroll(page)
  // The project view lists the same modules for the project.
  const project = await (await api.get(`/v1/projects/${PID}`)).json()
  expect(project.modules.map((m: { name: string }) => m.name).sort()).toEqual(view.modules.map((m: { name: string }) => m.name).sort())
})

test('Tasks: agent drafts, requests and automations in one screen', async ({ page }) => {
  await page.goto(studio('/tasks'))
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible()
  for (const tab of [/Agent drafts|Drafts/, /Requests/, /Automations/]) await expect(page.getByRole('tab', { name: tab })).toBeVisible()
  // TES-779: All comes first: every open task with the list header; its search and filters use the route's names.
  await expect(page.getByTestId('tasks-tab-all')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('tasks-all-list')).toBeVisible()
  await page.getByRole('textbox', { name: 'Search tasks' }).fill('nothing-matches-this')
  await expect(page).toHaveURL(/q=nothing-matches-this/)
  await expect(page.getByText('No matching tasks')).toBeVisible()
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Waiting/ }).click()
  await page.getByRole('option', { name: 'A week or longer' }).click()
  await expect(page).toHaveURL(/olderThanDays=7/)
  await expect(page.getByTestId('list-count')).toHaveText('0 tasks')
  await page.getByRole('tab', { name: /Requests/ }).click()
  await expect(page).toHaveURL(/tab=requests/)
  await page.getByRole('tab', { name: /Automations/ }).click()
  await expect(page.getByTestId('automation-tasks')).toBeVisible()
  await page.getByRole('radio', { name: 'Closed' }).click()
  await expect(page).toHaveURL(/view=closed/)
  await noHorizontalScroll(page)
})
