// A blog post: its categories (the primary one, starred in `categories`, first; each links to its page), the
// publishing dates, the main image with the editor's crop and a blur placeholder, the audio version (a podcast episode
// with its chapters), the body with every article block, the byline (every author, then the photos and editing
// credits), the topics and related posts.
import Link from 'next/link'
import type { ResolvedRoute } from 'separe'
import { createDataAttribute, stegaClean } from 'separe'
import { aiDisclosure } from 'separe/ai-disclosure'
import type { PostResult } from '@/lib/separe.types'
import { dataset, projectId, studioUrl, urlFor } from '@/lib/separe'
import { getCopy } from '@/lib/copy'
import { localePath } from '@/lib/i18n'
import { SepareImage } from '../SepareImage'
import { Body } from '../Body'
import { AudioBlock } from '../ArticleBlocks'
import { TopicPills } from '../TopicPills'
import { Icon } from '../brand/Icons'
import { formatDate } from './BlogArchive'

type Person = NonNullable<NonNullable<NonNullable<PostResult>['byline']>[number]['person']>

/** A members-only story's free opening: the blocks before its second heading (all of them when it has fewer). */
function freeBlocks(body: NonNullable<PostResult>['body']): number {
  const headings = (body ?? []).map((b, i) => ((b as { style?: string }).style?.startsWith('h') ? i : -1)).filter((i) => i >= 0)
  return headings[1] ?? body?.length ?? 0
}

/** "A", "A and B", "A, B and C", with links to the people's pages. */
function People({ people, and }: { people: Person[]; and: string }) {
  return <>{people.map((p, i) => (
    <span key={p._id}>
      {i > 0 && (i === people.length - 1 ? ` ${and} ` : ', ')}
      {p.href ? <Link href={p.href}><strong>{p.name}</strong></Link> : <strong>{p.name}</strong>}
    </span>
  ))}</>
}

