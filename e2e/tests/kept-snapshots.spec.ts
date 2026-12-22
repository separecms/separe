// TES-925: the snapshots of projects that were deleted for good, in Organization settings › Backups and in Server admin
// › Backups: what they take and when they go, a target that does not answer, deleting them by typing the name, and
// taking what cannot be deleted off the list. An organization's developer does not see them.
import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, seeded, uid } from '../support/fixtures.ts'

test('the snapshots of deleted projects: listed with their dates, a target that is away, deleted by a person', async ({ page, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'the Studio is desktop first')
  test.setTimeout(120_000)
  const vault = mkdtempSync(join(tmpdir(), 'separe-e2e-kept-')), away = `${vault}-away`
  try {
    const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: uid('Kept Org '), slug: uid('kept-') } })
    expect(org.status(), await org.text()).toBe(201)
    const oid = (await org.json()).organization.id as string, O = `/v1/organizations/${oid}`
    const target = (await (await api.post(`${O}/backups/targets`, { data: { name: 'Office NAS', kind: 'local', config: { path: vault } } })).json()).target.id as string
    expect((await api.patch(`${O}/backups`, { data: { enabled: true, cron: '0 3 * * *', targets: [target], retention: { keepLast: 5 } } })).ok()).toBe(true)
    const gone = async (name: string) => {
      const pid = (await (await api.post(`${O}/projects`, { data: { name } })).json()).project.id as string
      expect((await (await api.post(`${O}/backups/run`, { data: { projectId: pid } })).json()).ok).toBe(true)
      expect((await api.delete(`/v1/projects/${pid}?confirm=${pid}`)).ok()).toBe(true)
      expect((await api.delete(`${O}/deleted-projects/${pid}?confirm=${encodeURIComponent(name)}`)).ok()).toBe(true)
      return pid
    }
    const shop = await gone('Old shop'), blog = await gone('Old blog')

    await page.goto(`/admin/organizations/${oid}/settings/backups`)
    const card = page.getByTestId('kept-snapshots'), row = (pid: string) => page.getByTestId(`kept-${pid}`), dialog = page.getByTestId('kept-delete-dialog')
    await expect(card).toContainText('2 snapshots')
    await expect(row(shop)).toContainText('Office NAS')
    await expect(row(shop)).toContainText('1 snapshot')
    // The dialog wants the name; Enter confirms.
    await row(shop).getByTestId('kept-delete').click()
    await expect(dialog.getByTestId('kept-delete-dialog-submit')).toBeDisabled()
    await dialog.getByTestId('kept-delete-dialog-confirm').fill('Old shop')
    await page.keyboard.press('Enter')
    await expect(page.getByText('1 snapshot of “Old shop” deleted')).toBeVisible()
    await expect(row(shop)).toHaveCount(0)

    // The disk is away: nothing is lost, the reason shows, and the server goes on by itself.
    renameSync(vault, away)
    await row(blog).getByTestId('kept-delete').click()
    await dialog.getByTestId('kept-delete-dialog-confirm').fill('Old blog')
    await dialog.getByTestId('kept-delete-dialog-submit').click()
    await expect(page.getByText('The snapshots of “Old blog” are not deleted yet')).toBeVisible()
    await expect(row(blog)).toContainText('Is the disk mounted?')
    await expect(row(blog)).toContainText('The delete is tried again every hour')
    // The server's hub shows it with its organization.
    await page.goto('/admin/instance/backups/projects')
    await expect(row(blog)).toContainText('Kept Org')
    await expect(row(blog)).toContainText('Is the disk mounted?')
    // It never comes back: off the list, the files are not touched.
    await row(blog).getByTestId('kept-delete').click()
    await dialog.getByTestId('kept-forget').click()
    await dialog.getByTestId('kept-delete-dialog-confirm').fill('Old blog')
    await dialog.getByRole('button', { name: 'Take off the list' }).click()
    await expect(row(blog)).toHaveCount(0)
  } finally { for (const d of [vault, away]) rmSync(d, { recursive: true, force: true }) }
})
