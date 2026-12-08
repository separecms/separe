'use client'
// The video behind a hero: muted, looping and without controls. It only starts when the visitor's system allows motion
// (prefers-reduced-motion: no-preference); otherwise the poster image stays, and nothing is downloaded.
import { useEffect, useState } from 'react'

export function BackgroundVideo({ src, type, poster }: { src: string; type?: string; poster?: string | null }) {
  const [motion, setMotion] = useState(false)
  useEffect(() => {
    const q = matchMedia('(prefers-reduced-motion: no-preference)')
    const on = () => setMotion(q.matches)
    on()
    q.addEventListener('change', on)
    return () => q.removeEventListener('change', on)
  }, [])
  if (!motion) return null
  return (
    <video autoPlay muted loop playsInline preload="auto" poster={poster ?? undefined} aria-hidden="true" tabIndex={-1}>
      <source src={src} type={type} />
    </video>
  )
}
