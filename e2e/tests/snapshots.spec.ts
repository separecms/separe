// Backups: create a snapshot, then preview a restore (dry run) without changing anything. TES-736: the list and a
// snapshot's page.
import type { Page } from '@playwright/test'
import { test, expect, uid, groq, createDoc, studio, PID, isPhoneWidth } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('snapshot: create one, then dry-run a restore', async ({ page, api }) => {
  const label = uid('E2E snapshot ')
  await page.goto(studio('/settings/data/backups'))
  await page.getByRole('button', { name: 'Create snapshot', exact: true }).click()
  const create = page.getByRole('dialog', { name: 'Create snapshot' })
  await create.getByLabel('Label').fill(label)
  await create.getByRole('button', { name: /^Create/ }).click()
  await expect(create).toBeHidden({ timeout: 20_000 })
  const snapshots = page.getByRole('region', { name: 'Snapshots' })
  const row = snapshots.locator('li, tr').filter({ hasText: label }).first()
  await expect(row).toBeVisible({ timeout: 20_000 })

  // A document created after the snapshot shows up in the restore preview; the dry run leaves it alone.
  const name = uid('After snapshot ')
  const id = await createDoc(api, 'author', { name }, { publish: true })
  // TES-750: so does a redirect added after it: a restore puts the snapshot's redirects back and removes newer ones.
  const from = `/${uid('after-snapshot-')}`
  const added = await api.post(`/v1/projects/${PID}/redirects/production`, { data: { from, to: '/blog', status: 301 } })
  expect(added.status()).toBe(201)

  await row.getByRole('button', { name: /^Actions for snapshot/ }).click()
  await page.getByRole('menuitem', { name: /^Restore/ }).click()
  const restore = page.getByRole('dialog', { name: 'Restore snapshot' })
  await restore.getByRole('button', { name: 'Preview changes' }).click()
  await expect(restore).toContainText('Schema:', { timeout: 20_000 })
  await expect(restore).toContainText(id)
  await expect(restore.getByTestId('restore-redirects')).toContainText(/Redirects: \d+ restored, [1-9]\d* newer removed/)
  await expect(restore.getByRole('button', { name: 'Restore now' })).toBeVisible()
  await restore.getByRole('button', { name: 'Cancel' }).click()
  await expect(restore).toBeHidden()
  expect(await groq(api, `*[_id == $id][0].name`, 'published', { id })).toBe(name)
  const list = await (await api.get(`/v1/projects/${PID}/redirects/production`)).json() as { redirects: { id: string; from: string }[] }
  const kept = list.redirects.find((x) => x.from === from)
  expect(kept, 'the dry run keeps the newer redirect').toBeTruthy()
  await api.delete(`/v1/projects/${PID}/redirects/production/${kept!.id}`)
})

// TES-750: the promote preview says what happens to the redirects; switching them off says they stay. Only dry runs: nothing is promoted.
test('promote: the preview names what happens to the redirects; they can stay behind', async ({ page, api }) => {
  const from = `/${uid('promote-')}`
  const added = await api.post(`/v1/projects/${PID}/redirects/staging`, { data: { from, to: '/blog', status: 301 } })
  expect(added.status()).toBe(201)
  try {
    await page.goto(studio('/settings/data/promote?from=staging&to=production'))
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const notes = page.getByTestId('promote-notes')
    await expect(notes).toBeVisible({ timeout: 20_000 })
    await expect(notes.getByTestId('promote-redirects')).toContainText(/Redirects: [1-9]\d* added, \d+ changed, \d+ unchanged; \d+ of production kept\./)
    await expect(page.getByRole('button', { name: /Promote$/ })).toBeEnabled()

    await page.getByText('Promote redirects', { exact: true }).click()
    await expect(notes).toBeHidden()
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(notes.getByTestId('promote-redirects')).toContainText(/Redirects: not promoted; [1-9]\d* stay in staging\./, { timeout: 20_000 })
    await noHorizontalScroll(page)
  } finally {
    const list = await (await api.get(`/v1/projects/${PID}/redirects/staging`)).json() as { redirects: { id: string; from: string }[] }
    const r = list.redirects.find((x) => x.from === from)
    if (r) await api.delete(`/v1/projects/${PID}/redirects/staging/${r.id}`)
  }
})

// TES-736: the list says what a snapshot holds, who made it and its sizes; a row opens the snapshot's page (by click and
// by Enter), whose address survives a reload, with its activity; neither scrolls sideways at 375 px.
test('snapshot list and page: what it holds, opened by click and keyboard, reload, activity', async ({ page, api }) => {
  const label = uid('E2E page ')
  const res = await api.post(`/v1/projects/${PID}/snapshots`, { data: { label } })
  expect(res.status()).toBe(201)
  const { snapshot } = await res.json() as { snapshot: { id: string; targetId: string } }

  await page.goto(studio('/settings/data/backups?kind=manual'))
  const row = page.getByTestId('snapshot-table').locator(`[data-snapshot="${snapshot.id}"]`)
  await expect(row).toBeVisible({ timeout: 20_000 })
  await expect(row.getByTestId('snapshot-title')).toHaveText(label)
  await expect(row.getByTestId('snapshot-kind')).toHaveText('Manual')
  await expect(row.getByTestId('snapshot-by')).not.toBeEmpty()
  await expect(row).toContainText(/production\s*\d+ documents?/)
  if (isPhoneWidth(page)) await expect(row.getByTestId('snapshot-compact')).toBeVisible()
  else await expect(row.getByTestId('snapshot-size')).toContainText('added')
  await noHorizontalScroll(page)

  // Click: the row's link opens the page; the back link returns to the filtered list.
  await row.getByRole('link', { name: new RegExp(`^${label}`) }).click()
  await expect(page).toHaveURL(new RegExp(`/settings/data/backups/${snapshot.id}\\?.*target=${snapshot.targetId}`))
  const detail = page.getByTestId('snapshot-page')
  await expect(detail).toHaveAttribute('data-state', 'ready', { timeout: 20_000 })
  await expect(page.getByTestId('snapshot-page-title')).toHaveText(label)
  await page.getByTestId('detail-back').click()
  await expect(page).toHaveURL(/\/settings\/data\/backups\?kind=manual$/)

  // Keyboard: focus the row's link and press Enter.
  await row.getByRole('link', { name: new RegExp(`^${label}`) }).focus()
  await page.keyboard.press('Enter')
  await expect(detail).toHaveAttribute('data-state', 'ready', { timeout: 20_000 })

  // The address survives a reload; the page shows its facts, its id and its creation in the activity.
  await page.reload()
  await expect(detail).toHaveAttribute('data-state', 'ready', { timeout: 20_000 })
  await expect(page.getByTestId('snapshot-page-title')).toHaveText(label)
  await expect(page.getByTestId('snapshot-datasets')).toContainText('production')
  await expect(page.getByTestId('snapshot-stat-total')).toContainText(/\d/)
  await expect(page.getByTestId('snapshot-id')).toContainText(snapshot.id)
  await expect(page.getByTestId('snapshot-activity').locator('[data-action="snapshot.create"]')).toHaveCount(1)
  await noHorizontalScroll(page)
})
