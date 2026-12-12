// /legal/privacy-policy: the demo's policies (type `policy`). The type is locked in the schema (options.locked): a
// published version is final and the Studio shows it read-only; the website reads it like any other content. An app
// route like /contact; the footer links every policy. The page tree has pages under /legal too (Legal › Privacy policy is
// /legal/privacy): a slug that is not a policy goes to the CMS route, like any other URL.
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { appSwitcher, languageOf, localePath } from '@/lib/i18n'
import { cacheTag, fetchContent } from '@/lib/separe'
import { POLICY } from '@/lib/queries'
import { pageMetadata } from '@/lib/seo'
import { SiteHeader } from '@/components/SiteHeader'
import { Body } from '@/components/Body'
import RoutePage, { generateMetadata as routeMetadata } from '../../[[...path]]/page'

type Params = { site: string; lang: string; slug: string }
type Props = { params: Promise<Params> }

// Rendered on the first request, then cached and regenerated like the CMS pages (cache tags, every five minutes).
export const revalidate = 300

/** The CMS URL of a slug that is not a policy: /legal/<slug> through the route resolver (a page, or the 404 page). */
const cmsParams = ({ site, lang, slug }: Params) => ({ site, lang, path: ['legal', slug] })

const load = ({ slug }: Params) => fetchContent({ query: POLICY, params: { slug }, tags: [cacheTag('type:policy')], requestTag: 'legal.policy' })

// The title and description come from the policy's SEO field, resolved by the CMS like every other page's (lib/seo.ts).
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = await params
  const policy = await load(p)
  if (!policy) return routeMetadata({ params: Promise.resolve(cmsParams(p)) })
  const meta = await pageMetadata(p.site, localePath(p.site, p.lang, `/legal/${p.slug}`))
  return meta.title ? meta : { title: policy.title, description: policy.summary ?? undefined }
}

export default async function PolicyPage({ params }: Props) {
  const p = await params
  const language = languageOf(p.site, p.lang)
  if (!language) notFound()
  const policy = await load(p)
  if (!policy) return <RoutePage params={Promise.resolve(cmsParams(p))} />
  const effective = policy.effectiveFrom ? new Date(`${policy.effectiveFrom}T00:00:00Z`).toLocaleDateString(language.tag, { dateStyle: 'long', timeZone: 'UTC' }) : null
  return (
    <>
      <SiteHeader site={p.site} lang={p.lang} switcher={appSwitcher(p.site, p.lang, `/legal/${p.slug}`)} />
      <main id="main" tabIndex={-1}>
        <header className="page-head">
          <div className="wrap">
            <h1 className="h1">{policy.title}</h1>
            {(policy.version || effective) && <p className="eyebrow">{[policy.version && `Version ${policy.version}`, effective && `in effect from ${effective}`].filter(Boolean).join(', ')}</p>}
            {policy.summary && <p className="lead">{policy.summary}</p>}
          </div>
        </header>
        <section className="sec">
          <div className="wrap"><div className="prose"><Body value={policy.body} locale={language.tag} /></div></div>
        </section>
      </main>
    </>
  )
}
