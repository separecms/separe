// Authors: the index (/authors) and an author page (/authors/mira-novak) with the author's posts.
// An author document links to its person with a `user` field. `profile->` in the queries (lib/queries.ts) is that
// person's public profile from the profiles module: the bio, links and custom fields they made public in the Studio
// (Account › Profile). Guest authors have no account, so their page shows the author document alone.
import Link from 'next/link'
import type { ResolvedRoute } from 'separe'
import type { AuthorResult } from '@/lib/separe.types'
import { cacheTag, fetchContent, urlFor } from '@/lib/separe'
import { AUTHORS } from '@/lib/queries'
import { getCopy } from '@/lib/copy'
import { siteById } from '@/lib/i18n'
import { TopicPills } from '../TopicPills'
import { formatDate } from './BlogArchive'

type Portrait = { avatar?: { asset?: unknown } | null; profile?: { avatar?: { url: string } | null } | null }

/** The profile picture the person chose, else the author document's portrait (with the editor's crop). */
function portrait(a: Portrait, size: number): string | null {
  if (a.profile?.avatar?.url) return a.profile.avatar.url
  return a.avatar?.asset ? urlFor(a.avatar as never).width(size * 2).height(size * 2).fit('crop').url() : null
}

export async function AuthorIndex({ route }: { route: ResolvedRoute }) {
  const [rows, c] = await Promise.all([
    fetchContent({ query: AUTHORS, params: { site: route.site, lang: route.lang }, tags: [cacheTag('routes'), cacheTag('type:author'), cacheTag('type:post')], requestTag: 'authors.list' }),
    getCopy(route.lang),
  ])
  return (
    <>
      <header className="page-head"><div className="wrap"><h1 className="h1">{c('authors.title')}</h1><p className="lead">{c('authors.lead')}</p></div></header>
      <section className="sec rails" aria-label={c('authors.title')}>
        <div className="wrap">
          <ul className="author-grid">
            {rows.filter((a) => a.href).map((a) => {
              const src = portrait(a, 72)
              return (
                <li key={a._id}>
                  <Link href={a.href!} className="author-card">
                    {src ? <img src={src} alt="" width={72} height={72} loading="lazy" /> : <span className="author-card__blank" aria-hidden />}
                    <span>
                      <strong className="h3">{a.name}</strong>
                      {a.role && <span className="label">{a.role}</span>}
                      {a.profile?.tagline && <span className="soft">{a.profile.tagline}</span>}
                      <span className="count">{c('blog.postCount', { count: a.count })}</span>
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      </section>
    </>
  )
}

export async function AuthorView({ route, author }: { route: ResolvedRoute; author: NonNullable<AuthorResult> }) {
  const c = await getCopy(route.lang)
  const profile = author.profile
  const src = portrait(author, 96)
  const index = siteById(route.site)?.archives.author?.[route.lang]
  // The profile is what the person says about themselves; the author document is the editors' fallback.
  const role = profile?.title ?? author.role
  const bio = profile?.bio ?? author.bio
  return (
    <>
      <header className="page-head author-head">
        <div className="wrap wrap--narrow">
          <p className="eyebrow">{index ? <Link href={index}>{c('authors.title')}</Link> : c('authors.title')}</p>
          <div className="author-head__row">
            {src && <img src={src} alt="" width={96} height={96} />}
            <div>
              <h1 className="h1">{author.name}{author.country?.flag && <span aria-label={author.country.title ?? undefined}> {author.country.flag}</span>}</h1>
              {role && <p className="label eyebrow--split"><span>{role}</span>{profile?.pronouns && <span>{profile.pronouns}</span>}</p>}
            </div>
          </div>
          {profile?.tagline && <p className="lead">{profile.tagline}</p>}
          {bio && <p className="author-bio">{bio}</p>}
          {!!profile?.expertise?.length && (
            <div className="author-facts">
              <h2 className="label">{c('authors.expertise')}</h2>
              <ul className="pills">{profile.expertise.map((e) => <li key={e} className="pill">{e}</li>)}</ul>
            </div>
          )}
          {!!profile?.links?.length && (
            <ul className="author-links" aria-label={c('authors.links')}>
              {profile.links.map((l) => <li key={l.url}><a href={l.url} rel="me noopener">{l.label}</a></li>)}
            </ul>
          )}
        </div>
      </header>
      <section className="sec rails archive" aria-labelledby="author-posts">
        <div className="wrap wrap--narrow">
          <h2 id="author-posts" className="label">{c('authors.posts', { name: author.name })}</h2>
          {author.posts.length === 0 && <p className="soft">{c('authors.empty')}</p>}
          <ul className="related">
            {author.posts.map((p) => p?.href && (
              <li key={p._id}>
                <article className="topic-post">
                  <p className="label"><time dateTime={p.publishedAt}>{formatDate(p.publishedAt, route.tag)}</time></p>
                  <h3 className="h3"><Link href={p.href}>{p.title}</Link>{p._lang !== route.lang && <span className="lang-badge" lang={p._lang}>{p._lang.toUpperCase()}</span>}</h3>
                  {p.excerpt && <p className="soft">{p.excerpt}</p>}
                  {/* A co-authored post names the other authors. */}
                  {(p.authors ?? []).filter((x) => x && x._id !== author._id).length > 0 && (
                    <p className="label">{c('authors.with', { names: (p.authors ?? []).filter((x) => x && x._id !== author._id).map((x) => x!.name).join(', ') })}</p>
                  )}
                  <TopicPills topics={p.topics} />
                </article>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  )
}
