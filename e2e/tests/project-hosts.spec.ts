// TES-417 (0.44): project hosts in the Studio. Settings › API › API address shows the site address URL, and with a base
// domain the project host and the client options. Server admin › Site address › Project hosts: check (wildcard DNS; *.localhost
// needs none), save, turn off. The desktop run changes the setting (and turns it off again); the 375 px run checks the
// two screens without horizontal scroll and changes nothing, so the two never race on the instance setting.
import { test, expect, studio, PID, seeded } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noHorizontalScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll').toBe(true)
const port = new URL(seeded.url).port

test('API address and Server admin › Site address › Project hosts: turn on, see the project host, turn off', async ({ page, api }, info) => {
  test.skip(info.project.name === 'mobile', 'the 375 px run is the layout check below')
  const password = seeded.admin!.password // changes from a session ask for it (site address guard)
  expect((await api.put('/v1/instance/site-address/base-domain', { data: { baseDomain: null, currentPassword: password } })).ok()).toBe(true)
  try {
    // Off: the API address on the site address only.
    await page.goto(studio('/settings/api/tokens'))
    const card = page.getByTestId('api-address')
    await expect(card).toBeVisible()
    await expect(page.getByTestId('api-url')).toHaveText(`${seeded.url}/p/${PID}/v1`)
    await expect(page.getByTestId('api-host')).toHaveCount(0)
    await expect(card).toContainText('Project hosts')

    // Server admin › Site address: check, then save the base domain.
    await page.goto('/admin/instance/site')
    const hosts = page.getByTestId('project-hosts')
    await expect(hosts).toBeVisible()
    await expect(page.getByTestId('project-hosts-domain')).toContainText('None')
    await page.getByLabel('Base domain').fill('api.localhost')
    await page.getByTestId('project-hosts-check').click()
    await expect(page.getByTestId('project-hosts-result')).toHaveAttribute('data-ok', 'true')
    await page.getByTestId('project-hosts-save').click()
    const reauth = page.getByTestId('reauth-dialog')
    await expect(reauth).toContainText('Turn project hosts on at api.localhost?')
    await reauth.getByLabel('Your password').fill(password)
    await page.getByTestId('reauth-confirm').click()
    await expect(page.getByTestId('project-hosts-domain')).toHaveText('api.localhost')
    await expect(page.getByTestId('project-hosts-pattern')).toHaveText(`http://<projectId>.api.localhost:${port}/v1`)
    await page.screenshot({ path: info.outputPath('project-hosts-on.png'), fullPage: true })

    // The project's API settings show its host and the client options.
    await page.goto(studio('/settings/api/tokens'))
    await expect(page.getByTestId('api-host')).toHaveText(`http://${PID}.api.localhost:${port}/v1`)
    await expect(page.getByTestId('api-url')).toHaveText(`${seeded.url}/p/${PID}/v1`)
    await expect(page.getByTestId('api-address')).toContainText('useProjectHostname: true')
    await page.screenshot({ path: info.outputPath('api-address.png'), fullPage: true })

    // Turn off (confirmed with the password).
    await page.goto('/admin/instance/site')
    await page.getByTestId('project-hosts-off').click()
    await expect(reauth).toContainText('stop working')
    await reauth.getByLabel('Your password').fill(password)
    await reauth.getByRole('button', { name: 'Turn off' }).click()
    await expect(page.getByTestId('project-hosts-domain')).toContainText('None')
  } finally {
    await api.put('/v1/instance/site-address/base-domain', { data: { baseDomain: null, currentPassword: password } })
  }
})

test('375 px: the API address and the project hosts card fit', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'layout check at phone width')
  await page.goto(studio('/settings/api/tokens'))
  await expect(page.getByTestId('api-address')).toBeVisible()
  await noHorizontalScroll(page)
  await page.goto('/admin/instance/site')
  await expect(page.getByTestId('project-hosts')).toBeVisible()
  await page.getByLabel('Base domain').fill('api.example-with-a-long-name.com')
  await noHorizontalScroll(page)
  await page.screenshot({ path: info.outputPath('project-hosts-375.png'), fullPage: true })
})
