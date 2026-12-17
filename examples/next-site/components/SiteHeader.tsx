import Link from 'next/link'
import type { RouteSwitcherEntry } from 'separe'
import { stegaClean } from 'separe'
import { cacheTag, fetchContent, urlFor } from '@/lib/separe'
import { SETTINGS } from '@/lib/queries'
import { getCopy } from '@/lib/copy'
import { localePath, siteById } from '@/lib/i18n'
import { Lockup } from './brand/Lockup'
import { menuItems, type MenuItem } from '@/lib/menus'
import { HeaderShell, type NavLink } from './HeaderNav'

/** The site settings of one site and language (name, tagline, logo, social links), shared by the header and the footer. */
export const loadSettings = (site: string, lang: string) =>
  fetchContent({ query: SETTINGS, params: { site, lang }, tags: [cacheTag('routes')], requestTag: 'layout.settings' })

/**
 * The site's name as its logo. Both demo sites are named after Separe ("Separe Demo", "Separe Journal"), so the name is
 * the drawn Separe lockup followed by the rest of the name; the logo is never the bare mark before a typed "Separe".
 * A site with another name shows its logo image and its name.
 */
export function SiteBrand({ name, logo, href, label }: { name: string; logo?: string | null; href: string; label: string }) {
  const clean = stegaClean(name)
  const rest = /^separe\b/i.test(clean) ? clean.replace(/^separe\s*/i, '') : null
  return (
    <Link href={href} className="brand" aria-label={label}>
      {rest !== null
        ? <><Lockup className="brand__lockup" title={false} />{rest && <span className="brand__suffix">{rest}</span>}</>
        : <>{logo && <img src={logo} alt="" width={28} height={28} />}<span className="brand__name">{name}</span></>}
    </Link>
  )
}

/** A menu item as a header link, with its sub-items. */
const navLink = (i: MenuItem): NavLink => ({ key: i.key, href: i.href, label: i.label, newTab: i.newTab, children: i.children.map(navLink) })

/**
 * The header: the site's name, the menu of the `header` location (Content › Menus; plus the blog, topics, user guide and contact routes of
 * this app), the language switcher and the theme switch. `switcher` is the resolver's list: every language links to this
 * page's translation, or to that language's home page when there is none (`available: false`).
 */
export async function SiteHeader({ site, lang, switcher }: { site: string; lang: string; switcher: RouteSwitcherEntry[] }) {
  const [settings, c, menu] = await Promise.all([loadSettings(site, lang), getCopy(lang), menuItems('header', site, lang)])
  const archive = (type: string) => siteById(site)?.archives[type]?.[lang]
  const home = localePath(site, lang)
  const links: NavLink[] = [
    ...menu.filter((i) => i.href !== home).map(navLink),
    ...(archive('post') ? [{ key: 'blog', href: archive('post')!, label: c('nav.blog') }] : []),
    ...(archive('topic') ? [{ key: 'topics', href: archive('topic')!, label: c('nav.topics') }] : []),
    // The user guide and the event belong to the main site (app/[site]/[lang]/guide, events).
    ...(site === 'main' ? [{ key: 'guide', href: localePath(site, lang, '/guide'), label: c('nav.guide') }, { key: 'event', href: localePath(site, lang, '/events/content-summit-2026'), label: c('nav.event') }] : []),
    // /contact is an app route; `pathnames` in the CMS gives it a translated path (/de/kontakt) and localePath follows it.
    { key: 'contact', href: localePath(site, lang, '/contact'), label: c('nav.contact') },
    // TES-432: the search page (an app route; the CMS's search endpoint answers it).
    { key: 'search', href: localePath(site, lang, '/search'), label: c('nav.search') },
  ]
  const name = settings?.siteName ?? site
  const languages = switcher.length > 1 && (
    <nav aria-label={c('nav.language')} className="lang">
      {switcher.map((s) => s.current
        ? <span key={s.lang} aria-current="true" lang={s.tag}>{s.lang.toUpperCase()}</span>
        : <Link key={s.lang} href={s.url} hrefLang={s.tag} lang={s.tag} aria-label={s.nativeName} className={s.available ? undefined : 'unavailable'}
            title={s.available ? s.nativeName : `${s.nativeName}: ${c('lang.notTranslated')}`}>{s.lang.toUpperCase()}</Link>)}
    </nav>
  )
  return (
    <HeaderShell
      brand={<SiteBrand name={name} logo={settings?.logo?.asset ? urlFor(settings.logo).width(64).url() : null} href={home} label={`${stegaClean(name)}: ${c('nav.home')}`} />}
      links={links} languages={languages}
      labels={{ main: c('nav.main'), mobile: c('nav.mobile'), menu: c('nav.menu'), light: c('theme.light'), dark: c('theme.dark'), submenu: c('nav.submenu') }} />
  )
}
