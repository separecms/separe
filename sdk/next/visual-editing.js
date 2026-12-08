'use client'
// TES-009: <VisualEditing/>, the visual-editing overlay for the Next App Router. Render it in the root layout in draft
// mode only: `{(await draftMode()).isEnabled && <VisualEditing />}`. It renders nothing itself; the overlay draws
// outlines over text that carries stega (or elements with data-separe) and opens the field in the Studio on click.
import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { enableVisualEditing } from '../visual-editing.js'

export function VisualEditing({ studioUrl, refresh, overlays = true, zIndex }) {
  const router = useRouter()
  const latest = useRef(null)
  latest.current = { router, refresh }
  useEffect(() => enableVisualEditing({
    studioUrl, overlays, zIndex,
    // The Studio asks for a refresh after edits when the page has no live updates of its own; a soft refresh keeps state.
    refresh: (m) => { const r = latest.current.refresh; if (typeof r === 'function') r(m); else if (r !== false) latest.current.router.refresh() },
    navigate: (path) => latest.current.router.push(path),
  }), [studioUrl, overlays, zIndex]) // App Router navigations use the History API, which the overlay reports to the Studio
  return null
}
