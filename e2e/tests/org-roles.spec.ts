// feat/org-roles: organization roles and bulk members in the Studio. Organization settings › Roles creates a role (the
// permission checklist and a type scope by type name); the project's Roles tab lists it with its source and the
// member role selects offer it; Settings › Members changes the role of several members with a preview first, and
// invites a pasted list of addresses with a preview per address. Desktop and 375 px (no horizontal scrolling).
import { test, expect, uid, studio, PID, seeded } from '../support/fixtures.ts'
import type { APIRequestContext, Page } from '@playwright/test'

const PASSWORD = 'org-roles-e2e-password-1'

async function json<T>(res: Awaited<ReturnType<APIRequestContext['get']>>, status = 0): Promise<T> {
  if (status) expect(res.status(), await res.text()).toBe(status)
  else expect(res.ok(), await res.text()).toBe(true)
  return (await res.json()) as T
}
/** The demo project's organization. */
async function orgOf(api: APIRequestContext): Promise<string> {
  const p = await json<{ project: { organizationId?: string; organization?: { id: string } } }>(await api.get(`/v1/projects/${PID}`))
  return p.project.organizationId ?? p.project.organization!.id
}
/** A user with a password who is a member of the demo project (the superadmin adds existing accounts at once). */
async function member(api: APIRequestContext, name: string, role = 'viewer') {
  const email = `${uid('orgroles-')}@example.com`
  const u = await json<{ user: { id: string } }>(await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } }), 201)
  await json(await api.post(`/v1/projects/${PID}/members`, { data: { email, role } }), 201)
  return { id: u.user.id, email, name }
}
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
}

test('an organization role: created in Organization settings › Roles, offered in the project with its source', async ({ page, api }) => {
  const oid = await orgOf(api)
  const name = `Client ${uid()}`
  await page.goto(`/admin/organizations/${oid}/settings/roles`)
  await expect(page.getByRole('heading', { name: 'Roles', level: 1 })).toBeVisible()
  await page.getByTestId('org-role-new').click()
  const dialog = page.getByTestId('org-role-dialog')
  await dialog.getByLabel('Name').fill(name)
  await dialog.locator('[data-perm="content:publish"]').click()
  await dialog.getByText('Choose per type').click()
  await dialog.getByLabel('Add a document type by name').fill('page')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByRole('list', { name: 'Access per document type' })).toContainText('page')
  await dialog.getByTestId('org-role-save').click()
  await expect(dialog).toBeHidden()
  const row = page.locator(`[data-testid="org-role-row"][data-role="${name}"]`)
  await expect(row).toBeVisible()
  await noHorizontalScroll(page)
  const roles = await json<{ roles: { id: string; name: string; permissions: string[]; types: { read: string[] | null } }[] }>(await api.get(`/v1/organizations/${oid}/roles`))
  const role = roles.roles.find((r) => r.name === name)!
  expect(role.permissions).toEqual(expect.arrayContaining(['content:read', 'content:write', 'content:publish']))
  expect(role.types.read).toEqual(['page'])

  // The project's Roles tab lists it as an organization role.
  await page.goto(studio('/settings/members/roles'))
  await expect(page.locator(`[data-testid="role-row"][data-role="${name}"]`)).toHaveAttribute('data-source', 'organization')
  await noHorizontalScroll(page)
  // A member's Change role… dialog (the row's menu) offers it, under Organization roles.
  const m = await member(api, `Orgrole ${uid()}`)
  await page.goto(studio('/settings/members'))
  await page.getByRole('button', { name: `Actions for ${m.email}` }).click()
  await page.getByTestId('member-change-role').click()
  const changeRole = page.getByTestId('change-role-dialog')
  await changeRole.getByRole('combobox', { name: 'New role' }).click()
  const option = page.getByRole('option', { name: new RegExp(`^${name}`) })
  await expect(option).toBeVisible()
  await option.click()
  await changeRole.getByTestId('change-role-save').click()
  await expect(changeRole).toBeHidden()
  await expect.poll(async () => (await json<{ members: { id: string; roleId: string | null; roleSource?: string }[] }>(await api.get(`/v1/projects/${PID}/members`))).members.find((x) => x.id === m.id)?.roleSource).toBe('organization')

  // Clean up: the role moves its member to viewer and goes.
  await json(await api.delete(`/v1/organizations/${oid}/roles/${role.id}?reassign=viewer`))
  await json(await api.delete(`/v1/projects/${PID}/members/${m.id}`))
})

