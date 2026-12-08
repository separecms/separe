// TES-237: the Field showcase types the other field specs do not cover (message, range, time, date/datetime with
// displayFormat, widths and fieldsets, user, geopoint, rich text, a named object type, object row/table layouts, maxSize), on the
// desktop and the 375 px mobile project.
import type { Page } from '@playwright/test'
import { test, expect } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

const isMobile = () => test.info().project.name === 'mobile'
const top = async (page: Page, path: string) => (await page.locator(`[data-path="${path}"]`).first().boundingBox())!.y
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('basics: message, range, widths, fieldsets, date and datetime displayFormat, time', async ({ page, api }) => {
  // Widths apply from a 40rem editor; next to the desk lists that needs a wide window (emulated viewport, not the OS window).
  if (!isMobile()) await page.setViewportSize({ width: 1920, height: 1000 })
  const id = await openShowcase(page, api, 'Basics', { eventDate: '2026-12-03', startsAt: '2026-12-03T08:00:00Z' })
  const values = draft(api, id, '{rating, eventDate, opensAt}')

  // message: a callout with rendered Markdown, no input.
  const note = page.getByRole('note', { name: 'About this type' })
  await expect(note).toBeVisible()
  await expect(note.locator('strong')).toHaveText('category')

  // range: the number box and the slider (keyboard) edit the same value.
  await page.getByRole('spinbutton', { name: 'Rating value' }).fill('7')
  await poll(async () => (await values()).rating).toBe(7)
  const slider = page.getByRole('slider', { name: 'Rating' })
  await slider.focus()
  await slider.press('ArrowRight')
  await poll(async () => (await values()).rating).toBe(8)

  // widths: price (1/3) and rating (2/3) share a row on desktop and stack on a phone.
  const same = Math.abs((await top(page, 'price')) - (await top(page, 'rating'))) < 4
  expect(same).toBe(!isMobile())

  // fieldsets: "Contact" is open with two columns; "Date and time" starts collapsed.
  const contact = page.getByRole('group', { name: 'Contact' })
  await expect(contact.getByRole('textbox', { name: 'Email' })).toBeVisible()
  expect(Math.abs((await top(page, 'email')) - (await top(page, 'website'))) < 4).toBe(!isMobile())
  const when = page.getByRole('button', { name: /^Date and time/ })
  await expect(when).toHaveAttribute('aria-expanded', 'false')
  await when.click()
  await expect(when).toHaveAttribute('aria-expanded', 'true')

  // date: displayFormat "EEE d MMM yyyy" shows next to the native input and follows edits.
  const group = page.getByRole('group', { name: 'Date and time' })
  const dateField = page.locator('[data-path="eventDate"]')
  await expect(dateField.getByTestId('date-display')).toHaveText('Shown as Thu 3 Dec 2026')
  await dateField.locator('input[type=date]').fill('2026-12-24')
  await expect(dateField.getByTestId('date-display')).toHaveText('Shown as Thu 24 Dec 2026')
  // datetime: "d. M. yyyy HH:mm" in the browser's time zone.
  await expect(page.locator('[data-path="startsAt"]').getByTestId('date-display')).toHaveText(/Shown as 3\. 12\. 2026 \d\d:00/)
  // time: "HH:mm".
  await group.locator('[data-path="opensAt"] input[type=time]').fill('18:45')
  await poll(values).toMatchObject({ eventDate: '2026-12-24', opensAt: '18:45' })
  await noHorizontalScroll(page)
})

test('relations: user picker and geopoint coordinates', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Relations')
  const values = draft(api, id, '{owner, venue}')
  await page.getByRole('combobox', { name: 'Owner' }).click()
  await page.getByPlaceholder('Search members…').fill('admin')
  await page.getByRole('option', { name: /demo@example\.com/ }).click()
  await poll(async () => (await values()).owner?._type).toBe('userRef')
  await expect(page.getByRole('combobox', { name: 'Owner' })).not.toHaveText(/Select a person/)

  const venue = page.locator('[data-path="venue"]')
  await venue.getByLabel('Latitude').fill('48.1486')
  await venue.getByLabel('Longitude').fill('17.1077')
  await poll(async () => (await values()).venue).toMatchObject({ _type: 'geopoint', lat: 48.1486, lng: 17.1077 })
  await expect(venue.getByRole('button', { name: 'Clear' })).toBeVisible()
  await noHorizontalScroll(page)
})

