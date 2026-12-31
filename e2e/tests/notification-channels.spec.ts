// TES-842: notifications to channels (the module is on in the demo). Settings › Notifications lists the demo rule;
// a signed webhook added in the Studio shows its signing secret once, Send a test reaches a local receiver and
// shows its answer, the rule editor previews the recent activity without saving, and Esc closes it. Desktop width.
// TES-847: the demo rule is on and its delivery is in the log; each page's New button is in its header.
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

test('notifications: add a signed webhook, send a test, preview the demo rule', async ({ page, api }) => {
  const base = `/v1/projects/${PID}`
  const name = uid('Receiver ')
  const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`
  let channelId: string | null = null
  try {
    await page.goto(studio('/settings/notifications'))
    await expect(page.getByRole('heading', { name: 'Notification rules' })).toBeVisible()
    const settings = page.getByTestId('notifications-area')
    await expect(settings.getByText('Published posts to the team')).toBeVisible()

    // A signed webhook to the local receiver. Its signing secret is shown once.
    await page.getByTestId('settings-tab-channels').click()
    await page.getByTestId('notifications-new-channel').click()
    const sheet = page.getByTestId('notification-channel-sheet')
    await sheet.getByLabel('Name').fill(name)
    await sheet.getByRole('radio', { name: 'Signed webhook' }).click()
    await sheet.getByLabel('URL').fill(url)
    await sheet.getByRole('button', { name: 'Add channel' }).click()
    const secret = page.getByRole('dialog', { name: 'Signing secret' })
    await expect(secret).toBeVisible()
    await expect(secret.getByTestId('channel-secret')).toHaveValue(/^whsec_/)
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
    await page.getByTestId('settings-tab-rules').click()
    await settings.getByLabel('Edit the rule Published posts to the team').click()
    const editor = page.getByTestId('notification-rule-sheet')
    await expect(editor).toBeVisible()
    await editor.getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(page.getByTestId('notification-preview')).toContainText(/of the latest \d+ entries match/)
    await page.keyboard.press('Escape')
    await expect(editor).toBeHidden()
    const rule = ((await (await api.get(`${base}/notification-rules`)).json()).rules as { name: string; enabled: boolean }[]).find((r) => r.name === 'Published posts to the team')!
    expect(rule.enabled).toBe(true)
    // A rule says what it sends and where; TES-853: an enabled rule whose channel works has no chip.
    const listed = page.getByTestId('notification-rules').locator('[data-rule]').filter({ hasText: 'Published posts to the team' })
    await expect(listed.getByTestId('rule-what')).toHaveText('Published a document')
    await expect(listed.getByTestId('rule-facts')).toContainText('Only Blog post')
    await expect(listed.getByRole('switch', { name: 'Send “Published posts to the team”' })).toBeChecked()
    await expect(listed.getByTestId('rule-status')).toHaveCount(0)
    // A suggestion opens a new rule with its actions picked; closing it saves nothing.
    await page.getByTestId('rule-suggestions').getByRole('button', { name: /New form answers/ }).click()
    await expect(editor).toBeVisible()
    await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('New form answers')
    await page.keyboard.press('Escape')

    // The delivery log has the test and the demo rule's sent delivery.
    await page.getByTestId('settings-tab-log').click()
    await expect(settings.getByText(/Separe test: notifications to/).first()).toBeVisible()
    const sent = (await (await api.get(`${base}/notification-deliveries?status=sent&pageSize=200`)).json()).deliveries as { ruleName?: string | null; message: { title: string } }[]
    const seeded = sent.find((d) => d.ruleName === 'Published posts to the team')
    expect(seeded, 'the seed\'s delivery').toBeTruthy()
    await expect(settings.getByText(seeded!.message.title).first()).toBeVisible()
  } finally {
    if (channelId) await api.delete(`${base}/notification-channels/${channelId}`)
  }
})