export async function PostView({ route, post }: { route: ResolvedRoute; post: NonNullable<PostResult> }) {
  const c = await getCopy(route.lang)
  const categories = [post.category, ...(post.categories ?? []).filter((x) => x?._id !== post.category?._id)]
    .filter((x): x is NonNullable<typeof x> & { title: string } => !!x?.title)
  // Images carry no text for stega: data-separe tells the visual-editing overlay which field to open.
  const field = createDataAttribute({ projectId, dataset, studioUrl, id: post._id, type: 'post' })
  const updated = post.updatedAt && post.updatedAt.slice(0, 10) !== post.publishedAt.slice(0, 10)
  // The byline in order: the authors (the first is the lead author), then the other credits grouped by role.
  const credits = (post.byline ?? []).filter((x): x is typeof x & { person: Person } => !!x.person)
  const authors = credits.filter((x) => x.role === 'author').map((x) => x.person)
  const others = [...new Set(credits.filter((x) => x.role !== 'author').map((x) => x.role))].map((role) => ({ role, people: credits.filter((x) => x.role === role).map((x) => x.person) }))
  const roleTitle: Record<string, string> = { photos: c('blog.role.photos'), editing: c('blog.role.editing'), contributor: c('blog.role.contributor') }
  // The authors' portraits, overlapping (the lead author first).
  const avatars = authors.filter((a) => a.avatar?.asset).slice(0, 3).map((a) => ({ id: a._id, src: urlFor(a.avatar!).width(88).height(88).fit('crop').url() }))
  // AI disclosure (EU AI Act Art. 50(4)): a line for every post an AI agent wrote or changed, reviewed or not.
  const ai = aiDisclosure(post._ai, { locale: route.tag, text: { generatedText: c('blog.aiGenerated'), assistedText: c('blog.aiAssisted'),
    reviewedText: c('blog.aiReviewed', { date: '{date}' }), unreviewedText: c('blog.aiUnreviewed') } })
  return (
    <article className="post" lang={post._lang}>
      <header className="post-head">
        <div className="wrap wrap--narrow">
          {/* The categories, the primary one first, each a link to its category page (/categories/{slug}). */}
          {categories.length > 0 && (
            <p className="eyebrow eyebrow--split post-cats">
              {categories.map((cat) => (
                <span key={cat._id} style={{ color: cat.color ?? undefined }}>{cat.href ? <Link href={cat.href}>{cat.title}</Link> : cat.title}</span>
              ))}
            </p>
          )}
          <h1 className="h1">{post.title}</h1>
          {post.excerpt && <p className="lead">{post.excerpt}</p>}
          <div className="post-meta">
            {avatars.length > 0 && <span className="post-meta__faces" aria-hidden="true">{avatars.map((a) => <img key={a.id} src={a.src} alt="" width={44} height={44} />)}</span>}
            <div className="post-meta__text">
              <p className="post-meta__by">
                {authors.length > 0 && <span>{c('blog.by', { name: '' })}<People people={authors} and={c('blog.and')} /></span>}
                {others.map((o) => <span key={o.role}>{roleTitle[o.role] ?? o.role}: <People people={o.people} and={c('blog.and')} /></span>)}
              </p>
              <p className="post-meta__when">
                <time dateTime={post.publishedAt}>{formatDate(post.publishedAt, route.tag)}</time>
                {updated && <span>{c('blog.updated', { date: formatDate(post.updatedAt, route.tag) })}</span>}
              </p>
            </div>
          </div>
          {ai && <p className="post-ai" data-ai={ai.generated}><span className="post-ai__tag">{c('blog.aiLabel')}</span><span>{ai.text}</span></p>}
        </div>
      </header>
      {post.mainImage?.asset && (
        <div className="wrap">
          <div className="post-cover">
            <SepareImage src={urlFor(post.mainImage).width(1600).height(800).fit('crop').url()} alt={stegaClean(post.mainImage.alt ?? '')} width={1600} height={800}
              sizes="(max-width: 1280px) 100vw, 1200px" placeholder={post.mainImage.lqip ? 'blur' : 'empty'} blurDataURL={post.mainImage.lqip ?? undefined} priority
              data-separe={field('mainImage')} />
          </div>
        </div>
      )}
      <div className="wrap wrap--narrow post-body">
        <AudioBlock value={post.audio} />
        {/* A live blog's updates, newest first (the SEO plugin marks them up as the LiveBlogPosting's liveBlogUpdate). */}
        {!!post.liveUpdates?.length && (
          <section className="post-live" aria-labelledby="live">
            <h2 id="live" className="label">{c('blog.live')}</h2>
            <ol>{post.liveUpdates.map((u) => (
              <li key={u._key}>
                <time dateTime={u.time ?? undefined}>{u.time ? new Date(u.time).toLocaleTimeString(route.tag, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) : ''}</time>
                <strong>{u.headline}</strong>{u.text && <p>{u.text}</p>}
              </li>
            ))}</ol>
          </section>
        )}
        {post.isAccessibleForFree === false ? (
          // A members-only story: the opening (before the second heading) is free; the rest is in the paywalled section
          // whose class the SEO plugin names in the NewsArticle (Structured data › Paywalled section class: .paywall).
          <div className="prose">
            <Body value={post.body?.slice(0, freeBlocks(post.body))} locale={route.tag} guideHref={(slug) => localePath(route.site, route.lang, `/guide/${slug}`)} />
            <p className="post-members">{c('blog.members')}</p>
            <div className="paywall"><Body value={post.body?.slice(freeBlocks(post.body))} locale={route.tag} guideHref={(slug) => localePath(route.site, route.lang, `/guide/${slug}`)} /></div>
          </div>
        ) : (
          <div className="prose"><Body value={post.body} locale={route.tag} guideHref={(slug) => localePath(route.site, route.lang, `/guide/${slug}`)} /></div>
        )}
        {/* The corrections and updates log (options.corrections), newest first: "Correction, 2 November 2026: …". */}
        {!!post.corrections?.length && (
          <aside className="post-corrections" aria-labelledby="corrections">
            <h2 id="corrections" className="label">{c('blog.corrections')}</h2>
            <ul>{post.corrections.map((n) => (
              <li key={n._key} data-kind={n.kind}>
                <strong>{c(n.kind === 'update' ? 'blog.update' : n.kind === 'clarification' ? 'blog.clarification' : 'blog.correction', { date: formatDate(n.date, route.tag) })}:</strong> {n.text}
              </li>
            ))}</ul>
          </aside>
        )}
        <footer className="post-foot">
          <TopicPills topics={post.topics} />
          {!!post.tags?.length && <p className="tags">{post.tags.map((t) => `#${t}`).join(' ')}</p>}
          {authors.map((a) => (
            <aside key={a._id} className="author-box author" aria-label={authors.length > 1 ? `${c('blog.author')}: ${a.name}` : c('blog.author')}>
              {a.avatar?.asset ? <SepareImage src={urlFor(a.avatar).width(144).height(144).fit('crop').url()} alt="" width={72} height={72} /> : <span />}
              <div>
                <strong>{a.name}</strong>{a.country?.flag && <span aria-label={a.country.title ?? undefined}> {a.country.flag}</span>}
                {a.role && <p className="label">{a.role}</p>}
                {a.bio && <p>{a.bio}</p>}
                {/* The author page: the public profile and every post, co-authored ones included (components/views/AuthorViews.tsx). */}
                {a.href && <p><Link href={a.href}>{c('authors.more', { name: a.name ?? '' })}</Link></p>}
              </div>
            </aside>
          ))}
          {post.related.some((r) => r.href) && (
            <nav aria-labelledby="related">
              <h2 id="related" className="label">{c('blog.related')}</h2>
              <ul className="related">{post.related.filter((r) => r.href).map((r) => <li key={r._id}><Link href={r.href!}>{r.title}<Icon name="arrow" /></Link></li>)}</ul>
            </nav>
          )}
        </footer>
      </div>
    </article>
  )
}
