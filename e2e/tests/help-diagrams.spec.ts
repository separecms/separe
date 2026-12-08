// TES-241: Help renders the docs' mermaid diagrams (flowchart, state and sequence diagrams) with mermaid 12 as SVG,
// not as the code-block fallback that the renderer shows when mermaid fails.
import { test, expect } from '../support/fixtures.ts'

for (const [doc, kinds] of [['getting-started/concepts', 2], ['self-hosting/performance-and-caching', 1]] as const) {
  test(`help: mermaid diagrams render in ${doc}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(`/admin/help/${doc}`)
    const figures = page.locator('figure svg')
    await expect(figures.first()).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => figures.count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(kinds)
    // The fallback would show the diagram source as a code block.
    await expect(page.locator('pre', { hasText: /^(flowchart|stateDiagram|sequenceDiagram)/ })).toHaveCount(0)
    expect(await figures.first().locator('text, foreignObject').count()).toBeGreaterThan(0)
    expect(errors).toEqual([])
  })
}
