// TES-385: the map field (MapLibre GL). The showcase's "Area" is a polygon map field, "Venue" a point. Map styles are
// stubbed (fixtures.ts: MAP_STUB_STYLE), so nothing here needs the network. Desktop and the 375 px mobile project.
import type { Page, Route } from '@playwright/test'
import { test, expect, studio, MAP_STUB_STYLE, MAP_STYLE_HOST, PID } from '../support/fixtures.ts'
import { draft, openShowcase, poll } from '../support/showcase.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}
const webgl2 = (page: Page) => page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))

test('polygon: points from the keyboard list and the map, edit, remove; GeoJSON is stored', async ({ page, api }) => {
  const id = await openShowcase(page, api, 'Relations')
  const values = draft(api, id, '{area}')
  const area = page.locator('[data-path="area"]')
  const status = area.getByTestId('geometry-status')
  await expect(status).toHaveText('No points yet')
  await expect(area.getByText('Click the map to outline the area (at least 3 points)')).toBeVisible()

  // The keyboard path: latitude, longitude, Enter.
  const add = async (lat: string, lng: string) => {
    await area.getByLabel('New point latitude').fill(lat)
    await area.getByLabel('New point longitude').fill(lng)
    await area.getByLabel('New point longitude').press('Enter')
  }
  await add('48.14', '17.10')
  await expect(status).toHaveText('Area · 1 point · add 2 more')
  await add('48.14', '17.12')
  await add('48.16', '17.12')
  await expect(status).toHaveText('Area · 3 points')
  await poll(async () => (await values()).area).toEqual({ type: 'Polygon', coordinates: [[[17.1, 48.14], [17.12, 48.14], [17.12, 48.16], [17.1, 48.14]]] })

  // Edit a point in the list, then remove one.
  await area.getByLabel('Latitude of point 3').fill('48.17')
  await poll(async () => (await values()).area?.coordinates[0][2]).toEqual([17.12, 48.17])
  await area.getByRole('button', { name: 'Remove point 3' }).click()
  await expect(status).toHaveText('Area · 2 points · add 1 more')

  // The map: the style loads (stubbed) and a click adds a vertex; vertices are buttons on the map.
  if (await webgl2(page)) {
    const canvas = area.getByTestId('map-canvas')
    await expect(area.getByRole('status').filter({ hasText: 'Loading map' })).toHaveCount(0, { timeout: 15_000 })
    await expect(area.getByTestId('map-error')).toHaveCount(0)
    await expect(area.getByRole('button', { name: /^Area point 1: 48\.14000, 17\.10000$/ })).toBeVisible()
    const box = (await canvas.boundingBox())!
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.7)
    await expect(status).toHaveText('Area · 3 points')
    await poll(async () => (await values()).area?.coordinates[0].length).toBe(4)
    // A focused vertex moves with the arrow keys and Delete removes it.
    const v2 = area.getByRole('button', { name: /^Area point 2:/ })
    const before = await v2.getAttribute('aria-label')
    await v2.focus()
    await v2.press('ArrowRight')
    await expect(v2).not.toHaveAttribute('aria-label', before!)
    await area.getByRole('button', { name: /^Area point 3:/ }).focus()
    await page.keyboard.press('Delete')
    await expect(status).toHaveText('Area · 2 points · add 1 more')
  } else {
    await expect(area.getByTestId('map-error')).toContainText('This browser cannot show the map')
  }
  await area.getByRole('button', { name: 'Clear' }).click()
  await poll(async () => (await values()).area ?? null).toBeNull()
  await noHorizontalScroll(page)
})

test('polygon holes: add a hole, edit, insert and remove its points, see problems, delete it', async ({ page, api }) => {
  // TES-390. The outline is a square around the old town; holes are drawn from the keyboard list.
  const OUTER = [[17.10, 48.14], [17.12, 48.14], [17.12, 48.16], [17.10, 48.16], [17.10, 48.14]]
  const id = await openShowcase(page, api, 'Relations', { area: { type: 'Polygon', coordinates: [OUTER] } })
  const values = draft(api, id, '{area}')
  const area = page.locator('[data-path="area"]')
  const status = area.getByTestId('geometry-status')
  await expect(status).toHaveText('Area · 4 points')
  const parts = area.getByRole('radiogroup', { name: 'Part of the area to edit' })
  await expect(parts.getByRole('radio', { name: 'Outline' })).toHaveAttribute('aria-checked', 'true')

  await area.getByRole('button', { name: 'Add hole' }).click()
  await expect(status).toHaveText('Hole 1 · no points yet · add 3 more')
  await expect(area.getByText('Coordinates of hole 1')).toBeVisible()
  await expect(area.getByRole('button', { name: 'Add hole' })).toBeDisabled()
  const add = async (lat: string, lng: string) => {
    await area.getByLabel('New point latitude').fill(lat)
    await area.getByLabel('New point longitude').fill(lng)
    await area.getByLabel('New point longitude').press('Enter')
  }
  await add('48.145', '17.105')
  await add('48.145', '17.11')
  await add('48.15', '17.11')
  await expect(status).toHaveText('Hole 1 · 3 points')
  await poll(async () => (await values()).area?.coordinates).toEqual([OUTER, [[17.105, 48.145], [17.11, 48.145], [17.11, 48.15], [17.105, 48.145]]])

  // Insert a point after point 3 (halfway to point 1, the ring closes); its latitude box gets the focus.
  await area.getByRole('button', { name: 'Insert a point after hole 1 point 3' }).click()
  await expect(status).toHaveText('Hole 1 · 4 points')
  await expect(area.getByLabel('Latitude of hole 1 point 4')).toBeFocused()
  await expect(area.getByLabel('Longitude of hole 1 point 4')).toHaveValue('17.1075')
  await poll(async () => (await values()).area?.coordinates[1]).toEqual([[17.105, 48.145], [17.11, 48.145], [17.11, 48.15], [17.1075, 48.1475], [17.105, 48.145]])

  // A point moved outside the outline is reported in the field and by the server.
  await area.getByLabel('Longitude of hole 1 point 2').fill('17.13')
  await expect(area.getByTestId('hole-problem')).toHaveText('Point 2 of hole 1 is outside the area.')
  await area.getByLabel('Longitude of hole 1 point 2').fill('17.11')
  await expect(area.getByTestId('hole-problem')).toHaveCount(0)
  await area.getByRole('button', { name: 'Remove hole 1 point 4' }).click()
  await expect(status).toHaveText('Hole 1 · 3 points')

  // Back to the outline: the status counts the hole; the outline's own points are listed.
  await parts.getByRole('radio', { name: 'Outline' }).click()
  await expect(status).toHaveText('Area · 4 points · 1 hole')
  await expect(area.getByLabel('Latitude of point 1')).toHaveValue('48.14')
  if (await webgl2(page)) {
    await expect(area.getByRole('status').filter({ hasText: 'Loading map' })).toHaveCount(0, { timeout: 15_000 })
    await parts.getByRole('radio', { name: 'Hole 1' }).click()
    // The hole's vertices are the map's buttons now, and the arrow keys move them.
    const v1 = area.getByRole('button', { name: /^Hole 1 point 1:/ })
    await expect(v1).toBeVisible()
    const before = await v1.getAttribute('aria-label')
    await v1.focus()
    await v1.press('ArrowUp')
    await expect(v1).not.toHaveAttribute('aria-label', before!)
  } else {
    await parts.getByRole('radio', { name: 'Hole 1' }).click()
  }
  await area.getByRole('button', { name: 'Delete hole 1' }).click()
  await expect(status).toHaveText('Area · 4 points')
  await poll(async () => (await values()).area?.coordinates).toEqual([OUTER])
  await noHorizontalScroll(page)
})

