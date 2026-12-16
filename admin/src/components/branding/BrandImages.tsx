// TES-830: where an organization's or project's brand shows: its mark (the switchers, menus, project rows, the
// project sidebar), its logo (the dashboard header, the invitation page; the dark logo in dark mode) and the favicon
// while a project is open. Without a brand the places keep what they showed before (an initial, an icon, nothing).
import { useEffect, type ReactNode } from 'react'
import type { BrandSummary } from '@/lib/branding'
import { cn } from '@/lib/utils'

/** The mark in a square, else `fallback` (the initial letter in a box when none is given). Decorative: the name is beside it. */
export function EntityMark({ brand, name, className, fallback }: { brand?: BrandSummary | null; name: string; className?: string; fallback?: ReactNode }) {
  if (brand?.mark) return <img src={brand.mark.url} alt="" className={cn('size-6 shrink-0 rounded-md object-contain', className)} draggable={false} data-brand-mark="" />
  if (fallback !== undefined) return <>{fallback}</>
  return <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/50 text-[11px] font-semibold uppercase', className)} aria-hidden>{name.slice(0, 1)}</span>
}

/** The logo for the theme in use (the dark logo in dark mode, else the logo); nothing without one. */
export function BrandLogo({ brand, alt, className }: { brand?: BrandSummary | null; alt: string; className?: string }) {
  const light = brand?.logo ?? brand?.logoDark
  if (!light) return null
  const dark = brand?.logoDark ?? brand?.logo
  const cls = cn('h-8 w-auto max-w-56 object-contain object-left', className)
  if (!dark || dark.url === light.url) return <img src={light.url} alt={alt} className={cls} data-brand-logo="" />
  return (
    <>
      <img src={light.url} alt={alt} className={cn(cls, 'dark:hidden')} data-brand-logo="light" />
      <img src={dark.url} alt={alt} className={cn(cls, 'hidden dark:block')} data-brand-logo="dark" />
    </>
  )
}

/** While mounted, the tab's favicon is the brand's mark (its PNGs); the Studio's icons come back on unmount. */
export function useBrandFavicon(brand?: BrandSummary | null) {
  const icon32 = brand?.mark?.icon32
  const icon180 = brand?.mark?.icon180
  useEffect(() => {
    if (!icon32) return
    const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]')]
    const before = links.map((l) => ({ l, href: l.href, type: l.type, sizes: l.getAttribute('sizes') }))
    for (const l of links) {
      if (l.rel === 'apple-touch-icon') { if (icon180) l.href = icon180; continue }
      l.type = 'image/png'
      l.href = icon32
    }
    return () => { for (const b of before) { b.l.href = b.href; b.l.type = b.type; if (b.sizes) b.l.setAttribute('sizes', b.sizes) } }
  }, [icon32, icon180])
}
