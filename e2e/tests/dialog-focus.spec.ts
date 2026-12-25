// TES-939: closing a dialog with the keyboard gives the focus back to what opened it, whether the dialog has a trigger
// of its own, opens by state (most of them), opens from a menu item, or asks a question (components/ui/escape-guard.tsx).
import { test, expect, studio, uid } from '../support/fixtures.ts'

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

// TES-989: the menu that opened the dialog and the picker inside it finish closing in the same frame (a busy machine). The
// focus belongs to the picker's button in the dialog, never to the menu's button below it. The styles hold both exit
// animations, and one script ends them together, so the order does not depend on the machine.
test('a picker in a dialog gives the focus back to its button, not to the menu below the dialog', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Focus ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  try {
    const schema = await api.put(`/v1/projects/${pid}/schema`, { data: { types: [{ name: 'wiki', type: 'document', title: 'Wiki page', visibility: 'private', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }] } })
    expect(schema.ok(), await schema.text()).toBe(true)
    const note = await api.post(`/p/${pid}/v1/notes/production`, { data: { title: 'Naming rules', body: 'Keep names short.' } })
    expect(note.status(), await note.text()).toBe(201)
    await page.goto(`/admin/p/${pid}/production/notes`)
    await page.addStyleTag({ content: '[data-slot="dropdown-menu-content"][data-state="closed"], [data-slot="dialog-content"][data-state="closed"], [data-slot="dialog-overlay"][data-state="closed"] { animation-duration: 60s !important }' })
    await page.getByTestId('note-card-menu').click()
    await page.getByTestId('note-copy').click()
    const parent = page.getByTestId('note-copy-parent')
    await expect(parent).toBeEnabled() // off while the pages load, and press() does not wait for that
    await parent.press('Enter')
    const find = page.getByRole('combobox', { name: 'Find a page' })
    await expect(find).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-slot="dialog-content"][data-state="closed"]')).toHaveCount(1)
    await expect(page.locator('[data-slot="dropdown-menu-content"][data-state="closed"]')).toHaveCount(1)
    await page.evaluate(() => { for (const a of document.getAnimations()) a.finish() })
    await expect(find).toHaveCount(0)
    await expect(parent).toBeFocused()
  } finally { await api.delete(`/v1/projects/${pid}?confirm=${pid}`) }
})