test('point: the map shows a clear error when the style fails, and loads again on retry', async ({ page, api }) => {
  test.skip(!(await webgl2(page)), 'needs WebGL 2 in the test browser')
  let fail = true
  await page.unroute(MAP_STYLE_HOST)
  const style = (route: Route) => (fail ? route.abort('internetdisconnected') : route.fulfill({ json: MAP_STUB_STYLE }))
  await page.route(MAP_STYLE_HOST, style)
  // The Embeds and maps test (desktop) may have the shared project on its custom style host for a moment.
  await page.route('https://maps.e2e.test/**', style)
  await openShowcase(page, api, 'Relations', { venue: { _type: 'geopoint', lat: 48.1486, lng: 17.1077, zoom: 13 } })
  const venue = page.locator('[data-path="venue"]')
  const error = venue.getByTestId('map-error')
  await expect(error).toContainText('The map could not load')
  await expect(venue.getByLabel('Latitude')).toHaveValue('48.1486') // the coordinates still work
  fail = false
  await error.getByRole('button', { name: 'Try again' }).click()
  await expect(error).toHaveCount(0)
  await expect(venue.getByRole('button', { name: 'Location: 48.14860, 17.10770' })).toBeVisible()
  await noHorizontalScroll(page)
})

test('Settings › Media › Embeds and maps: a custom map style with a key, its host in the CSP, back to the default', async ({ page, api }) => {
  const style = 'https://maps.e2e.test/styles/streets.json?key={key}'
  const requested: string[] = []
  await page.route('https://maps.e2e.test/**', (route) => { requested.push(route.request().url()); return route.fulfill({ json: MAP_STUB_STYLE }) })
  try {
    await page.goto(studio('/settings/media/embeds')) // TES-961: its own tab of Settings › Media
    const form = page.getByTestId('map-settings')
    await expect(form.getByRole('heading', { name: 'Maps' })).toBeVisible()
    await expect(form.getByText('https://tiles.openfreemap.org/styles/liberty')).toBeVisible()
    await expect(form.getByLabel('Extra attribution')).toHaveCount(0) // a built-in style brings its own credits
    await form.getByRole('combobox', { name: 'Map style' }).click()
    await page.getByRole('option', { name: 'Custom style URL' }).click()
    await form.getByLabel('Style URL').fill(style)
    await form.getByLabel('API key').fill('pk_e2e')
    await form.getByLabel('Extra attribution').fill('© E2E maps')
    await noHorizontalScroll(page)
    // Saving changes the shared demo project: one project saves, so parallel workers never undo each other.
    if (test.info().project.name === 'mobile') return
    // Saving a new style host loads the page again, so the Studio's CSP allows it in connect-src.
    const reloaded = page.waitForEvent('load')
    await form.getByRole('button', { name: 'Save map settings' }).click()
    await reloaded
    await expect(page.getByTestId('map-settings').getByLabel('Style URL')).toHaveValue(style)
    const html = await api.get(`/admin/p/${PID}/production/settings/media`)
    expect(html.headers()['content-security-policy']).toMatch(/connect-src 'self' https:\/\/tiles\.openfreemap\.org https:\/\/maps\.e2e\.test/)
    const saved = (await (await api.get(`/v1/projects/${PID}`)).json()).project.settings.map
    expect(saved).toEqual({ style, apiKey: 'pk_e2e', attribution: '© E2E maps' })
    if (await webgl2(page)) await expect.poll(() => requested.some((u) => u.endsWith('?key=pk_e2e'))).toBe(true)
  } finally {
    if (test.info().project.name !== 'mobile') await api.patch(`/v1/projects/${PID}`, { data: { settings: { map: null } } })
  }
})
