// Members and profiles, at the desktop and phone widths:
//   Settings › Members: a row opens the member's page (a click anywhere on the row, Enter on the name); the role is a
//   label and changes in a dialog (the row's menu › Change role…); the Profile column and filter (public or private on
//   the website); Export downloads every member or the selected ones as CSV or JSON.
//   Names in parts (2026-12-04): a member's Basics, Server admin › Users, Account › Profile with a suggested split.
//   A member's page: header, Basics, Contact (email, phone), On the website, Team profile, Details; quick edits of
//   one's own profile (the phone too), the locked profile slug with Edit, the collision check and a free suggestion.
// Screenshots of both screens go to e2e/test-results/members-*.png.
import type { Page } from '@playwright/test'
import { test, expect, studio, withAdminProfile, PID, uid } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}
const MIRA = 'mira@example.com'
const RAHUL = 'rahul@example.com' // a viewer; his name is in parts, shown by his nickname (src/cli/seed/people.ts)
const INES = 'ines@example.com' // a viewer too
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/members-${name}-${(page.viewportSize()?.width ?? 0) < 1024 ? 'phone' : 'desktop'}.png`, fullPage: true })

test('Settings › Members: a row opens the member, the role is a label, Profile shows and filters, Export downloads the list', async ({ page, api }) => {
  await page.goto(studio('/settings/members'))
  const row = page.locator(`[data-testid="member-row"][data-email="${MIRA}"]`)
  await expect(row).toBeVisible()
  // The role is a label, not a select; the profile's public flag is a column from the xl table width (hidden on phones).
  await expect(row.getByTestId('member-role')).toContainText(/editor/i)
  await expect(row.getByRole('combobox')).toHaveCount(0)
  const phone = (page.viewportSize()?.width ?? 0) < 1024
  const members = (await (await api.get(`/v1/projects/${PID}/members`)).json()).members as { id: string; email: string; profilePublic?: boolean }[]
  const miraPublic = members.find((m) => m.email === MIRA)!.profilePublic
  expect(typeof miraPublic).toBe('boolean')
  if (!phone) {
    await expect(page.getByRole('columnheader', { name: 'Profile' })).toBeVisible()
    await expect(row.getByTestId('member-profile')).toHaveText(miraPublic ? 'Public' : 'Team only')
  }
  await noHorizontalScroll(page)
  // TES-885: the people come first; the two-factor policy and who sees the emails are one line above them, with their state.
  await expect(page.getByTestId('members-two-factor')).toHaveText(/^(required for |not required)/)
  await expect(page.getByTestId('members-emails')).toHaveText(/^shown to /)
  await expect(page.getByTestId('two-factor-required-switch')).toHaveCount(0)
  expect((await row.boundingBox())!.y).toBeLessThan((await page.getByTestId('member-emails-switch').boundingBox())!.y)
  await page.getByTestId('members-two-factor').click()
  await expect(page).toHaveURL(/\/settings\/members\/two-factor$/)
  await expect(page.getByTestId('two-factor-required-switch')).toBeVisible()
  await page.goBack()
  await page.getByTestId('members-emails').click()
  await expect(page.locator('#member-emails')).toBeInViewport()
  await page.goto(studio('/settings/members'))
  // The names are not cut while the row has room (on a phone too): the Member column takes what Role and the menu leave
  // (it was 80 px wide at 375 px). Your own row also says "(you)", which may cut a long name on a phone.
  // TES-724: in a full run other specs add members and a role with a long name. The role is capped (80 px on a phone),
  // so it never takes the name's room; a name longer than the seed's longest (16 characters) may still be cut there.
  const longRole = (await (await api.post(`/v1/projects/${PID}/roles`, { data: { name: uid('Regional content reviewer and approver '), permissions: ['content:read'] } })).json()).role as { id: string }
  const extra = `${uid('long-role-')}@example.com`
  expect((await api.post('/v1/instance/users', { data: { email: extra, name: 'Lena Roth', password: uid('Pw-1-') + 'x9!Kq' } })).status()).toBe(201)
  const added = (await (await api.post(`/v1/projects/${PID}/members`, { data: { email: extra, roleId: longRole.id } })).json()).member as { id: string }
  await page.reload()
  await expect(page.locator(`[data-testid="member-row"][data-email="${extra}"]`).getByTestId('member-role')).toContainText('Regional')
  await expect(page.getByTestId('member-name').filter({ hasText: '(you)' })).toBeVisible()
  const cut = await page.getByTestId('member-name').evaluateAll((els) => els.filter((el) => !el.textContent?.includes('(you)')).map((el) => el.firstElementChild as HTMLElement)
    .filter((n) => (n.textContent ?? '').length <= 16 && n.scrollWidth > n.clientWidth).map((n) => n.textContent))
  expect(cut).toEqual([])
  await noHorizontalScroll(page)
  expect((await api.delete(`/v1/projects/${PID}/members/${added.id}`)).ok()).toBe(true)
  expect((await api.delete(`/v1/projects/${PID}/roles/${longRole.id}`)).ok()).toBe(true)
  await page.reload()
  await expect(row).toBeVisible()
  await shot(page, 'table')

  // The Profile filter: only the public profiles, from the server.
  await page.getByTestId('member-profile-filter').click()
  await page.getByRole('option', { name: 'Public profiles' }).click()
  await expect.poll(async () => (await page.locator('[data-testid="member-row"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-email')))).sort())
    .toEqual(members.filter((m) => m.profilePublic).map((m) => m.email).sort())
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect(page.locator(`[data-testid="member-row"][data-email="${MIRA}"]`)).toBeVisible()

  // A click on the row (not on a control) opens the member's page; Back returns to the table.
  await row.locator('td').last().click({ position: { x: 2, y: 2 } }) // the cell's padding, beside the menu button
  await expect(page).toHaveURL(/\/settings\/members\/members\/[^/]+$/)
  await expect(page.getByTestId('member-page')).toBeVisible()
  await expect(page.getByTestId('member-email')).toContainText(MIRA)
  await page.getByTestId('detail-back').click()
  await expect(page).toHaveURL(/\/settings\/members$/)

  // The keyboard: the name is the row's link, Enter opens it.
  const link = page.locator(`[data-testid="member-row"][data-email="${MIRA}"]`).getByRole('link', { name: /^Open / })
  await link.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('member-page')).toBeVisible()
  await page.goBack()

  // Export: every member as CSV (formula-safe text, one header row), then two selected ones as JSON.
  await page.getByTestId('members-export').click()
  const csvDownload = page.waitForEvent('download')
  await page.getByTestId('members-export-csv').click()
  const csv = await csvDownload
  expect(csv.suggestedFilename()).toMatch(new RegExp(`^members-${PID}-\\d{4}-\\d{2}-\\d{2}\\.csv$`))
  const text = (await (await csv.createReadStream()).toArray()).join('')
  expect(text.split('\r\n')[0].replace(/^﻿/, '')).toMatch(/^id,name,firstName,middleName,lastName,nickname,nameDisplay,email,role,status,joined,lastSignIn,twoFactor,profileName,.*,profile,slug/)
  expect(text).toMatch(/,Raj,Rahul,,Mehta,Raj,nickname,rahul@example\.com,/)
  expect(text).toContain(MIRA)

  const boxes = page.getByTestId('select-row')
  await boxes.nth(0).click()
  await boxes.nth(1).click()
  await expect(page.getByTestId('member-selection')).toBeVisible()
  await page.getByTestId('members-export-selected').click()
  const jsonDownload = page.waitForEvent('download')
  await page.getByTestId('members-export-selected-json').click()
  const json = JSON.parse((await (await (await jsonDownload).createReadStream()).toArray()).join(''))
  expect(json.count).toBe(2)
  expect(json.members[0]).toHaveProperty('email')
})

test('a member page: sections, quick edits of your own profile, the phone, and the locked profile slug', ({ page, api }) => withAdminProfile(async () => {
  const before = (await (await api.get('/v1/profiles/me')).json()).edit.basic
  const me = (await (await api.get('/v1/auth/me')).json()).user as { id: string }
  try {
    // Mira's page as an admin: her email, her phone (only for her and admins), the private custom field, the details.
    const mira = ((await (await api.get(`/v1/projects/${PID}/members`)).json()).members as { id: string; email: string }[]).find((m) => m.email === MIRA)!
    await page.goto(studio(`/settings/members/members/${mira.id}`))
    const pageEl = page.getByTestId('member-page')
    await expect(pageEl.getByRole('heading', { level: 1 })).toHaveText('Mira Novak')
    for (const section of ['Basics', 'Contact', 'On the website', 'Team profile']) await expect(pageEl.getByRole('heading', { name: section, exact: true })).toBeVisible()
    await expect(page.getByTestId('member-email')).toContainText(MIRA)
    await expect(page.getByTestId('member-phone')).toContainText('+421 2 5550 0101')
    await expect(page.getByTestId('member-meta')).toContainText('Member since')
    await expect(page.getByTestId('member-meta')).toContainText('Two-factor')
    await expect(page.getByTestId('profile-slug')).toHaveAttribute('data-state', 'locked')
    await expect(page.getByTestId('profile-slug-value')).toHaveValue('mira-novak')
    await noHorizontalScroll(page)
    await shot(page, 'profile')

    // Your own page: Quick edit changes the title and adds a phone number; the slug checks for collisions.
    await page.goto(studio(`/settings/members/members/${me.id}`))
    await page.getByTestId('member-quick-edit').click()
    await page.getByLabel('Job title').fill('Demo administrator')
    await page.getByTestId('member-phone-input').fill('=1+2')
    await page.getByTestId('member-save').click()
    await expect(page.getByRole('alert').filter({ hasText: /phone/i })).toBeVisible()
    await page.getByTestId('member-phone-input').fill('+421 2 5550 0100')
    await page.getByTestId('member-save').click()
    await expect(page.getByText('Profile saved')).toBeVisible()
    await expect(page.getByTestId('member-phone')).toContainText('+421 2 5550 0100')
    const saved = (await (await api.get('/v1/profiles/me')).json())
    expect([saved.profile.title, saved.edit.basic.phone, saved.edit.visibility.phone]).toEqual(['Demo administrator', '+421 2 5550 0100', 'private'])

    // A slug another profile uses: the field says so and offers a free one; nothing is saved.
    const slug = page.getByTestId('profile-slug')
    if ((await slug.getAttribute('data-state')) !== 'editing') {
      await page.getByTestId('profile-slug-edit').click()
      const ask = page.getByRole('alertdialog')
      if (await ask.isVisible().catch(() => false)) await ask.getByRole('button', { name: 'Edit slug' }).click()
    }
    await page.getByTestId('profile-slug-input').fill('mira-novak')
    await expect(page.getByTestId('profile-slug-taken')).toContainText('mira-novak')
    await page.getByTestId('profile-slug-suggestion').click()
    await expect(page.getByTestId('profile-slug-input')).toHaveValue(/^mira-novak-\d+$/)
    await page.getByRole('button', { name: 'Discard' }).click()
    await noHorizontalScroll(page)
  } finally {
    await api.patch('/v1/profiles/me', { data: { title: before.title ?? null, phone: before.phone ?? null } })
  }
}))

test('a member page for someone who is not a member shows the not-found state', async ({ page }) => {
  await page.goto(studio('/settings/members/members/no-such-user'))
  await expect(page.getByTestId('member-missing')).toHaveAttribute('data-state', 'not-found')
  await expect(page.getByRole('link', { name: 'All members' })).toBeVisible()
  await noHorizontalScroll(page)
})

test('Change role…: a dialog from the row\'s menu and from the member\'s page; Save changes it, Cancel does not', async ({ page, api }, info) => {
  // A viewer of its own per project: desktop and mobile run at the same time against one demo.
  const VIEWER = info.project.name === 'mobile' ? INES : RAHUL
  const list = async () => (await (await api.get(`/v1/projects/${PID}/members`)).json()).members as { id: string; email: string; role: string }[]
  const viewer = (await list()).find((m) => m.email === VIEWER)!
  expect(viewer.role).toBe('viewer')
  try {
    await page.goto(studio('/settings/members'))
    await page.getByRole('button', { name: `Actions for ${VIEWER}` }).click()
    await page.getByTestId('member-change-role').click()
    const dialog = page.getByTestId('change-role-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('change-role-current')).toContainText(/viewer/i)
    await expect(dialog.getByTestId('change-role-save')).toBeDisabled()
    await dialog.getByRole('combobox', { name: 'New role' }).click()
    await page.getByRole('option', { name: /^contributor/ }).click()
    await expect(dialog.getByTestId('change-role-description')).toContainText(/draft/i)
    await noHorizontalScroll(page)
    // Save is enabled and in the full primary colour. The tap on the option leaves the test's pointer over Save, so it
    // showed its hover shade in the screenshot (a phone has no hover); the pointer moves away first.
    const save = dialog.getByTestId('change-role-save')
    await expect(save).toBeEnabled()
    await page.mouse.move(0, 0)
    const [bg, primary] = await save.evaluate((el) => {
      const probe = document.createElement('div')
      probe.style.background = 'var(--primary)'
      document.body.append(probe)
      const out = [getComputedStyle(el).backgroundColor, getComputedStyle(probe).backgroundColor]
      probe.remove()
      return out
    })
    expect(bg).toBe(primary)
    await shot(page, 'change-role')
    // Cancel: nothing changes.
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    expect((await list()).find((m) => m.id === viewer.id)!.role).toBe('viewer')

    // The member's page: the same dialog from the Role fact.
    await page.goto(studio(`/settings/members/members/${viewer.id}`))
    await page.getByTestId('member-change-role').click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('combobox', { name: 'New role' }).click()
    await page.getByRole('option', { name: /^contributor/ }).click()
    await dialog.getByTestId('change-role-save').click()
    await expect(dialog).toBeHidden()
    await expect.poll(async () => (await list()).find((m) => m.id === viewer.id)!.role).toBe('contributor')
    await expect(page.getByTestId('member-role-fact')).toContainText(/contributor/i)
  } finally {
    await api.patch(`/v1/projects/${PID}/members/${viewer.id}`, { data: { role: 'viewer' } })
  }
})

test('names in parts: a member\'s Basics, the Server admin user page, Account › Profile with a suggested split', async ({ page, api }) => {
  // Rahul (demo): first and last name and a nickname, shown by the nickname.
  const rahul = ((await (await api.get(`/v1/projects/${PID}/members`)).json()).members as { id: string; email: string }[]).find((m) => m.email === RAHUL)!
  await page.goto(studio(`/settings/members/members/${rahul.id}`))
  const pageEl = page.getByTestId('member-page')
  await expect(pageEl.getByRole('heading', { level: 1 })).toHaveText('Raj')
  const basics = page.locator('#member-basics')
  for (const text of ['First name', 'Rahul', 'Last name', 'Mehta', 'Nickname', 'Raj']) await expect(basics).toContainText(text)
  await noHorizontalScroll(page)

  // Server admin › Users: a new account with a single name; the form suggests the split, Save stores the parts.
  const tag = Date.now().toString(36)
  const email = `names-${tag}@users.test`
  const created = await (await api.post('/v1/instance/users', { data: { email, name: 'Grace Brewster Hopper', password: 'e2e-user-password-1' } })).json()
  const id = created.user.id as string
  try {
    await page.goto(`/admin/instance/users/${id}`)
    const profile = page.getByTestId('user-profile')
    await expect(profile.getByTestId('name-suggested')).toBeVisible()
    await expect(profile.getByLabel('First name')).toHaveValue('Grace')
    await expect(profile.getByLabel('Last name')).toHaveValue('Brewster Hopper')
    await profile.getByLabel('Last name').fill('Hopper')
    await profile.getByLabel('Middle name (optional)').fill('Brewster')
    await profile.getByLabel('Nickname').fill('Amazing Grace')
    await noHorizontalScroll(page)
    await shot(page, 'name-fields') // before the list opens: a full-page screenshot closes it
    await profile.getByTestId('name-display').click()
    for (const name of ['Grace Hopper', 'Hopper Grace', 'Grace Brewster Hopper', 'Hopper Grace Brewster', 'Grace', 'Hopper', 'Amazing Grace']) await expect(page.getByRole('option', { name, exact: true })).toBeVisible()
    await page.screenshot({ path: `test-results/members-name-display-${(page.viewportSize()?.width ?? 0) < 1024 ? 'phone' : 'desktop'}.png` })
    await page.getByRole('option', { name: 'Hopper Grace', exact: true }).click()
    await profile.getByRole('button', { name: 'Save' }).click()
    await expect.poll(async () => (await (await api.get(`/v1/instance/users/${id}`)).json()).user.name).toBe('Hopper Grace')
    const user = (await (await api.get(`/v1/instance/users/${id}`)).json()).user
    expect(user.names).toEqual({ firstName: 'Grace', middleName: 'Brewster', lastName: 'Hopper', nickname: 'Amazing Grace', display: 'lastFirst' })
    await expect(profile.getByTestId('name-suggested')).toHaveCount(0)
  } finally {
    await api.delete(`/v1/instance/users/${id}`)
  }

  // Account › Profile: the same fields for yourself (the demo admin has a single name: a suggestion, nothing saved).
  await page.goto('/admin/account/profile')
  await expect(page.getByTestId('name-fields')).toBeVisible()
  await expect(page.getByLabel('First name')).not.toHaveValue('')
  await noHorizontalScroll(page)
  await shot(page, 'account-names')
})
