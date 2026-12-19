// The post archive (/blog, /de/blog) one page at a time: /blog, /blog/page/2, … (app/[site]/[lang]/[[...path]] turns
// the /page/<n> suffix into `page`). Posts are translated per document: an untranslated post shows in its own
// language, marked with that language. A tag marks posts with audio, a video or a gallery.
import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { ResolvedRoute } from 'separe'
import type { PostsResult } from '@/lib/separe.types'
import { cacheTag, fetchContent, urlFor } from '@/lib/separe'
import { POSTS } from '@/lib/queries'
import { getCopy, type Copy } from '@/lib/copy'
import { SepareImage } from '../SepareImage'
import { TopicPills } from '../TopicPills'
import { Icon } from '../brand/Icons'

/** Posts per archive page: four, so the demo's posts already show the pagination. */
export const PAGE_SIZE = 4

export const loadPosts = (site: string, lang: string, page: number) => fetchContent({
  query: POSTS, params: { site, lang, start: (page - 1) * PAGE_SIZE, end: page * PAGE_SIZE },
  tags: [cacheTag('routes')], requestTag: 'blog.list',
})

export const formatDate = (iso: string | null | undefined, tag: string) => (iso ? new Date(iso).toLocaleDateString(tag, { dateStyle: 'long', timeZone: 'UTC' }) : '')

export async function BlogArchive({ route, page }: { route: ResolvedRoute; page: number }) {
  const [{ total, posts }, c] = await Promise.all([loadPosts(route.site, route.lang, page), getCopy(route.lang)])
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  if (page > pages) notFound()
  const base = route.path === '/' ? '' : route.path
  const href = (n: number) => (n === 1 ? route.path : `${base}/page/${n}`)
  return (
    <>
      <header className="page-head">
        <div className="wrap">
          <p className="eyebrow eyebrow--split"><span>{c('blog.postCount', { count: total })}</span>{pages > 1 && <span>{c('blog.page', { page, pages })}</span>}</p>
          <h1 className="h1">{c('blog.title')}</h1>
          <p className="lead">{c('blog.lead')}</p>
        </div>
      </header>
      <section className="sec rails archive" aria-label={c('blog.title')}>
        <div className="wrap">
          {posts.length === 0 && <p className="soft">{c('blog.empty')}</p>}
          <ul className="posts posts--2">
            {posts.map((p) => p?.href && <li key={p._id}><PostCard post={p} tag={route.tag} lang={route.lang} c={c} /></li>)}
          </ul>
          {pages > 1 && (
            <nav aria-label={c('blog.pagination')} className="pagination">
              {page > 1 ? <Link href={href(page - 1)} rel="prev">← {c('blog.newer')}</Link> : <span />}
              <span className="label">{c('blog.page', { page, pages })}</span>
              {page < pages ? <Link href={href(page + 1)} rel="next">{c('blog.older')} →</Link> : <span />}
            </nav>
          )}
        </div>
      </section>
    </>
  )
}

type Card = NonNullable<PostsResult['posts'][number]>

/** A post as a card: the cover, the category, the date, a media tag, the title, the excerpt and the topics. */
export function PostCard({ post: p, tag, lang, c }: { post: Card; tag: string; lang: string; c: Copy }) {
  const media = p.listen ? { icon: 'headphones' as const, label: c('blog.listen') } : p.video ? { icon: 'play' as const, label: c('blog.video') } : p.photos ? { icon: 'images' as const, label: c('blog.photos') } : null
  return (
    <article className="post-card">
      <div className="post-card__cover">
        {p.mainImage?.asset && (
          <SepareImage src={urlFor(p.mainImage).width(960).height(600).fit('crop').url()} alt={p.mainImage.alt ?? ''} width={960} height={600}
            sizes="(max-width: 640px) 100vw, 560px" placeholder={p.mainImage.lqip ? 'blur' : 'empty'} blurDataURL={p.mainImage.lqip ?? undefined} />
        )}
      </div>
      <p className="post-card__meta">
        {/* The primary category, a link to its page (above the card's own link, like the topic pills). */}
        {p.category?.title && (p.category.href
          ? <Link href={p.category.href} className="cat" style={{ '--pill': p.category.color ?? undefined } as React.CSSProperties}>{p.category.title}</Link>
          : <span className="cat" style={{ '--pill': p.category.color ?? undefined } as React.CSSProperties}>{p.category.title}</span>)}
        <time dateTime={p.publishedAt}>{formatDate(p.publishedAt, tag)}</time>
        {media && <span className="media-tag"><Icon name={media.icon} />{media.label}</span>}
      </p>
      <h2><Link href={p.href!}>{p.title}</Link>{p._lang !== lang && <span className="lang-badge" lang={p._lang}>{p._lang.toUpperCase()}</span>}</h2>
      {p.excerpt && <p>{p.excerpt}</p>}
      <TopicPills topics={p.topics} />
    </article>
  )
}
