// TES-377: Server admin › Users edits a user fully: name and email, project roles (change, add, remove), sign-in history
// and sessions; the signed-in admin's own account explains why the self-destructive actions are off. Desktop and 375 px.
// 2026-11-16: a user opens on a page of its own (/instance/users/<id>), not in a sheet: a real link from the list, a back
// link that keeps the list's search, a not-found state, and the destructive actions in a danger zone.
// TES-513: the page has tabs (Overview, Profile, Access, Security, Sessions, Danger zone) with the active one in the URL,
// a header with the key facts and an Actions menu.
import { test, expect, uid, PID, seeded } from '../support/fixtures.ts'
import { request, type Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('edit a user: name and email, add to a project, change the role, remove; sign-ins and sessions', async ({ page, api }) => {
  const tag = uid('u')
  const email = `${tag}@users.test`
  const created = await api.post('/v1/instance/users', { data: { email, name: `User ${tag}`, password: 'e2e-user-password-1' } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const id = (await created.json()).user.id
  const project = (await (await api.get(`/v1/projects/${PID}`)).json()).project.name as string
  // The user signs in once, from a phone, so the page has a sign-in and a session to show.
  const phone = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' } })
  try {
    expect((await phone.post('/v1/auth/login', { data: { email, password: 'e2e-user-password-1' } })).ok()).toBeTruthy()

    await page.goto(`/admin/instance/users/${id}`)
    const sheet = page.getByTestId('user-page')
    await expect(sheet.getByRole('heading', { level: 1, name: new RegExp(`User ${tag}`) })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await noOverflow(page)

    // Name and email (the email change is confirmed first).
    const profile = sheet.getByTestId('user-profile')
    // A single name is offered split into parts (first word, the rest); saving stores the parts and the derived name.
    await expect(profile.getByTestId('name-suggested')).toBeVisible()
    await expect(profile.getByLabel('Last name')).toHaveValue(tag)
    await profile.getByLabel('First name').fill('Renamed')
    await profile.getByLabel('Email').fill(`  New-${tag}@Users.test `)
    await profile.getByRole('button', { name: 'Save' }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText(`new-${tag}@users.test`)
    await confirm.getByRole('button', { name: 'Change email' }).click()
    // TES-596 (review): another account's address asks "Confirm it's you" (Forgot password goes to the new one).
    const stepUp = page.getByTestId('reauth-dialog')
    await expect(stepUp).toContainText(`Change the address of ${email}?`)
    await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
    await stepUp.getByTestId('reauth-confirm').click()
    const renamed = page.getByTestId('user-page')
    await expect(renamed.getByRole('heading', { level: 1, name: new RegExp(`Renamed ${tag}`) })).toBeVisible()
    await expect(renamed.getByText(`new-${tag}@users.test`).first()).toBeVisible()

    // Add to the demo project as a viewer (the Access tab).
    await renamed.getByTestId('user-tab-access').click()
    await expect(page).toHaveURL(/[?&]tab=access/)
    const projects = renamed.getByTestId('user-projects')
    await expect(projects).toContainText('Not a member of any project')
    await projects.getByRole('button', { name: 'Add to project' }).click()
    const add = page.getByRole('dialog', { name: /to a project/ })
    await add.getByRole('combobox', { name: 'Project' }).click()
    await page.getByPlaceholder('Search projects').fill(project)
    await page.getByRole('option', { name: new RegExp(project) }).first().click()
    await add.getByRole('combobox', { name: 'Role' }).click()
    await page.getByRole('option', { name: 'Viewer', exact: true }).click()
    await add.getByRole('button', { name: 'Add to project' }).click()
    await expect(add).toBeHidden()
    const row = projects.getByTestId('user-project').filter({ hasText: project })
    await expect(row).toBeVisible()
    await expect(row.getByRole('combobox', { name: `Role in ${project}` })).toHaveText(/Viewer/)

    // Change the role.
    await row.getByRole('combobox', { name: `Role in ${project}` }).click()
    await page.getByRole('option', { name: 'Editor', exact: true }).click()
    await expect(row.getByRole('combobox', { name: `Role in ${project}` })).toHaveText(/Editor/)
    const member = (await (await api.get(`/v1/instance/users/${id}`)).json()).projects.find((p: { id: string }) => p.id === PID)
    expect(member.role).toBe('editor')
    // The full project name, not cut off.
    const link = row.getByRole('link', { name: project })
    expect(await link.evaluate((el) => { const box = el.parentElement!; return box.scrollWidth <= box.clientWidth + 1 && getComputedStyle(box).textOverflow !== 'ellipsis' })).toBeTruthy()
    await noOverflow(page)

    // Remove (confirmed).
    await row.getByRole('button', { name: `Remove from ${project}` }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
    await expect(projects).toContainText('Not a member of any project')

    // Overview lists the memberships: the project is gone from it.
    await renamed.getByTestId('user-tab-overview').click()
    await expect(renamed.getByTestId('user-memberships')).toBeVisible()
    await expect(renamed.getByTestId('user-memberships').getByRole('link', { name: project, exact: true })).toHaveCount(0)

    // Sign-in history and the phone session; sign the session out (the Sessions tab).
    await renamed.getByTestId('user-tab-sessions').click()
    const signIns = renamed.getByTestId('user-sign-ins')
    await expect(signIns.getByTestId('sign-in-row').first()).toContainText('Signed in')
    await expect(signIns.getByTestId('sign-in-row').first()).toContainText('Safari on iOS')
    await expect(signIns.getByRole('link', { name: 'Open in Activity' })).toHaveAttribute('href', new RegExp(`target=${id}`))
    const sessions = renamed.getByTestId('user-sessions')
    await expect(sessions.getByTestId('session-row')).toHaveCount(1)
    await sessions.getByRole('button', { name: /^Sign out Safari on iOS/ }).click()
    await expect(sessions).toContainText('No active sessions.')
    expect((await phone.get('/v1/auth/me')).status()).toBe(401)
    await noOverflow(page)
  } finally {
    await phone.dispose()
    await api.delete(`/v1/instance/users/${id}`)
  }
})

test('own account: editable profile, the self-destructive actions explain why they are off', async ({ page, api }) => {
  const me = (await (await api.get('/v1/auth/me')).json()).user
  await page.goto(`/admin/instance/users/${me.id}`)
  const sheet = page.getByTestId('user-page')
  await expect(sheet.getByRole('heading', { level: 1, name: new RegExp(me.name || me.email) })).toBeVisible()
  await expect(sheet.getByTestId('user-profile').getByLabel('Email')).toHaveValue(me.email)
  // Your own account has a link to Account in place of the Actions menu and See as.
  await expect(sheet.getByRole('link', { name: 'Your account' })).toBeVisible()
  await expect(sheet.getByTestId('user-actions-menu')).toHaveCount(0)
  await expect(sheet.getByTestId('see-as-user')).toHaveCount(0)
  await expect(sheet.getByTestId('user-memberships')).toBeVisible()
  await sheet.getByTestId('user-tab-danger').click()
  const danger = sheet.getByTestId('user-danger-zone')
  await expect(danger.getByTestId('self-protection')).toContainText('cannot remove your own instance admin rights')
  await expect(danger.getByRole('button', { name: 'Delete user' })).toBeDisabled()
  await expect(danger.getByRole('button', { name: 'Disable account' })).toBeDisabled()
  await sheet.getByTestId('user-tab-access').click()
  await expect(sheet.getByRole('button', { name: 'Remove instance admin' })).toBeDisabled()
  await expect(sheet.getByTestId('user-projects')).toBeVisible()
  await sheet.getByTestId('user-tab-security').click()
  await expect(sheet.getByRole('button', { name: /Set password/ })).toHaveCount(0)
  await expect(sheet.getByTestId('user-password')).toContainText('Change your password in Account › Security')
  await sheet.getByTestId('user-tab-sessions').click()
  await expect(sheet.getByTestId('user-sessions').getByText('This device')).toBeVisible()
  await noOverflow(page)
})

test('the list links to the user page; back keeps the search; an unknown id says not found', async ({ page, api }) => {
  const tag = uid('ul')
  const email = `${tag}@users.test`
  const created = await api.post('/v1/instance/users', { data: { email, name: `List ${tag}`, password: 'e2e-user-password-1' } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const id = (await created.json()).user.id
  try {
    await page.goto('/admin/instance/users')
    await page.getByRole('textbox', { name: 'Search users' }).fill(tag)
    await expect(page).toHaveURL(new RegExp(`[?&]q=${tag}`))
    const table = page.getByRole('table', { name: 'Users' })
    await expect(table.getByTestId('user-row')).toHaveCount(1)
    // A real link (cmd-click opens a tab), to the user's own address.
    const link = table.getByRole('link', { name: `List ${tag}` })
    await expect(link).toHaveAttribute('href', new RegExp(`/admin/instance/users/${id}\\?`))
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/instance/users/${id}\\?`))
    const user = page.getByTestId('user-page')
    await expect(user.getByRole('heading', { level: 1, name: new RegExp(`List ${tag}`) })).toBeVisible()
    await expect(user.getByTestId('user-facts')).toContainText('Last sign-in')
    // The destructive actions sit apart, in the Danger zone tab; instance admin rights under Access.
    await user.getByTestId('user-tab-access').click()
    await expect(user.getByTestId('user-instance-admin').getByRole('button', { name: 'Make instance admin' })).toBeEnabled()
    // TES-596: making someone an instance admin asks "Confirm it's you" after the confirmation.
    await user.getByTestId('user-instance-admin').getByRole('button', { name: 'Make instance admin' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Make admin' }).click()
    const stepUp = page.getByTestId('reauth-dialog')
    await expect(stepUp).toContainText(`Make ${email} an instance admin?`)
    await noOverflow(page)
    await stepUp.getByLabel('Your password').fill(seeded.admin!.password)
    await stepUp.getByTestId('reauth-confirm').click()
    await expect(stepUp).toBeHidden()
    await expect.poll(async () => (await (await api.get(`/v1/instance/users/${id}`)).json()).user.isInstanceAdmin).toBe(true)
    expect((await api.patch(`/v1/instance/users/${id}`, { data: { isInstanceAdmin: false } })).ok()).toBeTruthy() // a demotion asks nothing
    await expect(user.getByRole('button', { name: 'Delete user' })).toHaveCount(0)
    await user.getByTestId('user-tab-danger').click()
    await expect(user.getByTestId('user-danger-zone').getByRole('button', { name: 'Delete user' })).toBeEnabled()
    await expect(user.getByTestId('user-danger-zone').getByRole('button', { name: 'Disable account' })).toBeEnabled()
    await noOverflow(page)
    // Reload keeps the page and its tab; the list's search stays next to it.
    await expect(page).toHaveURL(new RegExp(`[?&]q=${tag}`))
    await expect(page).toHaveURL(/[?&]tab=danger/)
    await page.reload()
    await expect(user.getByRole('heading', { level: 1, name: new RegExp(`List ${tag}`) })).toBeVisible()
    await expect(user.getByTestId('user-tab-danger')).toHaveAttribute('aria-selected', 'true')
    await expect(user.getByTestId('user-danger-zone')).toBeVisible()
    // Back to the list with the same search.
    await user.getByTestId('user-back').click()
    await expect(page.getByRole('textbox', { name: 'Search users' })).toHaveValue(tag)
    await expect(table.getByTestId('user-row')).toHaveCount(1)
    expect(page.url()).not.toContain('tab=')

    await page.goto('/admin/instance/users/no-such-user')
    await expect(page.getByTestId('user-page')).toHaveAttribute('data-state', 'not-found')
    await expect(page.getByText('User not found')).toBeVisible()
    await page.getByRole('link', { name: 'Back to Users' }).click()
    await expect(page).toHaveURL(/\/instance\/users$/)
  } finally {
    await api.delete(`/v1/instance/users/${id}`)
  }
})

test('delete from the user page: confirmed in the Studio dialog, then back to the list', async ({ page, api }) => {
  const tag = uid('ud')
  const created = await api.post('/v1/instance/users', { data: { email: `${tag}@users.test`, name: `Delete ${tag}`, password: 'e2e-user-password-1' } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const id = (await created.json()).user.id
  await page.goto(`/admin/instance/users/${id}?tab=danger`)
  await page.getByTestId('user-danger-zone').getByRole('button', { name: 'Delete user' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText(`Delete ${tag}@users.test?`)
  await confirm.getByRole('button', { name: 'Delete user' }).click()
  await expect(page).toHaveURL(/\/instance\/users$/)
  expect((await api.get(`/v1/instance/users/${id}`)).status()).toBe(404)
})

// TES-513: the tabs of the user page, the header and its Actions menu.
test('user page tabs: the URL keeps the tab, the keyboard moves between them, the header has the facts and the actions', async ({ page, api }) => {
  const tag = uid('ut')
  const email = `${tag}@users.test`
  const created = await api.post('/v1/instance/users', { data: { email, name: `Tabs ${tag}`, password: 'e2e-user-password-1' } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const id = (await created.json()).user.id
  try {
    await page.goto(`/admin/instance/users/${id}`)
    const user = page.getByTestId('user-page')
    await expect(user).toHaveAttribute('data-state', 'ready')
    // The header: status, the key facts, the primary actions.
    // TES-824: an active account has no status chip; only invited and disabled ones do.
    await expect(user.locator('header')).toBeVisible()
    await expect(user.locator('header')).not.toContainText(/disabled|invited/i)
    await expect(user.getByTestId('user-key-facts')).toContainText('Two-factor off')
    await expect(user.getByTestId('user-key-facts')).toContainText('Never signed in')
    await expect(user.getByTestId('see-as-user')).toBeVisible()
    // Overview is the default and has no parameter.
    const tabs = user.getByRole('tablist', { name: 'User' })
    await expect(tabs.getByRole('tab')).toHaveText(['Overview', 'Profile', 'Access', 'Security', 'Sessions', 'Danger zone'])
    await expect(tabs.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(page.url()).not.toContain('tab=')
    await expect(user.getByTestId('user-facts')).toBeVisible()
    await expect(user.getByTestId('user-projects')).toHaveCount(0)

    // Keyboard: the arrow keys move along the tabs and open them; End goes to the last one.
    await tabs.getByRole('tab', { name: 'Overview' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(page).toHaveURL(/[?&]tab=profile/)
    await expect(tabs.getByRole('tab', { name: 'Profile' })).toBeFocused()
    await expect(user.getByTestId('profile-form')).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(page).toHaveURL(/[?&]tab=access/)
    await expect(user.getByTestId('user-projects')).toBeVisible()
    await expect(user.getByTestId('user-facts')).toBeHidden()
    await page.keyboard.press('End')
    await expect(page).toHaveURL(/[?&]tab=danger/)
    await expect(user.getByTestId('user-danger-zone')).toBeVisible()
    await page.keyboard.press('Home')
    await expect(page).not.toHaveURL(/tab=/)
    await expect(user.getByTestId('user-facts')).toBeVisible()
    await noOverflow(page)

    // A tab's address opens that tab; an unknown one falls back to Overview.
    await page.goto(`/admin/instance/users/${id}?tab=security`)
    await expect(tabs.getByRole('tab', { name: 'Security' })).toHaveAttribute('aria-selected', 'true')
    await expect(user.getByTestId('user-password')).toContainText('Set')
    await expect(user.getByTestId('user-two-factor')).toContainText('Not set up')
    await noOverflow(page)
    await page.goto(`/admin/instance/users/${id}?tab=nope`)
    await expect(tabs.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')

    // What was typed on Overview survives a look at another tab.
    await user.getByTestId('user-profile').getByLabel('First name').fill('Typed')
    await tabs.getByRole('tab', { name: 'Sessions' }).click()
    await expect(user.getByTestId('user-sessions')).toContainText('No active sessions.')
    await tabs.getByRole('tab', { name: 'Overview' }).click()
    await expect(user.getByTestId('user-profile').getByLabel('First name')).toHaveValue('Typed')
    await expect(user.getByTestId('user-profile')).toContainText('Unsaved changes')
    await user.getByTestId('user-profile').getByRole('button', { name: 'Discard' }).click()
    await expect(user.getByTestId('user-profile').getByLabel('First name')).toHaveValue('Tabs')

    // The Actions menu: the same actions as the tabs, each with its confirmation.
    await user.getByTestId('user-actions-menu').click()
    const menu = page.getByRole('menu')
    for (const name of ['Email reset link', 'Create reset link', 'Set password…', 'Sign out everywhere', 'Make instance admin', 'Disable account', 'Delete user']) await expect(menu.getByRole('menuitem', { name })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Reset two-factor' })).toHaveCount(0)
    await menu.getByRole('menuitem', { name: 'Disable account' }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText(`Disable ${email}?`)
    await confirm.getByRole('button', { name: 'Disable user' }).click()
    await expect(user.locator('header')).toContainText(/disabled/i)
    await expect(user.getByTestId('see-as-user')).toHaveCount(0)
    expect((await (await api.get(`/v1/instance/users/${id}`)).json()).user.status).toBe('disabled')
    await user.getByTestId('user-actions-menu').click()
    await page.getByRole('menu').getByRole('menuitem', { name: 'Set password…' }).click()
    await expect(page.getByRole('dialog', { name: /Set a password for/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await noOverflow(page)
  } finally {
    await api.delete(`/v1/instance/users/${id}`)
  }
})

// TES-505: filter the list by project and by organization (searchable multi-selects whose ids live in the URL), the
// Organizations column with its popover, the empty state and Clear; at 375 px the less important columns hide instead of scrolling.
test('filter by project and organization; the Organizations column names them', async ({ page, api }) => {
  const tag = uid('uf')
  const org = await api.post('/v1/organizations', { data: { name: `Org ${tag}` } })
  expect(org.ok(), await org.text()).toBeTruthy()
  const oid = (await org.json()).organization.id as string
  const project = (await (await api.get(`/v1/projects/${PID}`)).json()).project.name as string
  const ann = `${tag}-ann@users.test`, ben = `${tag}-ben@users.test`
  const made: string[] = []
  try {
    for (const [email, name] of [[ann, `Ann ${tag}`], [ben, `Ben ${tag}`]]) {
      const r = await api.post('/v1/instance/users', { data: { email, name, password: 'e2e-user-password-1' } })
      expect(r.ok(), await r.text()).toBeTruthy()
      made.push((await r.json()).user.id)
    }
    // Ann: the demo project (and so its organization); Ben: the new organization only.
    expect((await api.post(`/v1/projects/${PID}/members`, { data: { email: ann, role: 'viewer' } })).ok()).toBeTruthy()
    expect((await api.post(`/v1/organizations/${oid}/members`, { data: { currentPassword: seeded.admin!.password, email: ben, role: 'member' } })).ok()).toBeTruthy()
    const mobile = !!test.info().project.use.isMobile

    await page.goto(`/admin/instance/users?q=${tag}`)
    const table = page.getByRole('table', { name: 'Users' })
    await expect(table.getByTestId('user-row')).toHaveCount(2)
    await noOverflow(page)

    // By project: a searchable multi-select; the ids go into the URL.
    const byProject = page.getByTestId('filter-project')
    await byProject.click()
    await page.getByPlaceholder('Search projects').fill(project)
    await page.getByRole('option', { name: new RegExp(project) }).first().click()
    await expect(page).toHaveURL(new RegExp(`[?&]project=${PID}`))
    await expect(table.getByTestId('user-row')).toHaveCount(1)
    await expect(table.getByTestId('user-row')).toHaveAttribute('data-email', ann)
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(byProject).toHaveAttribute('data-count', '1')
    await expect(byProject).toContainText(project)

    // A shared link opens the same filtered list; with the organization too it matches members of both: nobody.
    await page.goto(`/admin/instance/users?q=${tag}&project=${PID}&organization=${oid}`)
    await expect(page.getByTestId('filter-organization')).toContainText(`Org ${tag}`)
    await expect(page.getByText('No users match')).toBeVisible()
    await noOverflow(page)
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(page).not.toHaveURL(/[?&](project|organization|q)=/)
    await expect(page.getByRole('textbox', { name: 'Search users' })).toHaveValue('')

    // By organization.
    await page.getByRole('textbox', { name: 'Search users' }).fill(tag)
    await expect(table.getByTestId('user-row')).toHaveCount(2)
    const byOrg = page.getByTestId('filter-organization')
    await byOrg.click()
    await page.getByPlaceholder('Search organizations').fill(`Org ${tag}`)
    await page.getByRole('option', { name: new RegExp(`Org ${tag}`) }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(new RegExp(`[?&]organization=${oid}`))
    await expect(table.getByTestId('user-row')).toHaveCount(1)
    const row = table.getByTestId('user-row').filter({ hasText: `Ben ${tag}` })
    await expect(row).toBeVisible()

    const header = table.getByRole('columnheader', { name: /Organizations/ })
    if (mobile) {
      // 375 px: Organizations and Last sign-in hide; the page does not scroll sideways.
      await expect(header).toBeHidden()
      await expect(table.getByRole('columnheader', { name: /Last sign-in/ })).toBeHidden()
    } else {
      // The column counts the organizations; its popover names them, and a click in it does not open the user.
      await expect(header).toBeVisible()
      const cell = row.getByTestId('user-orgs')
      await expect(cell).toHaveText('1')
      await expect(cell).toHaveAttribute('title', `Org ${tag}`)
      await cell.click()
      const list = page.getByTestId('user-orgs-list')
      await expect(list).toContainText(`Org ${tag}`)
      await expect(list).toContainText('Member')
      await list.click()
      await expect(page).toHaveURL(/\/instance\/users\?/)
      await page.keyboard.press('Escape')
      await expect(list).toBeHidden()
      // Sortable, like Projects.
      await header.getByRole('button').click()
      await expect(page).toHaveURL(/[?&]sort=organizations/)
    }
    await noOverflow(page)
  } finally {
    for (const id of made) await api.delete(`/v1/instance/users/${id}`)
    await api.delete(`/v1/organizations/${oid}`)
  }
})

// TES-551 (design §7.2): an instance admin reads a person's AI preferences only with a reason; the person sees the read.
test('user page › Security: read a person\'s AI preferences with a reason; the person sees who read them and why', async ({ page, api }) => {
  const tag = uid('uap')
  const email = `${tag}@users.test`
  const created = await api.post('/v1/instance/users', { data: { email, name: `Prefs ${tag}`, password: 'e2e-user-password-1' } })
  expect(created.ok(), await created.text()).toBeTruthy()
  const id = (await created.json()).user.id
  const person = await request.newContext({ baseURL: seeded.url })
  try {
    const login = await person.post('/v1/auth/login', { data: { email, password: 'e2e-user-password-1' } })
    expect(login.ok(), await login.text()).toBeTruthy()
    const csrf = (await login.json()).csrfToken as string
    const saved = await person.post('/v1/auth/ai/instructions', { headers: { 'x-csrf-token': csrf }, data: { title: 'Formal tone', body: 'Write in a formal tone.' } })
    expect(saved.ok(), await saved.text()).toBeTruthy()

    await page.goto(`/admin/instance/users/${id}?tab=security`)
    const card = page.getByTestId('user-ai-preferences')
    await expect(card).toContainText(`${email} sees who read them, when and why`)
    await card.getByTestId('user-ai-preferences-read').click()
    const dialog = page.getByTestId('user-ai-preferences-dialog')
    await expect(dialog.getByRole('heading', { name: `AI preferences of ${email}` })).toBeVisible()
    // Nothing is read without a reason.
    await expect(dialog.getByTestId('user-ai-preferences-submit')).toBeDisabled()
    await dialog.getByTestId('user-ai-preferences-reason').fill('Support request: answers in the wrong tone')
    await dialog.getByTestId('user-ai-preferences-submit').click()
    const result = dialog.getByTestId('user-ai-preferences-result')
    await expect(result.getByTestId('user-ai-pref')).toContainText('Formal tone')
    await expect(result.getByTestId('user-ai-preferences-reads').getByTestId('ai-pref-read-reason')).toHaveText(['Support request: answers in the wrong tone'])
    await noOverflow(page)
    await dialog.getByTestId('user-ai-preferences-close').click()
    await expect(dialog).toBeHidden()

    // The person's own list says who read them, when and why.
    const mine = await (await person.get('/v1/auth/ai/instructions')).json()
    expect(mine.adminReads).toHaveLength(1)
    expect(mine.adminReads[0].reason).toBe('Support request: answers in the wrong tone')
  } finally {
    await person.dispose()
    await api.delete(`/v1/instance/users/${id}`)
  }
})
