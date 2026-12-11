'use client'
// The visitor's light or dark choice before the first paint (lib/theme.ts). The script is in the server's HTML only:
// switching the language changes the root layout, which React then renders on the client, where a <script> would
// only draw a warning and never run. There a layout effect sets the class instead, before the new page is painted.
// React 19 skips the server's extra node in <head> when it hydrates.
import { useLayoutEffect } from 'react'
import { THEME_BOOT, THEME_KEY } from '@/lib/theme'

export function ThemeBoot() {
  useLayoutEffect(() => {
    try { document.documentElement.classList.toggle('dark', localStorage.getItem(THEME_KEY) === 'dark') } catch { /* private mode */ }
  }, [])
  if (typeof window !== 'undefined') return null
  return <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
}
