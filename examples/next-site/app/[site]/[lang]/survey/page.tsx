// /survey: "How did we do?", the contact form under a third heading. The seed's contact submissions come from three
// pages with their own headings (src/cli/seed/forms.ts): "Get in touch" on /contact, "Write to the editors" on the
// Journal's /contact, and this one on the main site. One form type, so Submissions keeps them together and shows the
// heading and the page with each one.
import { notFound } from 'next/navigation'
import { appSwitcher, languageOf, localePath } from '@/lib/i18n'
import { getCopy } from '@/lib/copy'
import { SiteHeader } from '@/components/SiteHeader'
import { FormBlock } from '@/components/forms/FormBlock'

type Props = { params: Promise<{ site: string; lang: string }> }

export async function generateMetadata({ params }: Props) {
  const { lang } = await params
  const c = await getCopy(lang)
  return { title: c('survey.title'), description: c('survey.lead') }
}

export default async function SurveyPage({ params }: Props) {
  const { site, lang } = await params
  if (site !== 'main' || !languageOf(site, lang)) notFound()
  const c = await getCopy(lang)
  const path = localePath(site, lang, '/survey')
  return (
    <>
      <SiteHeader site={site} lang={lang} switcher={appSwitcher(site, lang, '/survey')} />
      <main id="main" tabIndex={-1}>
        <header className="page-head">
          <div className="wrap"><h1 className="h1">{c('survey.title')}</h1><p className="lead">{c('survey.lead')}</p></div>
        </header>
        <section className="sec rails sec--alt form-sec">
          <div className="wrap"><FormBlock form="contact" title={c('survey.title')} page={path} site={site} lang={lang} /></div>
        </section>
      </main>
    </>
  )
}