test('Change role… for several members: a preview of who gets what, then one request', async ({ page, api }) => {
  const a = await member(api, `Bulk A ${uid()}`, 'viewer')
  const b = await member(api, `Bulk B ${uid()}`, 'contributor')
  await page.goto(studio('/settings/members'))
  await page.getByRole('checkbox', { name: `Select ${a.name}` }).check()
  await page.getByRole('checkbox', { name: `Select ${b.name}` }).check()
  await expect(page.getByTestId('member-selection')).toContainText('2 selected')
  await page.getByTestId('bulk-change-role').click()
  const preview = page.getByTestId('bulk-preview')
  await preview.getByRole('combobox', { name: 'New role' }).click()
  await page.getByRole('option', { name: /^editor/ }).click() // the name, then the role's short description
  await expect(preview.locator(`[data-testid="member-change"][data-email="${a.email}"]`)).toHaveAttribute('data-action', 'change')
  await expect(preview.locator(`[data-testid="member-change"][data-email="${b.email}"]`)).toContainText('Contributor')
  await noHorizontalScroll(page)
  // Nothing changed yet.
  const before = await json<{ members: { id: string; role: string }[] }>(await api.get(`/v1/projects/${PID}/members`))
  expect(before.members.find((x) => x.id === a.id)?.role).toBe('viewer')
  await preview.getByTestId('bulk-confirm').click()
  await expect(preview).toBeHidden()
  const after = await json<{ members: { id: string; role: string }[] }>(await api.get(`/v1/projects/${PID}/members`))
  expect([after.members.find((x) => x.id === a.id)?.role, after.members.find((x) => x.id === b.id)?.role]).toEqual(['editor', 'editor'])

  // Remove from project: previewed too (what they leave: hand-over.spec.ts).
  const removal = page.getByTestId('hand-over-dialog')
  await page.getByRole('checkbox', { name: `Select ${a.name}` }).check()
  await page.getByRole('checkbox', { name: `Select ${b.name}` }).check()
  await page.getByTestId('bulk-remove').click()
  await expect(removal.locator('[data-testid="member-change"][data-action="remove"]')).toHaveCount(2)
  await removal.getByTestId('hand-over-without').click()
  await expect(page.locator(`[data-testid="member-row"][data-email="${a.email}"]`)).toHaveCount(0)
})

test('TES-555: the role filter asks the server (GET /members?role=), so it covers every member, not the loaded page', async ({ page, api }) => {
  const roleName = `Filter ${uid()}`
  const role = await json<{ role: { id: string } }>(await api.post(`/v1/projects/${PID}/roles`, { data: { name: roleName, permissions: ['content:read'] } }), 201)
  const m = await member(api, `Filtered ${uid()}`)
  await json(await api.patch(`/v1/projects/${PID}/members/${m.id}`, { data: { roleId: role.role.id } }))
  await page.goto(studio('/settings/members'))
  await page.getByTestId('member-role-filter').click()
  const asked = page.waitForRequest((r) => r.url().includes('/members?') && new URL(r.url()).searchParams.get('role') === role.role.id)
  await page.getByRole('option', { name: roleName }).click()
  await asked
  await expect(page.locator('[data-testid="member-row"]')).toHaveCount(1)
  await expect(page.locator(`[data-testid="member-row"][data-email="${m.email}"]`)).toBeVisible()
  await noHorizontalScroll(page)
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect.poll(() => page.locator('[data-testid="member-row"]').count()).toBeGreaterThan(1)
  await json(await api.delete(`/v1/projects/${PID}/members/${m.id}`))
  await json(await api.delete(`/v1/projects/${PID}/roles/${role.role.id}`))
})

test('invite a pasted list: a preview per address, then the invitations in one request', async ({ page }) => {
  const one = `${uid('bulk-inv-')}@example.com`
  const two = `${uid('bulk-inv-')}@example.com`
  await page.goto(studio('/settings/members'))
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByTestId('invite-dialog')
  await dialog.getByLabel('Email addresses').fill(`${one}, ${two}\nnot-an-address`)
  await expect(dialog).toContainText('3 addresses')
  await dialog.getByTestId('invite-submit').click()
  const lines = dialog.getByTestId('invite-line')
  await expect(lines).toHaveCount(3)
  await expect(dialog.locator(`[data-testid="invite-line"][data-email="${one}"]`)).toHaveAttribute('data-status', 'invite')
  await expect(dialog.locator('[data-testid="invite-line"][data-email="not-an-address"]')).toHaveAttribute('data-status', 'invalid')
  await noHorizontalScroll(page)
  await dialog.getByTestId('invite-send').click()
  await expect(dialog.getByRole('heading', { name: '2 invitations sent' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('tab', { name: /Invitations/ }).click()
  await expect(page.getByRole('row', { name: new RegExp(one) })).toContainText(/pending/i)
  await expect(page.getByRole('row', { name: new RegExp(two) })).toContainText(/pending/i)
})

// TES-596 (third review): the admin role is given by a person who confirms it ("Confirm it's you"); the invitation is
// created only after the confirmation.
test('inviting with the admin role asks "Confirm it\'s you" first', async ({ page, api }) => {
  const email = `${uid('admin-inv-')}@example.com`
  await page.goto(studio('/settings/members'))
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByTestId('invite-dialog')
  await dialog.getByLabel('Email addresses').fill(email)
  await dialog.getByRole('combobox', { name: 'Role' }).click()
  await page.getByRole('option', { name: 'admin', exact: true }).click()
  await dialog.getByTestId('invite-submit').click()
  const stepUp = page.getByTestId('reauth-dialog')
  await expect(stepUp).toContainText('Give a role that administers?')
  await noHorizontalScroll(page)
  await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
  await stepUp.getByTestId('reauth-confirm').click()
  await expect(stepUp).toBeHidden()
  const invitations = (await (await api.get(`/v1/projects/${PID}/invitations`)).json()).invitations as { id: string; email: string; role: string }[]
  const made = invitations.find((i) => i.email === email)!
  expect(made.role).toBe('admin')
  await api.delete(`/v1/projects/${PID}/invitations/${made.id}`)
})
