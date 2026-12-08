'use client'
// The header's client part: the menu links (the current page marked), the phone menu (Escape closes it and focus
// returns to its button; it closes on navigation) and the light or dark switch. The site is light unless a visitor picks
// dark, as on separe.dev; the choice is kept in localStorage and applied before the first paint (lib/theme.ts).
// The brand and the language switcher are rendered on the server and passed in.
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { THEME_KEY } from '@/lib/theme'
import { Icon } from './brand/Icons'

export type NavLink = { key: string; href: string; label: string }
export type HeaderLabels = { main: string; mobile: string; menu: string; light: string; dark: string }

export function HeaderShell({ brand, links, labels, languages }: { brand: React.ReactNode; links: NavLink[]; labels: HeaderLabels; languages?: React.ReactNode }) {
  const path = usePathname() ?? '/'
  const [open, setOpen] = useState(false)
  const [dark, setDark] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => setDark(document.documentElement.classList.contains('dark')), [])
  useEffect(() => setOpen(false), [path])
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [open])
  const toggle = () => {
    const next = !dark
    document.documentElement.classList.toggle('dark', next)
    try { localStorage.setItem(THEME_KEY, next ? 'dark' : 'light') } catch { /* private mode: the choice lasts for this page */ }
    setDark(next)
  }
  const current = (href: string) => (path === href || (href.length > 3 && path.startsWith(href + '/')) ? 'page' : undefined)
  const themeLabel = dark ? labels.light : labels.dark
  return (
    <header className="top">
      <div className="wrap top__in">
        {brand}
        <nav className="nav" aria-label={labels.main}>
          {links.map((l) => <Link key={l.key} href={l.href} aria-current={current(l.href)}>{l.label}</Link>)}
        </nav>
        <div className="top__end">
          {languages}
          <button type="button" className="icon-btn" onClick={toggle} aria-label={themeLabel} title={themeLabel}><Icon name={dark ? 'sun' : 'moon'} /></button>
          <button ref={btn} type="button" className="icon-btn menu-btn" aria-expanded={open} aria-controls="menu" onClick={() => setOpen((o) => !o)}>
            <Icon name={open ? 'close' : 'menu'} /><span className="sr">{labels.menu}</span>
          </button>
        </div>
      </div>
      <div className="menu" id="menu" hidden={!open}>
        <nav className="wrap menu__nav" aria-label={labels.mobile}>
          {links.map((l) => <Link key={l.key} href={l.href} aria-current={current(l.href)}>{l.label}</Link>)}
        </nav>
      </div>
    </header>
  )
}
