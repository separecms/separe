// /contact (/de/kontakt): an app route, not a CMS document. `pathnames` in the CMS (Settings › Languages & URLs) give it
// a German path, which the proxy rewrites to this route. Both sites have it: "Get in touch" on the main site, "Write to
// the editors" on the Journal, the headings the seed's contact submissions carry.
import { notFound } from 'next/navigation'
import { appSwitcher, languageOf, localePath } from '@/lib/i18n'
import { pageMetadata } from '@/lib/seo'
import { getCopy } from '@/lib/copy'
import { SiteHeader } from '@/components/SiteHeader'
import { FormBlock } from '@/components/forms/FormBlock'

type Props = { params: Promise<{ site: string; lang: string }> }

const titleKey = (site: string) => (site === 'blog' ? 'contact.titleBlog' : 'contact.title')

// An app route's metadata from the CMS: Site settings › SEO › Pages has a title and description for /contact.
export async function generateMetadata({ params }: Props) {
  const { site, lang } = await params
  const meta = await pageMetadata(site, localePath(site, lang, '/contact'))
  return meta.title ? meta : { title: (await getCopy(lang))(titleKey(site)) }
}

export default async function ContactPage({ params }: Props) {
  const { site, lang } = await params
  if (!languageOf(site, lang)) notFound()
  const c = await getCopy(lang)
  const path = localePath(site, lang, '/contact')
  return (
    <>
      <SiteHeader site={site} lang={lang} switcher={appSwitcher(site, lang, '/contact')} />
      <main id="main" tabIndex={-1}>
        <header className="page-head">
          <div className="wrap"><h1 className="h1">{c('nav.contact')}</h1><p className="lead">{c('contact.lead')}</p></div>
        </header>
        <section className="sec rails sec--alt form-sec">
          <div className="wrap"><FormBlock form="contact" title={c(titleKey(site))} page={path} site={site} lang={lang} /></div>
        </section>
      </main>
    </>
  )
}
