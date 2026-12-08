'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'

// Every page and subpage opens at the top. The App Router only scrolls far enough to show the
// segment that changed, so with the shared header and the smooth scrolling in globals.css a new page could open
// half-way down. The first render (a reload keeps its position), Back and Forward (the browser restores the position)
// and links to an anchor (#section) are left alone.
export function ScrollToTop() {
  const pathname = usePathname()
  const first = useRef(true)
  const popped = useRef(false)
  useEffect(() => {
    const onPop = () => { popped.current = true }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (popped.current) { popped.current = false; return }
    if (window.location.hash) return
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [pathname])
  return null
}
