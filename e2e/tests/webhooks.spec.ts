// Settings › API › Webhooks: create a webhook (with a filter), send a test, edit it (URL, release events, headers), read the
// delivery log with the receiver's answer, disable it and delete it. A receiver in the test answers 500 "nope" on /fail and 200 on /ok.
// Runs on desktop and at 375 px.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, createDoc, studio, uid, PID } from '../support/fixtures.ts'

let receiver: Server
let base = ''
const got: { path: string; headers: IncomingHttpHeaders }[] = []
test.beforeAll(async () => {
  receiver = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      got.push({ path: req.url ?? '', headers: req.headers })
      if (req.url?.startsWith('/fail')) res.writeHead(500).end('nope')
      else res.writeHead(200).end('ok')
    })
  })
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`
})
test.afterAll(() => { receiver?.close() })

test('webhooks: create, test, edit, deliveries with the receiver\'s answer, delete', async ({ page, api }) => {
  const name = uid('Hook ')
  const tag = uid('')
  await page.goto(studio('/settings/api/webhooks'))
  await page.getByRole('button', { name: 'New webhook' }).click()
  const dialog = page.getByRole('dialog', { name: 'New webhook' })
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('URL', { exact: true }).fill(`${base}/fail/${tag}`)
  await dialog.getByLabel(/^Headers/).fill('X-Test: one')
  await dialog.getByLabel(/^Filter/).fill('_type == "author"') // the author published below still matches
  await dialog.getByRole('button', { name: 'Create webhook' }).click()
  // TES-242: the signing secret is shown once, then only its last four characters.
  const created = page.getByRole('dialog', { name: 'Webhook created' })
  await expect(created).toContainText('Copy it now, it is not shown again')
  const secret = await created.getByTestId('webhook-secret-value').inputValue()
  expect(secret.length).toBeGreaterThan(20)
  await created.getByRole('button', { name: 'Done' }).click()
  await expect(created).toBeHidden()

  const card = page.getByTestId('webhook-card').filter({ hasText: name })
  await expect(card).toBeVisible()
  await expect(card.getByText('1 header')).toBeVisible()
  await expect(card).toContainText(secret.slice(-4))
  await expect(card).not.toContainText(secret)
  await expect(card).toContainText('filter: _type == "author"')
  const hooks = async () => (await (await api.get(`/v1/projects/${PID}/hooks`)).json()).hooks as { name: string; enabled: boolean }[]
  await expect.poll(async () => (await hooks()).find((h) => h.name === name)?.enabled).toBe(true)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)

  // Disable: the card says so and the server stops delivering; then Delete with the in-app confirmation (with the
  // dialogs and the card above, what integrations.spec.ts checked at 375 px).
  async function disableAndDelete() {
    await card.getByRole('switch', { name: 'Disable webhook' }).click()
    await expect(card.getByText('Disabled', { exact: true })).toBeVisible()
    await expect.poll(async () => (await hooks()).find((h) => h.name === name)?.enabled).toBe(false)
    await card.getByRole('button', { name: 'Delete webhook' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete webhook' }).click()
    await expect(card).toHaveCount(0)
    await expect.poll(async () => (await hooks()).some((h) => h.name === name)).toBe(false)
  }
  // At 375 px the rest (tests, deliveries, edits) is the same flow as on a desktop, and its toasts stay over the card
  // on a touch screen: the phone run stops here.
  if (test.info().project.name === 'mobile') { await disableAndDelete(); return }

  // A failing receiver: the test says so.
  await card.getByRole('button', { name: 'Send test' }).click()
  await expect(page.getByText('Test delivery failed')).toBeVisible()
  expect(got.some((r) => r.path === `/fail/${tag}` && r.headers['x-test'] === 'one')).toBe(true)

  // The toasts sit over the card's buttons on a desktop; let them go first.
  await page.mouse.move(0, 0) // a pointer over the toasts keeps them open (Sonner pauses them on hover)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 })
  // A published document is delivered; the failed attempt shows the receiver's answer in the log.
  await createDoc(api, 'author', { name: uid('Webhook author ') }, { publish: true })
  await card.getByRole('button', { name: 'Deliveries' }).click()
  const log = card.getByRole('table', { name: `Deliveries of ${name}` })
  await expect(async () => {
    await card.getByRole('button', { name: 'Refresh' }).click()
    await expect(log.getByText('nope').first()).toBeVisible({ timeout: 1000 }) // other specs publish into the same dataset meanwhile
  }).toPass({ timeout: 20_000 })
  await expect(log.getByText(/pending · 500/).first()).toBeVisible()

  // Edit: a working URL, a release event and another header; the dataset cannot change.
  await card.getByRole('button', { name: 'Edit webhook' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit webhook' })
  await expect(edit.getByLabel('Name', { exact: true })).toHaveValue(name)
  await expect(edit.getByRole('combobox', { name: 'Dataset' })).toBeDisabled()
  await edit.getByLabel('URL', { exact: true }).fill(`${base}/ok/${tag}`)
  await edit.getByRole('checkbox', { name: 'Release published' }).check()
  await edit.getByRole('checkbox', { name: 'Media file replaced' }).check() // TES-544: media events
  // TES-450: saved header values are write-only: the name is listed, the value never comes back.
  await expect(edit.getByTestId('webhook-saved-headers')).toContainText('X-Test')
  await expect(edit.getByText('one', { exact: true })).toHaveCount(0)
  await edit.getByLabel(/^Add or replace headers/).fill('X-Test: two\nX-Other: three')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Webhook saved')).toBeVisible()
  await expect(card.getByText(`${base}/ok/${tag}`)).toBeVisible()
  await expect(card.getByText('Release published')).toBeVisible()
  await expect(card.getByText('Media file replaced')).toBeVisible()
  await expect(card.getByText('2 headers')).toBeVisible()
  await card.getByRole('button', { name: 'Send test' }).click()
  await expect(page.getByText('Test delivered — HTTP 200')).toBeVisible()
  expect(got.some((r) => r.path === `/ok/${tag}` && r.headers['x-test'] === 'two' && r.headers['x-other'] === 'three')).toBe(true)

  // A header line without a name is caught before saving.
  await card.getByRole('button', { name: 'Edit webhook' }).click()
  await edit.getByLabel(/^Add or replace headers/).fill('no colon here')
  await expect(edit.getByText('Line 1: write "Name: value"')).toBeVisible()
  await expect(edit.getByRole('button', { name: 'Save' })).toBeDisabled()
  await edit.getByRole('button', { name: 'Cancel' }).click()

  // Removing one saved header keeps the other.
  await card.getByRole('button', { name: 'Edit webhook' }).click()
  await edit.getByRole('button', { name: 'Remove header X-Other' }).click()
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Webhook saved').first()).toBeVisible()
  await expect(card.getByText('1 header')).toBeVisible()

  await page.mouse.move(0, 0) // a pointer over the toasts keeps them open (Sonner pauses them on hover)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 })
  await disableAndDelete()
})

// C4 (TES-517): deploy hooks are webhooks. A preset fills in the name, the deploy events and a 30 second wait; the
// server checks the provider's URL. GitHub dispatch asks for the repository and a token instead of a URL.
test('webhooks: a deploy hook from a preset waits for more changes', async ({ page, api }) => {
  const name = uid('Deploy ')
  await page.goto(studio('/settings/api/webhooks'))
  await page.getByRole('button', { name: 'New webhook' }).click()
  const dialog = page.getByRole('dialog', { name: 'New webhook' })
  await dialog.getByTestId('webhook-preset').click()
  await page.getByRole('option', { name: 'GitHub Actions deploy hook' }).click()
  await expect(dialog.getByLabel('Repository')).toBeVisible()
  await expect(dialog.getByLabel('GitHub token')).toHaveAttribute('type', 'password')
  await expect(dialog.getByLabel('URL', { exact: true })).toHaveCount(0)
  await dialog.getByTestId('webhook-preset').click()
  await page.getByRole('option', { name: 'Vercel deploy hook' }).click()
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Vercel')
  await expect(dialog.getByLabel(/^Wait for more changes/)).toHaveValue('30')
  await expect(dialog.getByRole('checkbox', { name: 'Published', exact: true })).toBeChecked()
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  // A URL of another provider is refused with the reason.
  await dialog.getByLabel('URL', { exact: true }).fill('https://api.netlify.com/build_hooks/abc')
  await dialog.getByRole('button', { name: 'Create webhook' }).click()
  await expect(page.getByText(/api\.vercel\.com\//).first()).toBeVisible()
  await dialog.getByLabel('URL', { exact: true }).fill('https://api.vercel.com/v1/integrations/deploy/prj_e2e/abc')
  await dialog.getByRole('button', { name: 'Create webhook' }).click()
  await page.getByRole('dialog', { name: 'Webhook created' }).getByRole('button', { name: 'Done' }).click()
  const card = page.getByTestId('webhook-card').filter({ hasText: name })
  await expect(card.getByText('waits 30 s')).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
  // Clean up through the API (the demo project is shared).
  const hooks = (await (await api.get(`/v1/projects/${PID}/hooks`)).json()).hooks as { id: string; name: string }[]
  const mine = hooks.find((h) => h.name === name)
  if (mine) await api.delete(`/v1/projects/${PID}/hooks/${mine.id}`)
})
