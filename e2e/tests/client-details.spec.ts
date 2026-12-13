// TES-700: the client details module (on in the demo). A visitor's submission shows the browser and system and the
// screen size in Submissions; Settings › Client details saves a shorter retention; Server admin › Client details is
// there; turned off for the project or the organization, the section keeps the IP address alone (TES-838) and the
// route refuses the module's other keys with 404 module_disabled. At desktop width, without horizontal scroll.
import type { Page } from '@playwright/test'
import { test, expect, uid, seeded, PID, studio, isPhoneWidth } from '../support/fixtures.ts'

const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('client details: a submission shows the visitor\'s browser and screen; the project settings save; off hides them', async ({ page, api, playwright }) => {
  const name = uid('Phone visitor ')
  // The website's server action: the write-only token forwards the visitor's address and browser (a fresh address
  // each run, so the form's per-visitor rate limit never trips).
  const visitor = `198.51.100.${1 + Math.floor(Math.random() * 250)}`
  const server = await playwright.request.newContext({ extraHTTPHeaders: { authorization: `Bearer ${seeded.tokens!.forms}`, 'x-separe-client-ip': visitor, 'x-separe-client-user-agent': SAFARI_IPHONE } })
  const res = await server.post(`${seeded.url}/p/${PID}/v1/forms/production/contact`, {
    data: { _formTitle: 'Get in touch', _screen: '390x844', name, email: 'phone.visitor@example.com', message: `Hello from ${name}`, consent: true },
  })
  expect(res.status(), await res.text()).toBe(201)
  const id = (await res.json()).id as string
  // A screen size that is not one is refused, whatever the module says.
  const bad = await server.post(`${seeded.url}/p/${PID}/v1/forms/production/contact`, { data: { _screen: 'big', name, email: 'x@example.com', message: 'x', consent: true } })
  expect(bad.status()).toBe(422)
  expect((await bad.json()).error.code).toBe('invalid_screen')
  await server.dispose()

  // Submissions: the client details of the visitor.
  await page.goto(studio(`/submissions/contact/${id}`))
  await expect(page.getByText(`Hello from ${name}`).first()).toBeVisible()
  await expect(page.getByText('Browser and system')).toBeVisible()
  await expect(page.getByText('Safari on iOS (phone)')).toBeVisible()
  await expect(page.getByText('390 × 844')).toBeVisible()
  await expect(page.getByText('198.51.100.0')).toBeVisible() // truncated, never the full address
  await noOverflow(page)

  // Settings › Client details: a shorter retention than the server's.
  const base = `/v1/projects/${PID}`
  try {
    await page.goto(studio('/settings'))
    if (isPhoneWidth(page)) {
      await page.getByTestId('settings-section-picker').click()
      await page.getByRole('option', { name: 'Client details' }).click()
    } else await page.getByTestId('settings-nav-client-details').click()
    await expect(page.getByRole('heading', { name: 'Client details', exact: true })).toBeVisible()
    await expect(page.getByTestId('client-details-settings')).toBeVisible()
    await noOverflow(page)
    // TES-823: the IP policy is chosen here (it also decides the activity and request logs); the days are on Data retention.
    await page.getByTestId('cd-ip-hashed').click()
    await page.getByTestId('client-details-save').click()
    await expect(page.getByText('Client details settings saved')).toBeVisible()
    await expect.poll(async () => (await (await api.get(`${base}/client-details`)).json()).effective.ip).toBe('hashed')
    const kept = page.getByTestId('client-details-settings').getByTestId('kept-for')
    await expect(kept).toContainText('90 days')
    await kept.getByRole('link', { name: 'Change in Data retention' }).click()
    await expect(page.locator('[data-testid="retention-row"][data-id="clientDetails"]')).toBeVisible()
  } finally {
    expect((await api.patch(`${base}/client-details`, { data: { ip: null } })).status()).toBe(200)
  }

  // Server admin › Client details.
  await page.goto('/admin/instance/client-details')
  await expect(page.getByRole('heading', { name: 'Client details', exact: true })).toBeVisible()
  await expect(page.getByTestId('cd-ip-truncated')).toBeVisible()
  await expect(page.getByTestId('cd-ip-none')).toBeVisible()
  // More than ten years is refused with the limit.
  await page.getByTestId('cd-days').fill('5000')
  await expect(page.getByText(/A whole number from 1 to \d+/)).toBeVisible()
  await expect(page.getByTestId('client-details-save')).toBeDisabled()
  await noOverflow(page)

  // TES-838: off for the project, Settings › Client details keeps the IP address alone (every log follows it), with a
  // line and a link to turn the module on; the route answers with module.enabled false and refuses the other keys.
  try {
    expect((await api.patch(`${base}/modules`, { data: { modules: { client_details: false } } })).status()).toBe(200)
    const off = await api.get(`${base}/client-details`)
    expect(off.status()).toBe(200)
    expect((await off.json()).module.enabled).toBe(false)
    const refused = await api.patch(`${base}/client-details`, { data: { forms: false } })
    expect(refused.status()).toBe(404)
    expect((await refused.json()).error.code).toBe('module_disabled')
    await page.goto(studio('/settings/client-details'))
    const form = page.getByTestId('client-details-settings')
    await expect(form).toHaveAttribute('data-module', 'off')
    await expect(page.getByTestId('client-details-module-off')).toContainText('recorded only while the Client details module is on')
    await expect(page.getByTestId('client-details-module-link')).toHaveAttribute('href', /settings\/plugins$/)
    await expect(page.getByTestId('cd-forms')).toHaveCount(0)
    await expect(page.getByTestId('kept-for')).toHaveCount(0)
    await expect(page.getByTestId('cd-ip-hashed-hint')).toContainText('new hash each day')
    await page.getByTestId('cd-ip-none').click()
    await page.getByTestId('client-details-save').click()
    await expect(page.getByText('Client details settings saved')).toBeVisible()
    await expect.poll(async () => (await (await api.get(`${base}/activity/settings`)).json()).ip?.mode).toBe('none')
    await noOverflow(page)
  } finally {
    expect((await api.patch(`${base}/client-details`, { data: { ip: null } })).status()).toBe(200)
    expect((await api.patch(`${base}/modules`, { data: { modules: { client_details: null } } })).status()).toBe(200)
  }

  // The same for an organization that turns the module off.
  const oid = (await (await api.get(base)).json()).project.organizationId as string
  try {
    expect((await api.patch(`/v1/organizations/${oid}/modules`, { data: { modules: { client_details: false } } })).status()).toBe(200)
    await page.goto(`/admin/organizations/${oid}/settings/client-details`)
    await expect(page.getByTestId('client-details-settings')).toHaveAttribute('data-module', 'off')
    await expect(page.getByTestId('client-details-module-link')).toHaveAttribute('href', /settings\/modules$/)
    await expect(page.getByTestId('cd-ip-truncated')).toBeVisible()
    await expect(page.getByTestId('cd-days')).toHaveCount(0)
  } finally {
    expect((await api.patch(`/v1/organizations/${oid}/modules`, { data: { modules: { client_details: null } } })).status()).toBe(200)
  }
})
