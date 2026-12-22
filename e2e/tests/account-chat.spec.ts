// TES-833: Account › Chat accounts (the notifications and ai modules are on in the demo). The demo admin's sample linked account is
// listed; Get a link code shows the one-time message to send to the app; the direct message switches save; Unlink asks
// first (cancelled here: the demo's linked account stays for the other specs). No chat platform is called. Desktop width.
import { test, expect, uid, PID } from '../support/fixtures.ts'

test('chat accounts: the linked account, a link code and the direct message switches', async ({ page, api }) => {
  await page.goto('/admin/account/chat')
  const section = page.getByTestId('account-chat')
  await expect(section).toBeVisible()
  const links = section.getByTestId('chat-links')
  await expect(links).toContainText('Demo admin (sample)')
  await expect(links).toContainText('Google Chat')

  // A code: the message to send in a direct message, once.
  await section.getByTestId('chat-link-code').click()
  await expect(section.getByTestId('chat-code-message')).toHaveText(/^link [A-Z0-9]{8}$/)
  await expect(section.getByTestId('chat-code')).toContainText('direct message')

  // The direct message switches save at once (and are set back).
  const kinds = section.getByTestId('chat-kinds')
  await expect(kinds).toBeVisible()
  const first = kinds.getByRole('switch').first()
  const id = (await first.getAttribute('data-testid'))!.replace(/^chat-kind-/, '')
  const was = (await first.getAttribute('aria-checked')) === 'true'
  try {
    await first.click()
    await expect(first).toHaveAttribute('aria-checked', String(!was))
    const saved = await (await api.get('/v1/auth/notifications')).json()
    expect(!!saved.chat[id]).toBe(!was)
  } finally {
    await api.patch('/v1/auth/notifications', { data: { chat: { [id]: was } } })
  }

  // Unlink asks first; Cancel keeps the account.
  await links.getByRole('button', { name: /^Unlink / }).first().click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('The chat app stops answering this account')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  await expect(links).toContainText('Demo admin (sample)')
})

test('chat accounts: with several chat apps, a code is made for the one that is picked', async ({ page, api }) => {
  // Two apps with credentials of nobody: they can be linked to, and nothing is ever sent.
  const C = `/v1/projects/${PID}/chat-connections`
  const names = [uid('App A '), uid('App B ')]
  const ids: string[] = []
  try {
    for (const name of names) {
      const r = await api.post(C, { data: { platform: 'teams', name, appId: '00000000-0000-4000-8000-0000000000aa', tenantId: '00000000-0000-4000-8000-0000000000bb', clientSecret: 'sample-secret-of-nobody' } })
      expect(r.status(), await r.text()).toBe(201)
      ids.push((await r.json()).connection.id)
    }
    await page.goto('/admin/account/chat')
    const section = page.getByTestId('account-chat')
    await section.getByTestId('chat-link-app').click()
    await page.getByRole('option', { name: new RegExp(names[1]) }).click()
    const asked = page.waitForRequest((r) => r.url().endsWith('/v1/auth/chat-link-codes'))
    await section.getByTestId('chat-link-code').click()
    expect((await asked).postDataJSON()).toEqual({ connectionId: ids[1] })
    await expect(section.getByTestId('chat-code')).toContainText(names[1])
    await expect(section.getByTestId('chat-code-trust')).toContainText('can act as you in')
    await expect(section.getByTestId('chat-code-message')).toHaveText(/^link [A-Z0-9]{8}$/)
  } finally {
    for (const id of ids) await api.delete(`${C}/${id}`)
  }
})
