// TES-842: notifications to channels (the module is on in the demo). Settings › Notifications lists the demo rule;
// a signed JSON channel added in the Studio shows its signing secret once, Send a test reaches a local receiver and
// shows its answer, the rule editor previews the recent activity without saving, and Esc closes it. Desktop width.
// TES-847: the demo rule is on and its delivery is in the log; the tab's New button is in the page header.
// TES-853: an enabled rule has no status chip (only Off and Failing show).
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, uid, PID, studio } from '../support/fixtures.ts'

let receiver: Server
const got: { headers: Record<string, unknown>; body: any }[] = []
test.beforeAll(async () => {
  receiver = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => { got.push({ headers: req.headers, body: JSON.parse(raw || '{}') }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"received":true}') })
  })
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
})
test.afterAll(() => { receiver?.close() })

test('notifications: add a signed JSON channel, send a test, preview the demo rule', async ({ page, api }) => {
  const base = `/v1/projects/${PID}`
  const name = uid('Receiver ')
  const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`
  let channelId: string | null = null
  try {
    await page.goto(studio('/settings/notifications'))
    await expect(page.getByRole('heading', { name: 'Notifications to channels' })).toBeVisible()
    const settings = page.getByTestId('notifications-settings')
    await expect(settings.getByText('Published posts to the team')).toBeVisible()

    // A channel: signed JSON to the local receiver. Its signing secret is shown once.
    await settings.getByRole('tab', { name: /Channels/ }).click()
    await page.getByTestId('notifications-new-channel').click()
    const sheet = page.getByTestId('notification-channel-sheet')
    await sheet.getByLabel('Name').fill(name)
    await sheet.getByLabel('Sends to').click()
    await page.getByRole('option', { name: 'Signed JSON' }).click()
    await sheet.getByLabel('Webhook URL').fill(url)
    await sheet.getByRole('button', { name: 'Add channel' }).click()
    const secret = page.getByRole('dialog', { name: 'Signing secret' })
    await expect(secret).toBeVisible()
    await expect(secret).toContainText('whsec_')
    await secret.getByRole('button', { name: 'Done' }).click()
    const channels = (await (await api.get(`${base}/notification-channels`)).json()).channels as { id: string; name: string; target: string }[]
    const channel = channels.find((c) => c.name === name)!
    channelId = channel.id
    expect(channel.target).toBe(`${new URL(url).origin}/…`)
    expect(JSON.stringify(channels)).not.toContain(url) // the URL is a secret: its origin only

    // Send a test: the receiver gets a signed body; the page shows its answer.
    const row = settings.getByRole('row').filter({ hasText: name })
    await row.getByRole('button', { name: 'Send a test' }).click()
    await expect(page.getByTestId('channel-test-result')).toContainText('200')
    await expect.poll(() => got.length).toBeGreaterThan(0)
    const last = got.at(-1)!
    expect(last.body.type).toBe('separe.notification')
    expect(last.body.title).toMatch(/^Separe test: /)
    expect(String(last.headers['separe-signature'])).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/)

    // The demo rule: the editor previews the latest activity (nothing is saved) and Esc closes it.
    await settings.getByRole('tab', { name: /Rules/ }).click()
    await settings.getByLabel('Edit the rule Published posts to the team').click()
    const editor = page.getByTestId('notification-rule-sheet')
    await expect(editor).toBeVisible()
    await editor.getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(page.getByTestId('notification-preview')).toContainText(/of the latest \d+ entries match/)
    await page.keyboard.press('Escape')
    await expect(editor).toBeHidden()
    const rule = ((await (await api.get(`${base}/notification-rules`)).json()).rules as { name: string; enabled: boolean }[]).find((r) => r.name === 'Published posts to the team')!
    expect(rule.enabled).toBe(true)
    // TES-853: an enabled rule's Status cell stays empty (no chip for the normal state).
    await expect(settings.getByRole('row').filter({ hasText: 'Published posts to the team' }).getByTestId('rule-status')).toHaveCount(0)

    // The delivery log has the test and the demo rule's sent delivery.
    await settings.getByRole('tab', { name: 'Delivery log' }).click()
    await expect(settings.getByText(/Separe test: notifications to/).first()).toBeVisible()
    const sent = (await (await api.get(`${base}/notification-deliveries?status=sent&pageSize=200`)).json()).deliveries as { ruleName?: string | null; message: { title: string } }[]
    const seeded = sent.find((d) => d.ruleName === 'Published posts to the team')
    expect(seeded, 'the seed\'s delivery').toBeTruthy()
    await expect(settings.getByText(seeded!.message.title).first()).toBeVisible()
  } finally {
    if (channelId) await api.delete(`${base}/notification-channels/${channelId}`)
  }
})
