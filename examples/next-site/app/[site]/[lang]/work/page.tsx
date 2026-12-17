// /work: the client projects as case studies. One document type holds both the public case study and the team's
// private record (budget, client contact, internal notes in the private "Internal" tab); the website reads with a token
// that does not hold content:private-fields, so only the public fields ever reach it. English only, like /demo.
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { appSwitcher, languageOf } from '@/lib/i18n'
import { cacheTag, fetchContent } from '@/lib/separe'
import { WORK } from '@/lib/queries'
import { SiteHeader } from '@/components/SiteHeader'

type Props = { params: Promise<{ site: string; lang: string }> }

export const revalidate = 300

export const metadata: Metadata = { title: 'Our work', description: 'Client projects: what we built and for whom.' }

export default async function WorkPage({ params }: Props) {
  const { site, lang } = await params
  if (!languageOf(site, lang)) notFound()
  const projects = await fetchContent({ query: WORK, tags: [cacheTag('type:project')], requestTag: 'work.list' })
  return (
    <>
      <SiteHeader site={site} lang={lang} switcher={appSwitcher(site, lang, '/work')} />
      <main id="main" tabIndex={-1}>
        <header className="page-head">
          <div className="wrap"><h1 className="h1">Our work</h1><p className="lead">Client projects: what we built and for whom.</p></div>
        </header>
        <section className="sec rails">
          <div className="wrap">
            <ul className="grid grid--2">
              {projects.map((p) => (
                <li key={p._id}>
                  <article className="card" id={p.slug ?? undefined}>
                    <p className="eyebrow">{[p.client, p.year].filter(Boolean).join(' · ')}</p>
                    <h2 className="h3">{p.title}</h2>
                    {p.summary && <p>{p.summary}</p>}
                    {p.services && p.services.length > 0 && <p>{p.services.join(', ')}</p>}
                  </article>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
    </>
  )
}
