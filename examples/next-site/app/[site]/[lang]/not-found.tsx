'use client'
// The 404 page (static: no request headers). The language comes from the visited URL's prefix, like the resolver's 404,
// and each language links to its home page.
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { staticCopy } from '@/lib/ui-text'
import type { RoutingBundle } from 'separe'
import snapshot from '@/separe.routing.json'

const SITES = (snapshot as RoutingBundle).sites

export default function NotFound() {
  const pathname = usePathname() ?? '/'
  const [host, setHost] = useState('')
  useEffect(() => setHost(window.location.host), [])
  const hostOf = (o: string) => { try { return new URL(o).host } catch { return '' } }
  const site = SITES.find((s) => hostOf(s.primaryOrigin) === host) ?? SITES[0]
  const first = pathname.split('/')[1]?.toLowerCase()
  const lang = site.languages.find((l) => !l.isDefault && l.prefix === first) ?? site.languages.find((l) => l.isDefault) ?? site.languages[0]
  return (
    <main id="main" className="not-found" lang={lang.tag}>
      <div className="wrap">
        <p className="eyebrow">404</p>
        <h1 className="display">{staticCopy(lang.id, 'notFound.title')}</h1>
        <div className="actions"><Link href={lang.root} className="btn btn--primary btn--lg">{staticCopy(lang.id, 'notFound.home')}</Link></div>
        <nav aria-label={staticCopy(lang.id, 'nav.language')} className="demo-nav" style={{ justifyContent: 'center' }}>
          {site.languages.filter((l) => l.id !== lang.id).map((l) => <Link key={l.id} href={l.root} hrefLang={l.tag} lang={l.tag}>{l.nativeName}</Link>)}
        </nav>
      </div>
    </main>
  )
}
