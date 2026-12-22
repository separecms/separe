// 0.31 (TES-356): every plugin on the e2e server (the built-in SEO and Menus, the demo plugins, AI Assets and
// the example plugins) ships its own SVG icon. Server admin › Plugins paints each one as a CSS mask over currentColor, so it
// follows the light and dark theme like the lucide icons do; no SVG markup is inserted into the page.
import type { Page } from '@playwright/test'
import { test, expect } from '../support/fixtures.ts'

interface Entry { name: string; status: string; icon: string | null; iconUrl: string | null }

async function iconStyles(page: Page, name: string) {
  const icon = page.locator(`[data-plugin="${name}"]`).getByTestId('plugin-custom-icon')
  await expect(icon, name).toHaveCount(1)
  await expect(icon, name).toBeVisible()
  return icon.evaluate((el) => {
    const s = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return { mask: s.maskImage || s.getPropertyValue('-webkit-mask-image'), bg: s.backgroundColor, color: s.color, w: r.width, h: r.height }
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`Server admin › Plugins shows each plugin's own icon (${theme})`, async ({ page, api }) => {
    const res = await api.get('/v1/plugins/catalog')
    expect(res.ok()).toBeTruthy()
    const plugins = ((await res.json()).plugins as Entry[]).filter((p) => p.status !== 'error')
    expect(plugins.length).toBeGreaterThanOrEqual(8)
    await page.addInitScript((t) => { try { localStorage.setItem('separe.theme', t) } catch { /* ignore */ } }, theme)
    await page.goto('/admin/instance/plugins')
    await expect(page.getByRole('tab', { name: /^Plugins/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/)
    const masks = new Set<string>()
    for (const p of plugins) {
      expect(p.icon, p.name).toBe('./icon.svg')
      expect(p.iconUrl, p.name).toMatch(/^data:image\/svg\+xml;base64,/)
      const s = await iconStyles(page, p.name)
      expect(s.mask, p.name).toContain('data:image/svg+xml;base64,')
      expect(s.bg, `${p.name}: filled with currentColor`).toBe(s.color)
      expect(s.w, p.name).toBeGreaterThanOrEqual(16)
      expect(s.h, p.name).toBeGreaterThanOrEqual(16)
      masks.add(s.mask)
    }
    expect(masks.size, 'no two plugins share an icon').toBe(plugins.length)
    // The fallback puzzle icon is not used by any card, and no SVG markup from a plugin is inlined.
    await expect(page.locator('[data-plugin] svg.lucide-puzzle')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
}
