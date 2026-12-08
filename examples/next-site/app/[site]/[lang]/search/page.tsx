// /search (/de/search): the site search, an app route. The CMS's search engine answers it (client.search: ranked,
// typo tolerant, field-level and document-level translations in this page's language, this site's documents only);
// separe/search reads the URL and renders the highlighted snippets as text. The form is a plain GET, so the page works
// without JavaScript and every state has a URL (?q=, ?type=, ?page=).
//
// It searches from this server with the read token (never sent to the browser) and `visibility: 'public'`, so the
// results are the public documents whatever the token may read. The CMS sees one caller, this server: with the token
// it does not limit searches per visitor, and without one every visitor would share this server's anonymous limit.
// lib/search-limit.ts limits each visitor here, either way. A refused search (too many, a page beyond the reach)
// shows a short note, not an error page.
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { highlightParts, readSearchParams, searchHref } from 'separe/search'
import { SepareClientError } from 'separe'
import { client } from '@/lib/separe'
import { allowSearch } from '@/lib/search-limit'
import { appSwitcher, languageOf, localePath } from '@/lib/i18n'
import { getCopy } from '@/lib/copy'
import { SiteHeader } from '@/components/SiteHeader'

type Props = { params: Promise<{ site: string; lang: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }
type Found = { url: string | null; excerpt: string | null }

/** The document types the website links to (each has a URL pattern in the CMS: posts, pages, topics). */
const TYPES = ['post', 'page', 'topic']
const PAGE_SIZE = 10
/** The CMS's search answers the first 10,000 matches. */
const MAX_REACH = 10_000

export async function generateMetadata({ params, searchParams }: Props) {
  const [{ lang }, sp] = await Promise.all([params, searchParams])
  const c = await getCopy(lang)
  const q = readSearchParams(sp).q
  // Result pages are not for search engines (robots: noindex), the empty page is.
  return { title: q ? `${q} · ${c('search.title')}` : c('search.title'), ...(q ? { robots: { index: false, follow: true } } : {}) }
}

/** A snippet with its matched words in <mark>, rendered as text (never as HTML). */
function Snippet({ snippet }: { snippet: string }) {
  return <>{highlightParts(snippet).map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>
}

export default async function SearchPage({ params, searchParams }: Props) {
  const [{ site, lang }, sp] = await Promise.all([params, searchParams])
  if (!languageOf(site, lang)) notFound()
  const c = await getCopy(lang)
  const path = localePath(site, lang, '/search')
  const state = readSearchParams(sp)
  const types = state.types?.filter((t) => TYPES.includes(t))
  const token = process.env.SEPARE_READ_TOKEN
  let busy = !!state.q && !(await allowSearch())
  // Search pages reach the first 10,000 matches: a higher ?page= shows the last page within reach.
  const page = Math.min(state.page ?? 1, Math.floor(MAX_REACH / PAGE_SIZE))
  let result: Awaited<ReturnType<typeof client.search<Found>>> | null = null
  if (state.q && !busy) {
    try {
      result = await client.search<Found>(state.q, {
        token, visibility: 'public', perspective: 'published',
        types: types?.length ? types : TYPES, languages: [lang], site, page, pageSize: PAGE_SIZE, facets: ['type'],
        projection: '{"url": separe::url(_id, $lang, $site), "excerpt": separe::locale(select(_type == "post" => excerpt, _type == "page" => intro, description), $lang)}',
        params: { lang, site }, cache: 'no-store', tag: 'search',
      })
    } catch (e) {
      // Too many searches (429) or a request the CMS refuses (400): a calm note; anything else is a real error.
      if (!(e instanceof SepareClientError) || (e.status !== 429 && e.status !== 400)) throw e
      busy = true
    }
  }
  // The type facet counts every type of the search (a facet does not narrow itself).
  const typeLinks = result?.facets?.type ?? []
  const link = (extra: { type?: string; page?: number }) => searchHref(path, { q: state.q, type: extra.type, page: extra.page })
  const current = types?.[0]
  const hits = (result?.hits ?? []).filter((h) => h.document?.url)
  return (
    <>
      <SiteHeader site={site} lang={lang} switcher={appSwitcher(site, lang, '/search')} />
      <main id="main" tabIndex={-1}>
        <header className="page-head">
          <div className="wrap">
            <h1 className="h1">{c('search.title')}</h1>
            <p className="lead">{c('search.lead')}</p>
            <form role="search" action={path} method="get" className="search-form">
              <label htmlFor="search-q" className="sr">{c('search.label')}</label>
              <input id="search-q" name="q" type="search" defaultValue={state.q} placeholder={c('search.label')} autoComplete="off" maxLength={200} />
              {current && <input type="hidden" name="type" value={current} />}
              <button type="submit" className="btn btn--primary">{c('search.submit')}</button>
            </form>
          </div>
        </header>
        {busy && <section className="sec rails search-results" aria-live="polite"><div className="wrap"><p className="search-note">{c('search.busy')}</p></div></section>}
        {result && (
          <section className="sec rails search-results" aria-live="polite">
            <div className="wrap">
              {typeLinks.length > 1 && (
                <ul className="pills search-facets" aria-label={c('search.title')}>
                  <li><Link href={link({})} className="pill" aria-current={!current ? 'true' : undefined}>{c('search.all')}</Link></li>
                  {typeLinks.map((f) => (
                    <li key={f.value}><Link href={link({ type: f.value })} className="pill" aria-current={current === f.value ? 'true' : undefined}>{f.title ?? f.value} <span className="search-facets__count">{f.count}</span></Link></li>
                  ))}
                </ul>
              )}
              {result.corrections?.length ? <p className="search-note">{c('search.corrected', { words: result.corrections.flatMap((x) => x.matches).join(', ') })}</p> : null}
              {hits.length ? (
                <>
                  <p className="search-count">{c('search.results', { count: result.capped ? `${result.total}+` : result.total })}</p>
                  <ol className="search-list">
                    {hits.map((h) => (
                      <li key={h.id}>
                        <Link href={h.document!.url!} className="search-hit">
                          <span className="search-hit__title">{h.title}</span>
                          {(() => {
                            // The first highlight that is not the title; else the document's excerpt.
                            const s = h.highlights.find((x) => highlightParts(x.snippet).map((p) => p.text).join('') !== h.title)
                            return s ? <span className="search-hit__snippet"><Snippet snippet={s.snippet} /></span> : h.document?.excerpt ? <span className="search-hit__snippet">{h.document.excerpt}</span> : null
                          })()}
                        </Link>
                      </li>
                    ))}
                  </ol>
                  {result.pages > 1 && (
                    <nav className="search-pager" aria-label={c('search.pages')}>
                      {result.page > 1 ? <Link href={link({ type: current, page: result.page - 1 })} rel="prev">{c('search.previous')}</Link> : <span />}
                      <span>{c('search.page', { page: result.page, pages: result.pages })}</span>
                      {result.page < result.pages ? <Link href={link({ type: current, page: result.page + 1 })} rel="next">{c('search.next')}</Link> : <span />}
                    </nav>
                  )}
                </>
              ) : <p className="search-note">{c('search.none', { q: state.q })}</p>}
            </div>
          </section>
        )}
      </main>
    </>
  )
}
