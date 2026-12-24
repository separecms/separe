import { expect, studio, test } from '../support/fixtures.ts'

// TES-862: Help has two parts, the user manual first, and the account menu's Help opens the page about the open screen.
test('Help shows the user manual first and opens at the page of the open screen', async ({ page }) => {
  const help = async () => {
    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await page.getByRole('menuitem', { name: 'Help', exact: true }).click()
  }
  await page.goto(studio('/calendar'))
  await help()
  await expect(page).toHaveURL(/\/help\/manual\/schedule$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Schedule a post' })).toBeVisible()
  await help() // on Help itself: the home
  await expect(page).toHaveURL(/\/help$/)

  const nav = page.getByRole('navigation', { name: 'Documentation' })
  await expect(nav.getByRole('button').nth(1)).toHaveText('Using the Studio') // after the search button
  await expect(nav.getByRole('group', { name: 'Developers and self-hosting' }).getByRole('button', { name: 'Getting started' })).toBeVisible()

  await page.getByTestId('help-start-here').getByRole('link', { name: /^Create and edit content/ }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'Create and edit content' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Create and edit content' })).toHaveAttribute('aria-current', 'page')
  await expect.poll(() => page.locator('#help-top img').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)

  await page.goto(studio('/trash'))
  await help()
  await expect(page).toHaveURL(/\/help\/manual\/trash$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Get something back from the Trash' })).toBeVisible()
})
