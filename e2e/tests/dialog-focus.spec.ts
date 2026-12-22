// TES-939: closing a dialog with the keyboard gives the focus back to what opened it, whether the dialog has a trigger
// of its own, opens by state (most of them), opens from a menu item, or asks a question (components/ui/escape-guard.tsx).
import { test, expect, studio } from '../support/fixtures.ts'

test('Esc in a dialog returns the focus to the button that opened it', async ({ page }) => {
  await page.goto('/admin/instance/tokens')
  const add = page.getByTestId('instance-token-new')
  await add.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(add).toBeFocused()

  // Again, closed with its Close button this time.
  await page.keyboard.press('Enter')
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(add).toBeFocused()
})

test('a dialog opened from a menu returns the focus to the menu\'s button', async ({ page, api }) => {
  const users = (await (await api.get('/v1/instance/users')).json()).users as { id: string; isInstanceAdmin: boolean }[]
  await page.goto(`/admin/instance/users/${users.find((u) => !u.isInstanceAdmin)!.id}`)
  const menu = page.getByTestId('user-actions-menu')
  await menu.focus()
  await page.keyboard.press('Enter')
  const item = page.getByRole('menuitem', { name: 'Set password…' })
  await item.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: /Set a password for/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(menu).toBeFocused()
})

test('a question returns the focus to its button', async ({ page }) => {
  await page.goto(studio('/settings/members/approvals'))
  const remove = page.getByTestId('approval-rule-remove').first()
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(remove).toBeFocused()
})
