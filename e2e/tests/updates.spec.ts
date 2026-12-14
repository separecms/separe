// TES-355: Server admin › Updates (desktop and 375 px). The seeded server's update source is the mock on the preview site
// (support/update-source.ts): two newer releases, one with a security fix. The page shows them
// with the steps for this installation; the badge marks Admin. The other states (off, no update source, up to date,
// an error, loading) are intercepted with page.route. Nothing reaches npm or GitHub.
import { test, expect } from '../support/fixtures.ts'
import { updateVersions } from '../support/update-source.ts'

const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const v = updateVersions()

test('Server admin › Updates: newer releases, the security flag, highlights, the upgrade steps and Check now', async ({ page, api }, info) => {
  const r = await (await api.get('/v1/instance/updates')).json()
  expect(r.latest).toBe(v.minor)
  await page.goto('/admin/instance/updates')
  await expect(page.getByRole('heading', { name: 'Updates', exact: true, level: 1 })).toBeVisible()
  const alert = page.getByTestId('update-available')
  await expect(alert).toContainText(`Separe ${v.minor} is available`)
  await expect(alert.getByTestId('flag-security')).toBeVisible()
  await expect(alert.getByTestId('flag-breaking')).toHaveCount(0)
  const rows = page.getByTestId('update-version')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toHaveAttribute('data-version', v.minor)
  await expect(rows.first()).toContainText('Security: Session cookies')
  await expect(rows.first().getByRole('link', { name: /Release notes/ })).toHaveAttribute('href', `https://github.com/separecms/separe/releases/tag/v${v.minor}`)
  await expect(rows.nth(1)).toContainText('Uploads')
  // The steps for this installation (the e2e server runs from a git checkout).
  const steps = page.locator('pre').filter({ hasText: `v${v.minor}` })
  await expect(steps).toBeVisible()
  await expect(page.getByText('The Studio does not upgrade the server')).toBeVisible()
  // The quiet badge: on Updates in the Server admin sidebar, and "Update available" on Server admin in the account menu
  // (desktop), or both in the navigation sheet (phones).
  if (info.project.name === 'desktop') {
    await expect(page.getByTestId('admin-sidebar').getByTestId('updates-dot')).toBeVisible()
    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await expect(page.getByTestId('account-server-admin')).toContainText('Update available')
    await page.keyboard.press('Escape')
  } else {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await expect(page.getByRole('dialog').getByTestId('sheet-server-admin')).toBeVisible()
    await expect(page.getByRole('dialog').getByTestId('updates-dot')).toBeVisible()
    await page.keyboard.press('Escape')
  }
  await noOverflow(page)
  // Check now: a fresh check, or (within a minute of the last one) a rate-limit notice; the list stays.
  await page.getByTestId('updates-check-now').click()
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible()
  await expect(rows.first()).toBeVisible()
})

// TES-775: a Docker server by the install script, with the host command and without it (intercepted: the e2e server is a
// checkout, not a container).
test('Server admin › Updates: an install by the script shows sudo separe-server upgrade, or the curl line until the host command exists', async ({ page }) => {
  const r = { enabled: true, status: 'ok', current: v.current, source: 'x', reason: null, message: 'x', checkedAt: new Date().toISOString(), nextCheckAt: null, latest: v.minor, updateAvailable: true, versions: [], summary: { security: false, highlights: [] }, notes: 'none', currentDeprecated: null, releaseNotesUrl: null }
  let install: Record<string, unknown> = { method: 'docker', dir: '/srv/separe', installer: 'server', hostCommand: 'separe-server', steps: [`sudo separe-server upgrade --version v${v.minor}`, 'sudo separe-server doctor'] }
  await page.route((u) => u.pathname === '/v1/instance/updates', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...r, install }) }))
  await page.goto('/admin/instance/updates')
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'How to upgrade' }) })
  await expect(card).toContainText('Host command: sudo separe-server upgrade runs the install script for this server')
  await expect(card.locator('pre')).toContainText(`sudo separe-server upgrade --version v${v.minor}`)
  await expect(card).toContainText('On the server (/srv/separe)')
  await expect(page.getByTestId('updates-host-command')).toHaveCount(0)
  await expect(page.getByTestId('updates-install-folder')).toHaveCount(0)
  await expect(card.getByRole('link', { name: 'Upgrading guide' })).toHaveAttribute('href', /install-script#upgrade$/)
  await noOverflow(page)
  // Without the host command (yet): the script's curl line, and what installs the command.
  install = { method: 'docker', dir: null, installer: 'server', hostCommand: null, steps: [`curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --version v${v.minor}`, 'cd <your install folder> && sudo docker compose exec separe separe-server doctor'] }
  await page.reload()
  await expect(card.locator('pre')).toContainText('curl -fsSL https://separe.dev/install.sh')
  await expect(page.getByTestId('updates-host-command')).toContainText('installs the host command separe-server')
  await expect(page.getByTestId('updates-install-folder')).toContainText('/opt/separe')
  await noOverflow(page)
})

