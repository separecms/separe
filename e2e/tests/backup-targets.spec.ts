// TES-442: the one backup target dialog (project Settings › Backups and Server admin › Services › Backups › Settings). Each
// type shows only its fields; credential inputs never take the browser's saved sign-in; plain FTP warns; the SFTP host
// key is confirmed in a dialog. The connection test is answered in the page (no SSH server in e2e), the rest is real.
import type { Locator, Page } from '@playwright/test'
import { test, expect, uid, studio } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

/** A form field by its label; required labels end with a " *" marker. */
const field = (scope: Locator, label: string) => scope.getByLabel(new RegExp(`^${label.replace(/[()]/g, '\\$&')}( \\*)?$`))

async function pickType(page: Page, label: string) {
  const form = page.getByTestId('target-form')
  await form.getByLabel('Target type').click()
  await page.getByRole('option', { name: label, exact: true }).click()
  return form
}

test('project targets: SFTP with the host key confirmation, FTP warns about plain FTP, no autofill', async ({ page }) => {
  const name = uid('box-').replace(/[^A-Za-z0-9-]/g, '').slice(0, 30)
  await page.goto(studio('/settings/data/backups'))
  await page.getByRole('button', { name: 'Add target' }).click()
  let form = await pickType(page, 'SFTP')
  await expect(form).toContainText('Hetzner Storage Box')
  for (const label of ['Host', 'Port', 'User', 'Password', 'Host key', 'Folder']) await expect(field(form, label)).toBeVisible()
  // Credentials: identifiers off, secrets new-password, password managers told to skip.
  await expect(field(form, 'User')).toHaveAttribute('autocomplete', 'off')
  await expect(field(form, 'Password')).toHaveAttribute('autocomplete', 'new-password')
  await expect(field(form, 'Password')).toHaveAttribute('data-1p-ignore', 'true')
  // Key sign-in swaps the password for a key.
  await form.getByLabel('Sign in with').click()
  await page.getByRole('option', { name: 'Private key' }).click()
  await expect(field(form, 'Private key')).toBeVisible()
  await expect(field(form, 'Password')).toHaveCount(0)
  await form.getByLabel('Sign in with').click()
  await page.getByRole('option', { name: 'Password' }).click()
  // FTP: plain FTP shows a warning.
  form = await pickType(page, 'FTP / FTPS')
  await expect(form.getByText('Not encrypted')).toHaveCount(0)
  await form.getByLabel('Encryption').click()
  await page.getByRole('option', { name: 'Plain FTP (insecure)' }).click()
  await expect(form.getByText(/sends the password and every backup unencrypted/)).toBeVisible()
  await expect(form.getByLabel('Accept a self-signed certificate')).toHaveCount(0)
  await noHorizontalScroll(page)
  // A real SFTP target (saving does not connect).
  form = await pickType(page, 'SFTP')
  await form.getByLabel('Name').fill(name)
  await field(form, 'Host').fill('u12345.your-storagebox.de')
  await field(form, 'Port').fill('23')
  await field(form, 'User').fill('u12345')
  await field(form, 'Password').fill('e2e-secret')
  await field(form, 'Folder').fill('backups/e2e')
  await form.getByRole('button', { name: 'Add target' }).click()
  await expect(form).toBeHidden()
  const card = page.getByTestId('backup-targets').locator('li').filter({ hasText: name })
  await expect(card).toContainText('sftp://u12345@u12345.your-storagebox.de:23/backups/e2e')
  // The first test shows the server's fingerprint; Trust saves the key and tests again.
  const hostKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBDiPrOunp8UJPLZqc6nLs4vnKkREtMOx0gLG2WRk1R+'
  let tests = 0
  await page.route('**/backup/targets/*/test', (route) => {
    tests++
    return route.fulfill({ json: tests === 1
      ? { ok: false, code: 'host_key_unconfirmed', message: 'Confirm the host key', hint: 'Compare', details: { host: 'u12345.your-storagebox.de', port: 23, keyType: 'ssh-ed25519', fingerprint: 'SHA256:Wxt/RMdlFjj13kGII5HcwJZ6kFf/pNxB54nteYdF5ic', hostKey } }
      : { ok: true, message: 'Write, read, list and delete succeeded' } })
  })
  await card.getByRole('button', { name: 'Test' }).click()
  const dialog = page.getByTestId('host-key-dialog')
  await expect(dialog.getByTestId('host-key-fingerprint')).toHaveText('SHA256:Wxt/RMdlFjj13kGII5HcwJZ6kFf/pNxB54nteYdF5ic')
  await expect(dialog).toContainText('ED25519')
  await noHorizontalScroll(page)
  await dialog.getByRole('button', { name: 'Trust this key' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(`${name}: connection OK`)).toBeVisible()
  expect(tests).toBe(2)
  // Saved for real: the edit form shows the pinned key, the password stays hidden.
  await card.getByRole('button', { name: `Edit ${name}` }).click()
  await expect(field(page.getByTestId('target-form'), 'Host key')).toHaveValue(hostKey)
  await expect(field(page.getByTestId('target-form'), 'Password')).toHaveValue('')
  await page.getByTestId('target-form').getByRole('button', { name: 'Cancel' }).click()
  await card.getByRole('button', { name: `Remove ${name}` }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove target' }).click()
  await expect(card).toHaveCount(0)
})

test('server targets: the same dialog, server kinds only', async ({ page }) => {
  await page.goto('/admin/instance/backups/settings')
  await page.getByRole('button', { name: 'Add target' }).click()
  const form = page.getByTestId('target-form')
  await form.getByLabel('Target type').click()
  for (const k of ['Local directory', 'S3-compatible', 'SFTP', 'FTP / FTPS', 'rclone (advanced)']) await expect(page.getByRole('option', { name: k, exact: true })).toBeVisible()
  for (const k of ['Separe instance', 'WebDAV', 'SMB (Windows share, NAS)']) await expect(page.getByRole('option', { name: k })).toHaveCount(0)
  await page.getByRole('option', { name: 'S3-compatible', exact: true }).click()
  await expect(form.getByLabel('Access key ID')).toHaveAttribute('autocomplete', 'off')
  await expect(form.getByLabel('Secret access key')).toHaveAttribute('autocomplete', 'new-password')
  await expect(form.getByText('Encrypt snapshots')).toHaveCount(0)
  await pickType(page, 'FTP / FTPS')
  for (const label of ['Host', 'Port', 'User', 'Password', 'Folder']) await expect(field(form, label)).toBeVisible()
  await noHorizontalScroll(page)
  await form.getByRole('button', { name: 'Cancel' }).click()
})
