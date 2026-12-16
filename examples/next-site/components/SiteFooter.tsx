import Link from 'next/link'
import { getCopy } from '@/lib/copy'
import { localePath, siteById } from '@/lib/i18n'
import { cacheTag, fetchContent, studioUrl, urlFor } from '@/lib/separe'
import { POLICY_LINKS, TOP_PAGES } from '@/lib/queries'
import { Lockup } from './brand/Lockup'
import { FormBlock } from './forms/FormBlock'
import { menuItems } from '@/lib/menus'
import { SiteBrand, loadSettings } from './SiteHeader'

const SOCIAL: Record<string, string> = { github: 'GitHub', linkedin: 'LinkedIn', instagram: 'Instagram', x: 'X', youtube: 'YouTube' }

/**
 * The footer of every page: the newsletter signup on the cobalt field (the private "newsletter" form, on both sites),
 * the menu of the `footer` location (Content › Menus) with the top-level pages it leaves out, the legal pages (the page Legal and the
 * policies, which share its /legal URLs), the way into the demo (what it shows, the Studio, llms.txt) and the social
 * links from Site settings.
 */
export async function SiteFooter({ site, lang }: { site: string; lang: string }) {
  const [settings, c, footerMenu, policies, pages] = await Promise.all([loadSettings(site, lang), getCopy(lang), menuItems('footer', site, lang),
    fetchContent({ query: POLICY_LINKS, tags: [cacheTag('type:policy')], requestTag: 'footer.policies' }).catch(() => []),
    fetchContent({ query: TOP_PAGES, params: { site, lang }, tags: [cacheTag('routes')], requestTag: 'footer.pages' }).catch(() => [])])
  const home = localePath(site, lang)
  const legalBase = localePath(site, lang, '/legal')
  const menu = footerMenu.flatMap((n) => (n.href ? [{ key: n.key, href: n.href, label: n.label, newTab: n.newTab }] : []))
  const known = new Set([home, ...menu.map((n) => n.href)])
  const more = (pages ?? []).flatMap((p) => (p.href && !known.has(p.href) ? [{ _id: p._id, title: p.title, href: p.href }] : []))
  const legal = more.find((p) => p.href === legalBase)
  const blog = siteById(site)?.archives.post?.[lang]
  const name = settings?.siteName ?? site
  return (
    <>
      <section className="nl-sec" aria-labelledby="newsletter-title">
        <div className="wrap">
          <div className="nl">
            <div className="nl__text">
              <h2 id="newsletter-title" className="h2">{c('footer.newsletter')}</h2>
              <p>{c('footer.newsletterText')}</p>
            </div>
            <FormBlock form="newsletter" title={c('footer.newsletter')} site={site} lang={lang} />
          </div>
        </div>
      </section>
      <footer className="foot">
        <div className="wrap foot__grid">
          <div className="foot__brand">
            <SiteBrand name={name} logo={settings?.logo?.asset ? urlFor(settings.logo).width(64).url() : null} href={home} label={`${name}: ${c('nav.home')}`} />
            {settings?.tagline && <p>{settings.tagline}</p>}
          </div>
          <nav className="foot__col" aria-label={c('footer.site')}>
            <p className="label">{c('footer.site')}</p>
            {menu.map((n) => n.newTab ? <a key={n.key} href={n.href} target="_blank" rel="noopener noreferrer">{n.label}</a> : <Link key={n.key} href={n.href}>{n.label}</Link>)}
            {blog && <Link href={blog}>{c('nav.blog')}</Link>}
            {more.filter((p) => p !== legal).map((p) => <Link key={p._id} href={p.href}>{p.title}</Link>)}
            <Link href={localePath(site, lang, '/contact')}>{c('nav.contact')}</Link>
          </nav>
          <nav className="foot__col" aria-label={c('footer.legal')}>
            <p className="label">{c('footer.legal')}</p>
            {legal && <Link href={legal.href}>{legal.title}</Link>}
            {(policies ?? []).map((x) => <Link key={x._id} href={localePath(site, lang, `/legal/${x.slug}`)}>{x.title}</Link>)}
          </nav>
          <nav className="foot__col" aria-label={c('footer.demo')}>
            <p className="label">{c('footer.demo')}</p>
            <Link href={localePath(site, lang, '/demo')}>{c('nav.demo')}</Link>
            <a href={`${studioUrl}/admin/`}>{c('footer.studio')}</a>
            <a href="/llms.txt">llms.txt</a>
            <a href="/sitemap.xml">{c('footer.sitemap')}</a>
          </nav>
          <nav className="foot__col" aria-label={c('footer.follow')}>
            <p className="label">{c('footer.follow')}</p>
            {settings?.social?.map((s) => <a key={s._key} href={s.url} rel="me noopener noreferrer">{SOCIAL[s.network] ?? s.network}</a>)}
            {settings?.contactEmail && <a href={`mailto:${settings.contactEmail}`}>{settings.contactEmail}</a>}
          </nav>
        </div>
        <div className="wrap foot__base">
          <p>© 2026 {name}. {c('footer.sample')}</p>
          <a className="foot__built" href="https://separe.dev"><span>{c('footer.built')}</span><Lockup /></a>
        </div>
      </footer>
    </>
  )
}
