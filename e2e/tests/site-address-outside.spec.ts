// TES-399 (0.79): Server admin › Site address › Check from outside. The desktop run sets the probe URL to a local mock probe
// (nothing leaves the machine), runs the check for a new address from the change form (IPv4 blocked by a firewall,
// no AAAA record), changes the probe with the step-up confirmation and turns it off. The 375 px run changes no
// setting (the two runs share the instance): it answers the Studio's requests itself and checks the layout.
// The seeded server pins its address with SEPARE_PUBLIC_URL (locked), so both runs show the page as unlocked to reach
// the change form; Check from outside itself is allowed either way.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import { test, expect, seeded } from '../support/fixtures.ts'

const noHorizontalScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll').toBe(true)

/** The GET of the site address as the server answers it, shown unlocked (and with `probe` when given). */
async function unlocked(page: Page, probe?: Record<string, unknown>) {
  await page.route('**/v1/instance/site-address', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, locked: false, lockHint: null, source: 'stored', ...(probe ? { reachProbe: probe } : {}) } })
  })
}

const RESULTS = [
  { family: 4, status: null, tokenMatched: false, error: 'timeout', ms: 5001 },
  { family: 6, status: null, tokenMatched: false, error: 'no_address', ms: 3 },
]

test('Check from outside: a new address through a local probe, then the probe setting with the step-up confirmation', async ({ page, api }, info) => {
  test.skip(info.project.name === 'mobile', 'the 375 px run is the layout check below')
  const password = seeded.admin!.password
  const seen: { host?: string; token?: string }[] = []
  const probe: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      try { seen.push(JSON.parse(raw)) } catch { seen.push({}) }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ results: RESULTS }))
    })
  })
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
  const probeUrl = `http://127.0.0.1:${(probe.address() as AddressInfo).port}/api/reach`
  try {
    expect((await api.put('/v1/instance/site-address/reach-probe', { data: { url: probeUrl, currentPassword: password } })).ok()).toBe(true)
    await unlocked(page)
    await page.goto('/admin/instance/site')
    const card = page.locator('#check-outside')
    await expect(card).toContainText('Check from outside')
    await expect(page.getByTestId('reach-probe-url')).toHaveText(probeUrl)
    // The current address is local here: nobody outside can reach it.
    const current = card.getByTestId('outside-check')
    await expect(current.getByTestId('outside-check-button')).toBeDisabled()
    await expect(current.getByTestId('outside-check-note')).toContainText('Available once the address is public')

    // A new address, checked from outside before anything changes.
    await page.getByTestId('site-change-toggle').click()
    await page.getByLabel('New address').fill('cms.example.net')
    const form = page.getByTestId('site-change-form')
    await form.getByTestId('outside-check-button').click()
    const results = form.getByTestId('outside-results')
    await expect(results).toHaveAttribute('data-ok', 'false')
    await expect(results.getByTestId('outside-row-4')).toHaveAttribute('data-state', 'failed')
    await expect(results.getByTestId('outside-row-4')).toContainText('Port 80 does not answer over IPv4')
    await expect(results.getByTestId('outside-row-4')).toContainText('cloud firewall')
    await expect(results.getByTestId('outside-row-6')).toHaveAttribute('data-state', 'skipped')
    await expect(results.getByTestId('outside-row-6')).toContainText('No AAAA record')
    expect(seen.at(-1)?.host).toBe('cms.example.net')
    expect(seen.at(-1)?.token).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    await page.screenshot({ path: info.outputPath('outside-check.png'), fullPage: true })

    // Change the probe: Save asks for the step-up confirmation.
    await page.getByTestId('reach-probe-edit').click()
    await page.getByLabel('Probe URL').fill(`${probeUrl}/v2`)
    await page.getByTestId('reach-probe-save').click()
    const reauth = page.getByTestId('reauth-dialog')
    await expect(reauth).toContainText('Use this probe?')
    await reauth.getByLabel('Your password').fill(password)
    await page.getByTestId('reauth-confirm').click()
    await expect(page.getByTestId('reach-probe-url')).toHaveText(`${probeUrl}/v2`)

    // Turn it off: the button says why it cannot run.
    await page.getByTestId('reach-probe-edit').click()
    await page.getByTestId('reach-probe-off').click()
    await expect(reauth).toContainText('Turn Check from outside off?')
    await reauth.getByLabel('Your password').fill(password)
    await reauth.getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByTestId('reach-probe-url')).toHaveText('Off')
    // The answer of the change is the real view again (locked here), so the card's button is the one left.
    await expect(current.getByTestId('outside-check-button')).toBeDisabled()
    await expect(current.getByTestId('outside-check-note')).toContainText('Off: no probe is set')
  } finally {
    await api.put('/v1/instance/site-address/reach-probe', { data: { url: 'default', currentPassword: password } })
    probe.close()
  }
})

test('Being a probe for other servers shows only while it is on, with Turn off (TES-971)', async ({ page, api }, info) => {
  test.skip(info.project.name === 'mobile', 'the two runs share the instance setting')
  const set = (enabled: boolean) => api.put('/v1/instance/site-address/serve-probe', { data: { enabled } })
  const before = (await (await api.get('/v1/instance/site-address')).json()).serveProbe.enabled as boolean
  try {
    expect((await set(true)).ok()).toBe(true)
    await page.goto('/admin/instance/site')
    await page.getByTestId('reach-probe-serve-off').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByTestId('reach-probe-serve')).toHaveCount(0)
    await expect(page.locator('#check-outside')).toBeVisible()
    expect((await (await api.get('/v1/instance/site-address')).json()).serveProbe.enabled).toBe(false)
  } finally { await set(before) }
})

test('375 px: Check from outside fits, with its results', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'layout check at phone width')
  // No setting changes here: the Studio's two requests are answered in the browser.
  await unlocked(page, { url: 'https://probe.example-with-a-long-name.net/api/reach', enabled: true, source: 'stored', defaultUrl: 'https://separe.dev/api/reach', updatedAt: null, updatedBy: null })
  await page.route('**/v1/instance/site-address/check-outside', (route) => route.fulfill({ json: {
    url: 'https://cms.a-rather-long-domain-name-for-a-phone.example.net', host: 'cms.a-rather-long-domain-name-for-a-phone.example.net', probe: 'https://probe.example-with-a-long-name.net/api/reach', ok: false, checkedAt: new Date().toISOString(),
    message: 'cms.a-rather-long-domain-name-for-a-phone.example.net does not reach this server from outside over IPv4',
    results: [
      { ...RESULTS[0], ok: false, title: 'Port 80 does not answer over IPv4', hint: 'A firewall in front of the server probably drops it. Open TCP ports 80 and 443 in the provider\'s cloud firewall (security group) as well as on the server (ufw allow 80,443/tcp)' },
      { ...RESULTS[1], ok: null, title: 'No AAAA record: IPv6 not tested', hint: null },
    ],
  } }))
  await page.goto('/admin/instance/site')
  await expect(page.locator('#check-outside')).toBeVisible()
  await page.getByTestId('site-change-toggle').click()
  await page.getByLabel('New address').fill('cms.a-rather-long-domain-name-for-a-phone.example.net')
  const form = page.getByTestId('site-change-form')
  await form.getByTestId('outside-check-button').click()
  await expect(form.getByTestId('outside-row-4')).toContainText('Port 80 does not answer')
  await noHorizontalScroll(page)
  await page.getByTestId('reach-probe-edit').click()
  await expect(page.getByLabel('Probe URL')).toBeVisible()
  await noHorizontalScroll(page)
  await page.screenshot({ path: info.outputPath('outside-check-375.png'), fullPage: true })
})