test('content: rich text, and maxSize refuses a large file before uploading', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Content')
  const editor = page.getByRole('textbox', { name: 'Body' })
  await editor.click()
  await page.keyboard.type('Hello from the showcase')
  await poll(async () => {
    const body = (await draft(api, id, '{body}')()).body ?? []
    return body.flatMap((b: any) => b.children ?? []).map((c: any) => c.text).join('')
  }).toContain('Hello from the showcase')

  // brochure has options.maxSize 5 MB: the hint shows it and a bigger file is refused in the browser.
  const brochure = page.locator('[data-path="brochure"]')
  await expect(brochure).toContainText('up to 5 MB')
  await brochure.locator('input[type=file]').setInputFiles({ name: 'too-big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(6 * 1048576, 32) })
  await expect(page.getByText('too-big.pdf is too large')).toBeVisible()
  await expect(page.getByText('this field accepts at most 5 MB')).toBeVisible()
  expect((await draft(api, id, '{brochure}')()).brochure ?? null).toBeNull()
})

test('layout: a named object type, object row and table layouts', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Layout')
  const values = draft(api, id, '{seo, details, ticket}')

  // A field of a named object type (Sanity's way to reuse fields).
  await page.locator('[data-path="seo.title"]').getByRole('textbox').fill('Meta title')

  // object layout "row": side by side on desktop, stacked on a phone.
  const row = page.locator('[data-path="details"] [data-object-layout="row"]')
  await expect(row).toBeVisible()
  await row.locator('[data-path="details.capacity"]').getByRole('spinbutton').fill('250')
  await row.locator('[data-path="details.room"]').getByRole('textbox').fill('Main hall')
  expect(Math.abs((await top(page, 'details.capacity')) - (await top(page, 'details.room'))) < 4).toBe(!isMobile())

  // object layout "table": a header of labels on desktop; on a phone each cell shows its own label.
  const table = page.locator('[data-path="ticket"] [data-object-layout="table"]')
  await expect(table).toBeVisible()
  const header = table.locator('[aria-hidden="true"]').first()
  if (isMobile()) await expect(header).toBeHidden()
  else await expect(header).toHaveText(/Tier\s*Price\s*Seats/)
  await table.locator('[data-path="ticket.tier"]').getByRole('textbox', { name: 'Tier' }).fill('Early bird')
  await table.locator('[data-path="ticket.seats"]').getByRole('spinbutton', { name: 'Seats' }).fill('40')
  expect(Math.abs((await top(page, 'ticket.tier')) - (await top(page, 'ticket.seats'))) < 4).toBe(!isMobile())

  await poll(values).toEqual({ seo: { _type: 'showcaseSeo', title: 'Meta title' }, details: { capacity: 250, room: 'Main hall' }, ticket: { tier: 'Early bird', seats: 40 } })
  await noHorizontalScroll(page)
})

test('focus: no wrapper clips the focus ring of an input (fields shown from the start are not left clipped)', async ({ page, api }) => {
  await openShowcase(page, api, 'Basics')
  const input = page.locator('form input:not([type=hidden]):visible').first()
  await input.focus()
  // Every ancestor up to the editor's scroll container lets the 3 px ring show.
  const clipped = await input.evaluate((el) => {
    const out: string[] = []
    for (let p = el.parentElement; p && getComputedStyle(p).overflowY !== 'auto'; p = p.parentElement) {
      const s = getComputedStyle(p)
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') out.push(`${p.tagName}.${p.className}`)
    }
    return out
  })
  expect(clipped).toEqual([])
})
