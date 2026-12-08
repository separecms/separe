// TES-381: tables in Help degrade gracefully. Long inline code in a cell (a request path) wraps instead of pushing the
// table sideways, short cells keep their words together, and a label in the first column never collapses to one word
// per line. Runs at 1440 px and at 375 px (mobile project).
import { test, expect } from '../support/fixtures.ts'

test('help: tables wrap long code and keep first-column labels readable', async ({ page }) => {
  await page.goto('/admin/help/reference/http-api/accounts')
  await expect(page.getByRole('heading', { level: 1, name: 'HTTP API: accounts and users' })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.docs-prose td code.code-long').first()).toBeAttached()

  const m = await page.evaluate(() => {
    const prose = document.querySelector('.docs-prose')!
    const cells = [...prose.querySelectorAll('tbody tr td:first-child')] as HTMLElement[]
    // A first-column label of a few words takes at most three lines. Measure the text itself: a cell is as tall as its row.
    const lines = (td: HTMLElement) => {
      const range = document.createRange()
      range.selectNodeContents(td)
      // Inline code boxes sit a few pixels off the text's line top: count lines as tops more than 8 px apart.
      const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top).sort((a, b) => a - b)
      return tops.filter((t, i) => i === 0 || t - tops[i - 1] > 8).length
    }
    const collapsed = cells.filter((td) => {
      const words = (td.textContent ?? '').trim().split(/\s+/).length
      return words >= 3 && words <= 6 && lines(td) > 3
    }).map((td) => td.textContent)
    const longCode = [...prose.querySelectorAll('td code.code-long')] as HTMLElement[]
    return {
      collapsed,
      longCodeNowrap: longCode.filter((c) => getComputedStyle(c).whiteSpace === 'nowrap').length,
      shortCells: prose.querySelectorAll('td.cell-short').length,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
  expect(m.collapsed).toEqual([])
  expect(m.longCodeNowrap).toBe(0)
  expect(m.shortCells).toBeGreaterThan(0)
  expect(m.pageOverflow).toBeLessThanOrEqual(0)
})
