// Topics, a hierarchical taxonomy: the index (/topics) as one card per top-level topic with its tree and post counts, and
// a topic page (/topics/css) with its breadcrumbs, subtopics and the posts tagged with it or any topic below it
// (separe::descendants in lib/queries.ts).
import Link from 'next/link'
import type { ResolvedRoute } from 'separe'
import type { TopicResult, TopicsResult } from '@/lib/separe.types'
import { cacheTag, fetchContent } from '@/lib/separe'
import { TOPICS } from '@/lib/queries'
import { getCopy } from '@/lib/copy'
import { Breadcrumbs } from '../Breadcrumbs'
import { TopicPills } from '../TopicPills'
import { formatDate } from './BlogArchive'

const swatch = (color: string | null) => <span className="topic-swatch" style={color ? { background: color } : undefined} aria-hidden />

export async function TopicIndex({ route }: { route: ResolvedRoute }) {
  const [rows, c] = await Promise.all([
    fetchContent({ query: TOPICS, params: { site: route.site, lang: route.lang }, tags: [cacheTag('routes'), cacheTag('type:topic')], requestTag: 'topics.list' }),
    getCopy(route.lang),
  ])
  const children = (parent: string | null) => rows.filter((r: TopicsResult[number]) => (r.parent ?? null) === parent && r.href)
  const tree = (parent: string): React.ReactNode => {
    const list = children(parent)
    if (!list.length) return null
    return <ul className="topic-tree nested">{list.map((r) => <li key={r._id}><Link href={r.href!}>{r.title} <span className="count">{r.count}</span></Link>{tree(r._id)}</li>)}</ul>
  }
  return (
    <>
      <header className="page-head"><div className="wrap"><h1 className="h1">{c('topics.title')}</h1><p className="lead">{c('topics.lead')}</p></div></header>
      <section className="sec rails" aria-label={c('topics.title')}>
        <div className="wrap">
          <ul className="topic-cols">
            {children(null).map((r) => (
              <li key={r._id}>
                <ul className="topic-tree"><li><Link href={r.href!} className="h3">{swatch(r.color)}{r.title} <span className="count">{r.count}</span></Link>{tree(r._id)}</li></ul>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  )
}

export async function TopicView({ route, topic }: { route: ResolvedRoute; topic: NonNullable<TopicResult> }) {
  const c = await getCopy(route.lang)
  return (
    <>
      {!!topic.breadcrumbs?.length && <div className="wrap"><Breadcrumbs items={topic.breadcrumbs} current={topic.title ?? ''} label={c('page.breadcrumb')} /></div>}
      <header className="page-head">
        <div className="wrap">
          <p className="eyebrow">{c('topics.title')}</p>
          <h1 className="h1 topic-title">{topic.title}</h1>
          {topic.description && <p className="lead">{topic.description}</p>}
        </div>
      </header>
      <section className="sec rails archive" aria-label={topic.title ?? ''}>
        <div className="wrap wrap--narrow">
          {topic.children.some((s) => s.href) && (
            <nav aria-label={c('topics.subtopics')} className="subtopics pills">
              {topic.children.filter((s) => s.href).map((s) => <Link key={s._id} href={s.href!} className="pill">{s.title} <span className="count">{s.count}</span></Link>)}
            </nav>
          )}
          {topic.posts.length === 0 && <p className="soft">{c('topics.empty')}</p>}
          <ul className="related">
            {topic.posts.map((p) => p?.href && (
              <li key={p._id}>
                <article className="topic-post">
                  <p className="label"><time dateTime={p.publishedAt}>{formatDate(p.publishedAt, route.tag)}</time></p>
                  <h2 className="h3"><Link href={p.href}>{p.title}</Link>{p._lang !== route.lang && <span className="lang-badge" lang={p._lang}>{p._lang.toUpperCase()}</span>}</h2>
                  {p.excerpt && <p className="soft">{p.excerpt}</p>}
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
