// The Blocks kit plugin's starting styles (its bk-* classes); globals.css maps them onto the brand, so it comes after.
import 'separe-plugin-blocks-kit/styles.css'
import '../../globals.css'
import localFont from 'next/font/local'
import { notFound } from 'next/navigation'
import { htmlLang } from 'separe/next'
import { VisualEditing } from 'separe/next/visual-editing'
import { languageOf, localePath, siteLangParams } from '@/lib/i18n'
import { SepareLive, isDraftMode, studioUrl } from '@/lib/separe'
import { siteMetadata } from '@/lib/seo'
import { feedAlternates } from '@/lib/feeds'
import { getCopy } from '@/lib/copy'
import { SiteFooter } from '@/components/SiteFooter'
import { THEME_BOOT } from '@/lib/theme'
import { ScrollToTop } from '@/components/ScrollToTop'

// The brand's fonts, self-hosted (SIL OFL 1.1, licences in app/fonts): Funnel Display for headlines, Funnel Sans for
// text, DM Mono for labels and code. next/font adds metric-adjusted fallbacks, so the swap moves no lines.
const display = localFont({ src: '../../fonts/funnel-display.woff2', weight: '300 800', variable: '--font-funnel-display', display: 'swap' })
const sans = localFont({ src: '../../fonts/funnel-sans.woff2', weight: '300 800', variable: '--font-funnel-sans', display: 'swap' })
const mono = localFont({
  src: [{ path: '../../fonts/dm-mono-400.woff2', weight: '400' }, { path: '../../fonts/dm-mono-500.woff2', weight: '500' }],
  variable: '--font-dm-mono', display: 'swap', adjustFontFallback: false,
})

// The root layout, one per site × language: proxy.ts maps the host and URL onto /<site>/<lang>/…, and <html lang dir>
// comes from the language's BCP-47 tag and direction. Pages render the header (their language switcher differs).
export function generateStaticParams() { return siteLangParams() }

// The site name, title template, description, share image and verification codes come from the CMS (Site settings ›
// SEO, per site and language); pages set absolute titles, so the template only wraps app routes.
// Feed autodiscovery (lib/feeds.ts): the site's feed in this language, for app routes; pages add their own.
export async function generateMetadata({ params }: { params: Promise<{ site: string; lang: string }> }) {
  const { site, lang } = await params
  const [meta, feeds] = await Promise.all([siteMetadata(site, lang), feedAlternates(site, localePath(site, lang))])
  return { ...meta, alternates: { ...meta.alternates, ...feeds } }
}

export default async function RootLayout({ children, params }: { children: React.ReactNode; params: Promise<{ site: string; lang: string }> }) {
  const { site, lang } = await params
  const language = languageOf(site, lang)
  if (!language) notFound()
  const [draft, c] = await Promise.all([isDraftMode(), getCopy(lang)])
  return (
    <html {...htmlLang(language)} data-scroll-behavior="smooth" className={`${display.variable} ${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        {/* The visitor's light or dark choice, before the first paint (lib/theme.ts). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body>
        <a href="#main" className="skip">{c('nav.skip')}</a>
        {/* Draft mode: the Studio's Preview and Presentation open the site through /api/draft-mode/enable. */}
        {draft && <div className="draft-bar" role="status">{c('draft.bar')} <a href="/api/draft-mode/disable">{c('draft.exit')}</a></div>}
        {/* A new page or subpage opens at the top (components/ScrollToTop.tsx). */}
        <ScrollToTop />
        {children}
        <SiteFooter site={site} lang={lang} />
        {/* Live content: published changes refresh the page; in draft mode, draft edits do too. */}
        <SepareLive />
        {/* Visual editing: in draft mode, outlines on hover and click to edit (inside Presentation or on its own). */}
        {draft && <VisualEditing studioUrl={studioUrl} />}
      </body>
    </html>
  )
}
