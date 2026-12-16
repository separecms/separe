// TES-819: the digests module (on in the demo). Settings › Digests lists the two demo digests; the weekly one opens
// with its live preview (each section's outcome) and a history with its run. A new digest picks a section from the
// list, saves, and is deleted again through the API. Account › Notifications lists the digests with a switch each.
// Desktop width.
import { test, expect, uid, PID, studio } from '../support/fixtures.ts'

test('digests: the demo digests, the live preview, the history, and a new digest', async ({ page, api }) => {
  const base = `/v1/projects/${PID}`
  const name = uid('Digest ')
  let createdId: string | null = null
  try {
    await page.goto(studio('/settings/digests'))
    const settings = page.getByTestId('digests-settings')
    await expect(settings.getByRole('heading', { name: 'Digests' })).toBeVisible()
    const list = page.getByTestId('digests-list')
    await expect(list.getByText('Weekly editorial digest')).toBeVisible()
    await expect(list.getByText('Daily agent report')).toBeVisible()
    await expect(list.getByText('not on Saturday or Sunday', { exact: false })).toBeVisible()

    // The weekly digest: the live preview marks each section, and the history has the demo run.
    await list.getByText('Weekly editorial digest').click()
    const sheet = page.getByTestId('digest-sheet')
    await expect(sheet.getByTestId('digest-preview-subject')).toContainText('Weekly editorial digest')
    await expect(sheet.getByTestId('digest-preview')).toContainText('Shown')
    await expect(sheet.getByTestId('digest-next-runs')).toBeVisible()
    await sheet.getByRole('tab', { name: 'History' }).click()
    await expect(sheet.getByTestId('digest-history')).toContainText('sent')
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)

    // A new digest: a name, one section from the picker, saved.
    await page.getByTestId('digests-new').click()
    const draft = page.getByTestId('digest-sheet')
    await draft.getByTestId('digest-name').fill(name)
    await draft.getByTestId('digest-add-section').click()
    await page.getByRole('option', { name: /Recently edited/ }).click()
    await expect(draft.getByTestId('digest-sections').locator('[data-section="recently-edited"]')).toBeVisible()
    await draft.getByTestId('digest-save').click()
    await expect(list.getByText(name)).toBeVisible()
    const all = await (await api.get(`${base}/digests`)).json() as { digests: { id: string; name: string }[] }
    createdId = all.digests.find((d) => d.name === name)?.id ?? null
    expect(createdId).toBeTruthy()

    // Account › Notifications: the digests with a switch each.
    await page.goto('/admin/account/notifications')
    await expect(page.getByTestId('account-digests')).toContainText('Weekly editorial digest')
  } finally {
    if (createdId) await api.delete(`${base}/digests/${createdId}`)
  }
})
