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

/**
 * A link of the header; `children` (the Menus plugin's sub-items) open below it: on hover, and on a click or Enter on
 * its button (a heading's own label, a link's chevron), which says whether it is open (aria-expanded). Escape, a click
 * outside, leaving it with Tab and a navigation close it.
 */
export type NavLink = { key: string; href: string | null; label: string; newTab?: boolean; children?: NavLink[] }
/** `submenu`: the name of a link's chevron button, `{label}` the link's label. */
export type HeaderLabels = { main: string; mobile: string; menu: string; light: string; dark: string; submenu: string }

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
            ? <NavDropdown key={l.key} link={l} label={labels.submenu.replace('{label}', l.label)} path={path} head={l.href ? item(l) : null}>{l.children.map((c) => item(c))}</NavDropdown>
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

/** One header link with sub-items: a disclosure (the button toggles the list) that also opens on hover. */
function NavDropdown({ link, label, path, head, children }: { link: NavLink; label: string; path: string; head: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  // Escape also hides a list the pointer keeps open, until the pointer leaves.
  const [dismissed, setDismissed] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const id = `nav-sub-${link.key}`
  useEffect(() => { setOpen(false) }, [path])
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || (!open && !box.current?.matches(':hover'))) return
    e.stopPropagation()
    setOpen(false)
    setDismissed(true)
    btn.current?.focus()
  }
  return (
    <div ref={box} className="nav__item" data-open={open || undefined} data-dismissed={dismissed || undefined}
      onKeyDown={onKeyDown} onMouseLeave={() => setDismissed(false)}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) setOpen(false) }}>
      {head}
      <button ref={btn} type="button" className={head ? 'nav__toggle' : 'nav__head nav__toggle'} aria-expanded={open} aria-controls={id}
        aria-label={head ? label : undefined} onClick={() => { setOpen((o) => !o); setDismissed(false) }}>
        {head ? null : link.label}<Icon name="chevron" />
      </button>
      <div className="nav__sub" id={id}>{children}</div>
    </div>
  )
}
