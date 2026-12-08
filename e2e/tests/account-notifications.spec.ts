// TES-530: Account › Notifications, one switch per kind of email about your work. Save stays off until something
// changed; the choice is kept after a reload; the instance admin also sees the server alerts. Desktop and 375 px.
import { test, expect } from '../support/fixtures.ts'

const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test('Account › Notifications: switch a kind off, save, reload, switch it on again', async ({ page, api }) => {
  // Start from the defaults (another run of this test may have left a switch off).
  await api.patch('/v1/auth/notifications', { data: { email: { 'tasks.approval': true } } })
  await page.goto('/admin/account/notifications')
  await expect(page.getByTestId('account-page')).toBeVisible()
  const list = page.getByTestId('account-notifications')
  await expect(list).toBeVisible()
  await expect(list).toContainText('Approvals')
  await expect(list).toContainText('Server alerts') // the seeded admin runs the server
  const save = page.getByTestId('account-notifications-save')
  await expect(save).toBeDisabled()
  expect(await noHorizontalScroll(page)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('account-notifications.png'), fullPage: true }) // for the visual pass

  const approvals = page.getByTestId('notify-tasks.approval')
  await expect(approvals).toBeChecked()
  await approvals.click()
  await expect(approvals).not.toBeChecked()
  await expect(save).toBeEnabled()
  await save.click()
  await expect(page.getByText('Notifications saved')).toBeVisible()
  await expect(save).toBeDisabled()

  await page.reload()
  await expect(page.getByTestId('notify-tasks.approval')).not.toBeChecked()
  const r = await api.get('/v1/auth/notifications')
  expect((await r.json()).email['tasks.approval']).toBe(false)

  // Keyboard: the switch is a focusable control with its label.
  await page.getByRole('switch', { name: 'Approvals' }).focus()
  await page.keyboard.press('Space')
  await expect(page.getByTestId('notify-tasks.approval')).toBeChecked()
  await page.getByTestId('account-notifications-save').click()
  await expect(page.getByTestId('account-notifications-save')).toBeDisabled()
  expect((await (await api.get('/v1/auth/notifications')).json()).email['tasks.approval']).toBe(true)
})

// TES-530 (0.77): the daily digest: per kind "Right away" or "In the daily digest", at an hour in a time zone.
test('Account › Notifications: the daily digest for mentions, at a chosen hour and time zone', async ({ page, api }) => {
  await api.patch('/v1/auth/notifications', { data: { digest: false, digestHour: null, timeZone: null } })
  await page.goto('/admin/account/notifications')
  const digest = page.getByTestId('account-digest')
  await expect(digest).toBeVisible()
  await expect(digest).toContainText('choose "In the daily digest"')
  // Kinds that never wait have no choice.
  await expect(page.getByTestId('notify-server.alerts-when')).toHaveCount(0)
  const when = page.getByTestId('notify-comments.mention-when')
  await expect(when).toContainText('Right away')
  await when.click()
  await page.getByRole('option', { name: 'In the daily digest' }).click()
  await page.getByTestId('digest-hour').click()
  await page.getByRole('option', { name: '07:00' }).click()
  await page.getByTestId('digest-zone').click()
  await page.getByRole('option', { name: 'Asia/Tokyo', exact: true }).click()
  await expect(digest).toContainText('one email a day at 07:00 (Asia/Tokyo)')
  expect(await noHorizontalScroll(page)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('account-digest.png'), fullPage: true })
  await page.getByTestId('account-notifications-save').click()
  await expect(page.getByText('Notifications saved')).toBeVisible()
  const saved = await (await api.get('/v1/auth/notifications')).json()
  expect(saved.digest['comments.mention']).toBe(true)
  expect(saved.digest['comments.reply']).toBe(false)
  expect(saved.digestHour).toBe(7)
  expect(saved.timeZone).toBe('Asia/Tokyo')
  await page.reload()
  await expect(page.getByTestId('notify-comments.mention-when')).toContainText('In the daily digest')
  await expect(page.getByTestId('account-notifications-save')).toBeDisabled()
  // Turning the kind off hides its choice; back to the defaults.
  await page.getByTestId('notify-comments.mention').click()
  await expect(page.getByTestId('notify-comments.mention-when')).toHaveCount(0)
  await api.patch('/v1/auth/notifications', { data: { digest: false, digestHour: null, timeZone: null } })
})
