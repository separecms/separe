// TES-833: Settings › AI › Chat channels (the chat module is on in the demo). The seeded connection waits in its setup
// state with the events URL and the steps; a connection added in the Studio does the same. Removing a connection that a
// notification channel still sends through is refused: the dialog lists the channel, its link opens it in Settings ›
// Notifications, and once the channel is gone the connection is removed. Nothing reaches Google: no connection here
// has credentials. Desktop width.
import { test, expect, uid, PID, studio } from '../support/fixtures.ts'

test('chat channels: the setup state, and removing a connection that a channel uses', async ({ page, api }) => {
  const C = `/v1/projects/${PID}/chat-connections`
  const name = uid('Team chat ')
  const cards = page.locator('section[id^="chat-chc_"]') // a connection's card (its id is chat-<connection id>)
  let connId: string | null = null
  let channelId: string | null = null
  try {
    await page.goto(studio('/settings/ai/chat'))
    await expect(page.getByRole('heading', { name: 'Chat channels' })).toBeVisible()
    // The demo's connection: setup state, the events URL and the steps.
    const seededCard = cards.filter({ has: page.getByRole('heading', { name: /^Google Chat/ }) }).first()
    await expect(seededCard.getByTestId('chat-state')).toHaveText('Setup')
    await expect(seededCard.getByTestId('chat-setup-steps')).toBeVisible()
    await expect(seededCard.getByTestId('chat-events-url')).toHaveValue(new RegExp(`/p/${PID}/v1/chat/chc_[A-Za-z0-9]+/events$`))

    // Add one in the Studio: it starts in the setup state too.
    await page.getByTestId('chat-add').click()
    await page.getByTestId('chat-new-name').fill(name)
    await page.getByTestId('chat-new-save').click()
    const card = cards.filter({ has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) })
    await expect(card.getByTestId('chat-state')).toHaveText('Setup')
    connId = (await card.getAttribute('id'))!.replace(/^chat-/, '')
    expect(connId).toMatch(/^chc_/)

    // A notification channel that posts through it (made over the API: the channel editor is covered elsewhere).
    const channelName = uid('Editors space ')
    const ch = await api.post(`/v1/projects/${PID}/notification-channels`, { data: { name: channelName, kind: 'chat', connectionId: connId, space: 'spaces/AAQAe2e' } })
    expect(ch.status(), await ch.text()).toBe(201)
    channelId = (await ch.json()).channel.id as string
    await page.reload()

    // Remove is refused while the channel uses it: the dialog lists the channel as a link.
    await card.getByRole('button', { name: `Remove ${name}` }).click()
    const dialog = page.getByTestId('chat-connection-in-use')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('heading')).toContainText('is still in use')
    const link = dialog.getByRole('link', { name: channelName })
    await expect(link).toBeVisible()
    // Esc closes it, and nothing was removed.
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(card).toBeVisible()
    expect((await api.delete(`${C}/${connId}`)).status(), 'the server refuses it too').toBe(409)

    // The link opens the channel in Settings › Notifications.
    await card.getByRole('button', { name: `Remove ${name}` }).click()
    await dialog.getByRole('link', { name: channelName }).click()
    await expect(page).toHaveURL(/\/settings\/notifications/)
    const sheet = page.getByTestId('notification-channel-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('heading', { name: `Edit “${channelName}”` })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(page.getByTestId('notifications-tab-channels')).toHaveAttribute('aria-selected', 'true')

    // The channel gone, the connection is removed after the usual confirmation.
    expect((await api.delete(`/v1/projects/${PID}/notification-channels/${channelId}`)).status()).toBe(200)
    channelId = null
    await page.goto(studio('/settings/ai/chat'))
    await card.getByRole('button', { name: `Remove ${name}` }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText(`Remove “${name}”?`)
    await confirm.getByRole('button', { name: 'Remove connection' }).click()
    await expect(card).toHaveCount(0)
    connId = null
  } finally {
    if (channelId) await api.delete(`/v1/projects/${PID}/notification-channels/${channelId}`)
    if (connId) await api.delete(`${C}/${connId}`)
  }
})
