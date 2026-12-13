// TES-483: user profiles (the profiles module) in the Studio, at the desktop and phone widths.
//   Account › Profile: the basic fields with an audience each, the picture, validation messages.
//   Settings › Members › Profiles: the team's profiles; a member's page (header, Basics, Contact, On the website, Team
//   profile, Details): quick edits, the locked profile slug, custom fields with the editor's inputs, what a website
//   then reads, and the module switched off and on for a project.
//   Settings › Members: a row opens the member's page; the role select and the menu stay in the row; Export.
//   Server admin › Users › a user: an instance admin sees and edits a profile.
//   Schema: the profile switch of a reusable group and the audience of its fields.
// A project of its own for everything that changes a project; the demo admin's account profile is restored at the end.
import { request, type APIRequestContext, type Page } from '@playwright/test'
import { test, expect, uid, seeded, withAdminProfile, PID as DEMO } from '../support/fixtures.ts'
import { png } from '../support/png.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}
const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024

async function project(api: APIRequestContext) {
  const created = await api.post('/v1/projects', { data: { name: uid('Profiles ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [
    { name: 'teamProfile', type: 'object', profile: true, title: 'Team profile', fields: [
      { name: 'tagline', type: 'string', title: 'Tagline', audience: 'public', validation: { max: 30 } },
      { name: 'desk', type: 'string', title: 'Desk' },
      { name: 'emergency', type: 'string', title: 'Emergency contact', audience: 'private' },
    ] },
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'writer', type: 'user', title: 'Writer' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  // The schema is edited in the Studio in this spec (deploying made it code-owned).
  const owner = await api.put(`/v1/projects/${pid}/schema/owner`, { data: { owner: 'live' } })
  expect(owner.status(), await owner.text()).toBe(200)
  return { pid, cleanup: () => api.delete(`/v1/projects/${pid}?confirm=${pid}`) }
}
const me = async (api: APIRequestContext) => (await (await api.get('/v1/auth/me')).json()).user as { id: string; name: string }

test('Account › Profile: basic fields, who sees each, the picture and validation', ({ page, api }) => withAdminProfile(async () => {
  const before = await (await api.get('/v1/profiles/me')).json()
  try {
    await page.goto('/admin/account/profile')
    const form = page.getByTestId('profile-form')
    await expect(form).toBeVisible()
    await expect(page.getByTestId('profile-save')).toBeDisabled()

    // A link that is not a web address is refused, with the message at the field.
    await form.getByRole('textbox', { name: 'Bio', exact: true }).fill('Looks after the demo.\nAnswers questions about it.')
    await form.getByRole('button', { name: 'Add a link' }).click()
    await form.getByLabel('Address of link 1').fill('javascript:alert(1)')
    await page.getByTestId('profile-save').click()
    await expect(form.getByRole('alert').filter({ hasText: /http or https/ })).toBeVisible()
    expect((await (await api.get('/v1/profiles/me')).json()).profile.bio).toBe(before.profile.bio)

    await form.getByLabel('Label of link 1').fill('Website')
    await form.getByLabel('Address of link 1').fill('https://example.com/demo-admin')
    await form.getByRole('textbox', { name: 'Role or title', exact: true }).fill('Demo administrator')
    await form.getByRole('textbox', { name: 'Pronouns', exact: true }).fill('they/them')
    // TES-825: "Who sees this?" is one audience for the profile, the fields that differ in a line, and Customise for a
    // picker per field (TES-513: each names its audience in plain words).
    const legend = form.getByTestId('audience-legend')
    await expect(legend.getByRole('heading', { name: 'Who sees this?' })).toBeVisible()
    await expect(page.getByTestId('audience-profile')).toContainText('Everyone (websites)')
    await expect(form.getByTestId('audience-exceptions')).toContainText('phone: Only you and admins')
    await expect(form.getByTestId('audience-preview')).toContainText(/not public in any project yet|is public in/)
    // One name: the account's name in parts is in the same card; the profile's own name only on request.
    await expect(form.getByTestId('account-name-form')).toBeVisible()
    await expect(form.getByTestId('profile-other-name')).toBeVisible()
    await expect(page.getByTestId('audience-bio')).toHaveCount(0)
    await form.getByTestId('audience-customise').click()
    await expect(form.getByRole('heading', { name: 'Identity' })).toBeVisible()
    await expect(form.getByRole('heading', { name: 'Contact and links' })).toBeVisible()
    await expect(form.getByText(/Language|Time zone/)).toHaveCount(0)
    const bioAudience = page.getByTestId('audience-bio')
    await expect(bioAudience).toHaveAccessibleName('Who sees the bio')
    await expect(bioAudience).toContainText('Everyone (websites)')
    await expect(form.getByTestId('audience-bio-effect')).toHaveText('On websites and in the Studio')
    // By keyboard: open the picker, move to the next audience, choose it.
    await bioAudience.focus()
    await page.keyboard.press('Enter')
    const options = page.getByRole('option')
    await expect(options).toHaveCount(3)
    await expect(page.getByTestId('audience-option-members')).toContainText('People signed in to the Studio who share a project or an organization with you')
    await expect(page.getByTestId('audience-option-private')).toContainText('Only you and admins')
    await expect(page.getByTestId('audience-option-public')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('audience-option-members')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(bioAudience).toContainText('Your team')
    await expect(bioAudience).toHaveAttribute('data-audience', 'members')
    await expect(form.getByTestId('audience-bio-effect')).toHaveText('In the Studio only')
    await expect(form.getByRole('status')).toHaveText('Unsaved changes')
    await page.getByTestId('profile-save').click()
    await expect(page.getByText('Profile saved')).toBeVisible()
    await expect(page.getByTestId('profile-save')).toBeDisabled()

    await page.getByTestId('profile-avatar-input').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png(64, 48) })
    await expect(page.getByText('Picture updated')).toBeVisible()
    await expect(form.getByRole('button', { name: 'Change picture' })).toBeVisible()

    const saved = await (await api.get('/v1/profiles/me')).json()
    expect(saved.profile).toMatchObject({ title: 'Demo administrator', pronouns: 'they/them', bio: 'Looks after the demo.\nAnswers questions about it.', links: [{ label: 'Website', url: 'https://example.com/demo-admin' }] })
    expect(saved.edit.visibility.bio).toBe('members')
    expect(saved.profile.avatar.url).toMatch(/\/v1\/profiles\/avatars\/.+\.webp$/)
    expect((await page.request.get(saved.profile.avatar.url)).headers()['content-type']).toBe('image/webp')

    await page.reload()
    await expect(page.getByTestId('profile-form').getByRole('textbox', { name: 'Role or title', exact: true })).toHaveValue('Demo administrator')
    await expect(page.getByTestId('account-profile-projects')).toContainText('Demo site')
    await noHorizontalScroll(page)
  } finally {
    const b = before.edit.basic
    await api.patch('/v1/profiles/me', { data: { displayName: b.displayName ?? null, title: b.title ?? null, bio: b.bio ?? null, pronouns: b.pronouns ?? null, links: b.links ?? null, visibility: { bio: null } } })
    if (!before.edit.avatar) await api.delete('/v1/profiles/me/avatar')
  }
}))

test('Settings › Members › Profiles: the team, your project part and what the website reads; off and on per project', async ({ page, api }) => {
  const { pid, cleanup } = await project(api)
  const user = await me(api)
  const anonymous = await request.newContext({ baseURL: seeded.url })
  try {
    await page.goto(`/admin/p/${pid}/production/settings/members/profiles`)
    await expect(page.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Profiles' })).toHaveAttribute('aria-selected', 'true')
    const mine = page.locator(`[data-testid=profile-card][data-user="${user.id}"]`)
    await expect(mine).toContainText('Team only')
    await noHorizontalScroll(page)
    await mine.click()

    const pageEl = page.getByTestId('member-page')
    await expect(pageEl).toBeVisible()
    await expect(pageEl.getByRole('heading', { level: 1 })).toBeVisible()
    for (const section of ['Basics', 'Contact', 'On the website', 'Team profile']) await expect(pageEl.getByRole('heading', { name: section, exact: true })).toBeVisible()
    await expect(page.getByTestId('member-email')).toContainText(seeded.admin.email)
    await expect(page.getByTestId('member-meta')).toContainText('Member since')
    await expect(page.getByTestId('member-id')).toContainText(user.id)
    await expect(page.getByTestId('member-save')).toBeDisabled()
    expect((await anonymous.get(`/p/${pid}/v1/profiles/production/${user.id}`)).status()).toBe(404)

    // Custom fields use the editor's inputs and the document validation.
    const fields = page.getByTestId('profile-custom-fields')
    await expect(fields).toContainText('Who sees it: everyone (websites).')
    await expect(fields).toContainText('Who sees it: only the person and admins.')
    await fields.getByLabel('Tagline').fill('A tagline that is far too long for this field')
    await page.getByTestId('member-save').click()
    await expect(page.getByText('Check the marked fields')).toBeVisible()
    await fields.getByLabel('Tagline').fill('Runs the demo')
    await fields.getByLabel('Emergency contact').fill('+421 2 5550 0199')
    await page.getByTestId('profile-public').click()
    await page.getByTestId('member-save').click()
    await expect(page.getByText('Profile saved')).toBeVisible()
    // The slug the server made is stored now: locked, Edit asks first.
    await expect(page.getByTestId('profile-slug')).toHaveAttribute('data-state', 'locked')
    await expect(page.getByTestId('profile-slug-value')).not.toHaveValue('')
    const slug = await page.getByTestId('profile-slug-value').inputValue()
    await noHorizontalScroll(page)

    // The website reads the public fields: no private field, no email.
    const site = await anonymous.get(`/p/${pid}/v1/profiles/production/${slug}`)
    expect(site.status()).toBe(200)
    const text = await site.text()
    expect(JSON.parse(text).profile.fields).toEqual({ tagline: 'Runs the demo' })
    expect(text).not.toContain('5550 0199')
    expect(text).not.toContain(seeded.admin.email)

    // Off for this project: the tab is gone, its URL says the module is off, the website route answers 404.
    expect((await api.patch(`/v1/projects/${pid}/modules`, { data: { modules: { profiles: false } } })).status()).toBe(200)
    await page.goto(`/admin/p/${pid}/production/settings/members/profiles`)
    await expect(page.getByTestId('module-off')).toHaveAttribute('data-module', 'profiles')
    await page.goto(`/admin/p/${pid}/production/settings/members`)
    await expect(page.getByRole('heading', { name: 'Members', exact: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Profiles' })).toHaveCount(0)
    const off = await anonymous.get(`/p/${pid}/v1/profiles/production/${slug}`)
    expect([off.status(), (await off.json()).error.code]).toEqual([404, 'module_disabled'])

    expect((await api.patch(`/v1/projects/${pid}/modules`, { data: { modules: { profiles: true } } })).status()).toBe(200)
    await page.reload()
    await expect(page.getByRole('tab', { name: 'Profiles' })).toBeVisible()
    expect((await anonymous.get(`/p/${pid}/v1/profiles/production/${slug}`)).status()).toBe(200)
  } finally {
    await anonymous.dispose()
    await cleanup()
  }
})

test('Server admin › Users › a user: an instance admin sees and edits the profile', ({ page, api }) => withAdminProfile(async () => {
  const users = await (await api.get('/v1/instance/users?q=mira@example.com')).json()
  const mira = users.users[0] as { id: string }
  const before = await (await api.get(`/v1/profiles/${mira.id}`)).json()
  try {
    // The Profile tab of the user page: the same editor as Account › Profile, in the words for someone else.
    await page.goto(`/admin/instance/users/${mira.id}`)
    await page.getByTestId('user-tab-profile').click()
    await expect(page).toHaveURL(/[?&]tab=profile/)
    const section = page.getByTestId('user-profile-details')
    await expect(section.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible()
    await expect(section.getByRole('textbox', { name: 'Role or title', exact: true })).toHaveValue('Managing editor')
    await expect(section.getByTestId('audience-exceptions')).toContainText('pronouns: Their team')
    await expect(section.getByTestId('audience-legend')).toContainText('Who sees this?')
    await expect(section.getByTestId('audience-preview')).toContainText('Their profile is public in Demo site')
    await expect(section.getByTestId('account-profile-projects')).toContainText('Demo site')
    await section.getByRole('textbox', { name: 'Role or title', exact: true }).fill('Editor in chief')
    await section.getByTestId('profile-save').click()
    await expect(page.getByText('Profile saved')).toBeVisible()
    expect((await (await api.get(`/v1/profiles/${mira.id}`)).json()).profile.title).toBe('Editor in chief')
    await noHorizontalScroll(page)
  } finally {
    await api.patch(`/v1/profiles/${mira.id}`, { data: { title: before.edit.basic.title ?? null } })
  }
}))

test('the demo: writers have public profiles linked to their author documents', async ({ page, api }) => {
  await page.goto(`/admin/p/${DEMO}/production/settings/members/profiles`)
  const list = page.getByTestId('profile-list')
  await expect(list.locator('[data-testid=profile-card]').filter({ hasText: 'Mira Novak' })).toContainText('Public')
  await expect(list.locator('[data-testid=profile-card]').filter({ hasText: 'Priya Raman' })).toContainText('Team only')
  const q = encodeURIComponent('*[_id == "mira-novak"][0]{ name, "profile": profile->{ slug, title, phone, "expertise": fields.expertise, "emergency": fields.emergencyContact } }')
  const anonymous = await request.newContext({ baseURL: seeded.url })
  try {
    const r = await (await anonymous.get(`/p/${DEMO}/v1/data/query/production?query=${q}`)).json()
    // A website reads neither the phone number (never public) nor the private custom field.
    expect(r.result).toEqual({ name: 'Mira Novak', profile: { slug: 'mira-novak', title: expect.any(String), phone: null, expertise: ['Editorial workflow', 'Content strategy'], emergency: null } })
  } finally { await anonymous.dispose() }
  const admin = (await (await api.get(`/v1/projects/${DEMO}/profiles/mira-novak`)).json()).profile
  expect([admin.phone, admin.fields.emergencyContact]).toEqual(['+421 2 5550 0101', 'Tomas Novak, +421 2 5550 0199'])
})

test('Schema: a reusable group holds the profile fields; each field has an audience', async ({ page, api }) => {
  const { pid, cleanup } = await project(api)
  try {
    await page.goto(`/admin/p/${pid}/production/schema/teamProfile?edit=1`)
    const builder = page.getByTestId('type-builder')
    await expect(builder).toBeVisible()
    const row = builder.locator('[data-testid=builder-field][data-field="desk"]')
    await row.getByRole('button', { name: /Open settings$/ }).click()
    const panel = page.getByTestId('field-settings')
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('field-audience')).toContainText('The team')
    await panel.getByTestId('field-audience').click()
    await page.getByRole('option', { name: 'Everyone (websites)' }).click()
    await expect(panel.getByTestId('field-audience')).toContainText('Everyone (websites)')
    if (narrow(page)) { await page.keyboard.press('Escape'); await expect(panel).toBeHidden() }
    await page.getByTestId('builder-save').click()
    const review = page.getByRole('dialog', { name: 'Review schema changes' })
    await expect(review).toBeVisible()
    await review.getByRole('button', { name: /Save/ }).click()
    await expect(review).toBeHidden()
    await expect.poll(async () => ((await (await api.get(`/v1/projects/${pid}/schema`)).json()).schema.types as { name: string; fields: { name: string; audience?: string }[] }[]).find((t) => t.name === 'teamProfile')!.fields.find((f) => f.name === 'desk')!.audience).toBe('public')
  } finally { await cleanup() }
})
