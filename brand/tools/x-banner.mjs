// Renders brand/tools/x-banner.html to brand/x-banner.png (3000 x 1000, twice the 1500 x 500 X header, sharp on retina
// screens). Uses the Playwright of e2e/ (cd e2e && npm ci). Run: node brand/tools/x-banner.mjs
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const { chromium } = await import(pathToFileURL(resolve(here, '../../e2e/node_modules/playwright/index.mjs')).href)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 500 }, deviceScaleFactor: 2 })
await page.goto(pathToFileURL(resolve(here, 'x-banner.html')).href)
await page.evaluate(() => document.fonts.ready)
await page.waitForTimeout(300)
await page.locator('.b').screenshot({ path: resolve(here, '../x-banner.png') })
await browser.close()
console.log('brand/x-banner.png')
