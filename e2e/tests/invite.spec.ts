// Invite flow with the log email transport: invite in Settings → Members, copy the link, accept it as the new person.
import { readFileSync } from 'node:fs'
import { test, expect, uid, seeded, studio, PID } from '../support/fixtures.ts'

test('invite a member, accept the invitation, land in the project', async ({ page, browser }) => {
  const email = `${uid('invitee-')}@example.com`

  await page.goto(studio('/settings/members'))
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a member' })
  await dialog.getByLabel('Email').fill(email)
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: 'editor', exact: true }).click()
  await dialog.getByRole('button', { name: 'Invite', exact: true }).click()

  const shared = page.getByRole('dialog', { name: 'Share the invite link' })
  await expect(shared).toContainText('does not send email yet')
  const url = (await shared.locator('pre, code').first().innerText()).trim()
  expect(url).toMatch(/\/admin\/accept#ticket=/) // the ticket is in the fragment: never in a request line or a log
  // The log transport printed the same email (with the link) to the server log.
  await expect.poll(() => readFileSync(seeded.log, 'utf8').includes(email)).toBe(true)
  await page.keyboard.press('Escape')

  // The invitation is listed as pending.
  await page.getByRole('tab', { name: /Invitations/ }).click()
  await expect(page.getByRole('row', { name: new RegExp(email) })).toContainText(/pending/i)

  // Accept as the invitee in a fresh browser context.
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  const guest = await ctx.newPage()
  await guest.goto(url)
  await expect(guest.getByLabel('Email')).toHaveValue(email)
  // TES-804: the sign-in family's frame; the address is read-only, not disabled, so a password manager saves the new
  // password with it. The name field has the focus, and the way back sits under the card.
  await expect(guest.getByRole('heading', { name: 'Create your account', level: 1 })).toBeVisible()
  await expect(guest.getByLabel('Email')).toHaveAttribute('readonly', '')
  await expect(guest.getByLabel('Email')).toHaveAttribute('autocomplete', 'username')
  await expect(guest.getByLabel('Email')).toBeEnabled()
  await expect(guest.getByLabel('Your name')).toBeFocused()
  await expect(guest.getByLabel(/^Password/)).toHaveAttribute('autocomplete', 'new-password')
  await expect(guest.getByTestId('auth-below')).toContainText('Back to sign in')
  await guest.getByLabel('Your name').fill('Invited Editor')
  await guest.getByLabel(/^Password/).fill('invited-password-1')
  await guest.getByLabel('Repeat password').fill('invited-password-1')
  await guest.getByRole('button', { name: 'Create account and continue' }).click()
  // A project opens on its Dashboard (2026-11-18).
  await expect(guest).toHaveURL(new RegExp(`/admin/p/${PID}/production/dashboard`))
  await ctx.close()

  await page.reload()
  // 0.17: Settings › Members has a section tab "Members" too; pick the list's own tab beside "Invitations".
  await page.getByRole('tablist').filter({ has: page.getByRole('tab', { name: /Invitations/ }) }).getByRole('tab', { name: /Members/ }).click()
  await expect(page.getByRole('row', { name: new RegExp(email) })).toBeVisible()
})

// TES-472: at 375 px the role selects and the Remove buttons fit in the members table (no clipped select, no scrolling).
test('Settings › Members at 375 px: the rows and their buttons fit', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(studio('/settings/members'))
  const table = page.getByRole('table', { name: 'Members' })
  await expect(table.getByRole('button').first()).toBeVisible()
  const box = (await table.locator('xpath=..').boundingBox())!
  for (const el of [...await table.getByRole('button').all()]) {
    const b = (await el.boundingBox())!
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
  }
  expect(await table.locator('xpath=..').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
})
