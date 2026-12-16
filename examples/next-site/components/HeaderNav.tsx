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

/** A link of the header; `children` (the Menus plugin's sub-items) open below it on hover or keyboard focus. */
export type NavLink = { key: string; href: string | null; label: string; newTab?: boolean; children?: NavLink[] }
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
  const current = (href: string | null) => (href && (path === href || (href.length > 3 && path.startsWith(href + '/'))) ? 'page' : undefined)
  const item = (l: NavLink, className?: string) => !l.href
    ? <span key={l.key} className={className ?? 'nav__head'}>{l.label}</span>
    : l.newTab
      ? <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer" className={className}>{l.label}</a>
      : <Link key={l.key} href={l.href} aria-current={current(l.href)} className={className}>{l.label}</Link>
  const themeLabel = dark ? labels.light : labels.dark
  return (
    <header className="top">
      <div className="wrap top__in">
        {brand}
        <nav className="nav" aria-label={labels.main}>
          {links.map((l) => l.children?.length
            ? <div key={l.key} className="nav__item">{item(l)}<div className="nav__sub">{l.children.map((c) => item(c))}</div></div>
            : item(l))}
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
          {links.flatMap((l) => [item(l), ...(l.children ?? []).map((c) => item(c, 'menu__sub'))])}
        </nav>
      </div>
    </header>
  )
}
