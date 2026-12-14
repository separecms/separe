// WS-R (TES-014): the History view groups consecutive edits by one author and expands the group on demand.
// Token edits are agent-tagged, so the store never merges them: three quick edits are three revisions, one group.
// 2026-11-16: History is a full-width view of the editor in the URL (?history=revisions, ?history=<rev>,
// ?history=activity), not a sheet: a reload keeps the selected revision, the back link returns to the document.
import { request, type Page } from '@playwright/test'
import { test, expect, createDoc, openDoc, seeded, PID, editorControl } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('history: consecutive edits by one author are grouped and expand', async ({ page, api }) => {
  const id = await createDoc(api, 'author', { name: 'Grouped history' })
  const tok = await api.post(`/v1/projects/${PID}/tokens`, { data: { label: 'e2e history grouping', permissions: ['content:read', 'content:write'] } })
  expect(tok.status(), await tok.text()).toBe(201)
  const { token, secret } = await tok.json()
  const agent = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
  try {
    for (const name of ['Grouped history 1', 'Grouped history 2', 'Grouped history 3']) {
      const r = await agent.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { name } } }] } })
      expect(r.ok(), await r.text()).toBe(true)
    }
    const grouped = await (await api.get(`/p/${PID}/v1/data/history/production/documents/${id}?group=1`)).json()
    expect(grouped.groups[0].count).toBe(3)

    await openDoc(page, 'author', id)
    await editorControl(page, 'history') // TES-792: an item of the Document panels menu
    const view = page.getByTestId('history-view')
    await expect(page).toHaveURL(/[?&]history=revisions/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const group = view.getByTestId('history-group').first()
    await expect(group).toHaveAttribute('data-count', '3')
    await expect(group.getByTestId('history-group-summary')).toHaveText('3 edits')
    await expect(group.getByTestId('history-revision')).toHaveCount(1)
    const toggle = group.getByRole('button', { name: 'Show 2 earlier edits' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await expect(group.getByRole('button', { name: 'Hide 2 earlier edits' })).toHaveAttribute('aria-expanded', 'true')
    await expect(group.getByTestId('history-revision')).toHaveCount(3)
    // An expanded revision opens the comparison like any other, next to the timeline (alone on phones).
    const oldest = group.getByTestId('history-revision').nth(2)
    const rev = await oldest.getAttribute('data-rev')
    await oldest.click()
    await expect(page).toHaveURL(new RegExp(`[?&]history=${rev}`))
    const compare = view.getByTestId('history-compare')
    await expect(compare).toHaveAttribute('data-state', 'ready')
    await expect(compare.getByText(/field.* differs? from the current version/)).toBeVisible()
    await expect(compare.getByRole('button', { name: 'Restore this version' })).toBeVisible()
    await expect(compare.locator('[data-testid="history-field"][data-field="name"]')).toHaveAttribute('data-changed', 'true')
    await expect(compare.getByText('Grouped history 1', { exact: true })).toBeVisible()
    await noOverflow(page)
    // A reload keeps the view and the selected revision; its group stays open.
    await page.reload()
    await expect(page.getByTestId('history-compare')).toHaveAttribute('data-state', 'ready')
    if ((page.viewportSize()?.width ?? 1440) >= 1024) await expect(page.locator(`[data-testid="history-revision"][data-rev="${rev}"]`)).toHaveAttribute('aria-current', 'true')
    // Back to the document.
    await page.getByTestId('history-back').click()
    await expect(page.getByTestId('history-view')).toHaveCount(0)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    expect(new URL(page.url()).searchParams.has('history')).toBe(false)
  } finally {
    await agent.dispose()
    await api.delete(`/v1/projects/${PID}/tokens/${token.id}`)
    await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
  }
})