test('Server admin › Updates: off, no update source, up to date, error and loading states', async ({ page }) => {
  const base = { enabled: true, current: v.current, source: 'x', reason: null, checkedAt: new Date().toISOString(), nextCheckAt: null, latest: null, updateAvailable: false, versions: [], summary: null, notes: 'none', currentDeprecated: null, releaseNotesUrl: null, install: { method: 'npm', dir: '/opt/separe', steps: [] } }
  let reply: { status: number; body: unknown; delay?: number } = { status: 200, body: { ...base, enabled: false, status: 'off', message: 'The update check is off (SEPARE_UPDATE_CHECK=0).', checkedAt: null } }
  await page.route((u) => u.pathname === '/v1/instance/updates', async (route) => {
    if (reply.delay) await new Promise((r) => setTimeout(r, reply.delay))
    await route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body) })
  })
  const open = async () => { await page.goto('/admin/instance/updates'); await expect(page.getByRole('heading', { name: 'Updates', exact: true, level: 1 })).toBeVisible() }

  await open()
  await expect(page.getByText('Update checks are off')).toBeVisible()
  await expect(page.getByTestId('updates-check-now')).toHaveCount(0)
  await expect(page.getByTestId('updates-dot')).toHaveCount(0)

  reply = { status: 200, body: { ...base, status: 'unavailable', reason: 'not_found', message: 'No update source: the package is not on the registry (yet).' } }
  await open()
  await expect(page.getByText('No update source', { exact: true })).toBeVisible()
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0) // quiet: no error banner

  reply = { status: 200, body: { ...base, status: 'ok', latest: v.current, message: `Separe ${v.current} is the latest version.` } }
  await open()
  await expect(page.getByText(`Separe ${v.current} is up to date`)).toBeVisible()

  // TES-472: before the first release on the registry, and on a server ahead of it, the page says so.
  reply = { status: 200, body: { ...base, status: 'ok', latest: null, message: 'No Separe release is on the registry yet, so there is nothing to compare this server with.' } }
  await open()
  await expect(page.getByText('No release to compare with yet')).toBeVisible()
  await expect(page.getByText(/is up to date/)).toHaveCount(0)
  reply = { status: 200, body: { ...base, status: 'ok', latest: '0.0.1', message: `This server runs ${v.current}, newer than the latest release 0.0.1.` } }
  await open()
  await expect(page.getByText(`Separe ${v.current} is newer than the latest release`)).toBeVisible()

  reply = { status: 500, body: { error: { code: 'internal', message: 'Something broke' } } }
  await open()
  await expect(page.locator('main').getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()

  reply = { status: 200, body: { ...base, status: 'ok', latest: v.current, message: 'x' }, delay: 1500 }
  await page.goto('/admin/instance/updates')
  await expect(page.getByTestId('updates-loading')).toBeVisible()
  await expect(page.getByText(`Separe ${v.current} is up to date`)).toBeVisible()
  await noOverflow(page)
})
