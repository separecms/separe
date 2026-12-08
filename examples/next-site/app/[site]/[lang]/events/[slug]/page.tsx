// /events/content-summit-2026: the demo's "Content Summit 2026" (type fieldShowcase, the document that uses every field
// type) as an event page with the registration form. An app route like /contact, built from the same section styles as
// the page builder: a hero on the cover image, key facts, the speakers (with an author's portrait where a speaker is one),
// the agenda as a timeline, a video field (<Video>) next to an embed, an audio field with chapters, a photo mosaic, a
// quote, the venue on a map (point and polygon), a code field (<Code>), social posts (<SocialEmbed>), questions, a file
// (the PDF programme) and the form, which sends this page's document as its `event` reference (a hidden input).
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { appSwitcher, languageOf, localePath } from '@/lib/i18n'
import { cacheTag, fetchContent, fileUrl } from '@/lib/separe'
import { EVENT } from '@/lib/queries'
import { getCopy } from '@/lib/copy'
import { SiteHeader } from '@/components/SiteHeader'
import { Body } from '@/components/Body'
import { AudioBlock, CodeBlock, Embed, Gallery, VideoBlock } from '@/components/ArticleBlocks'
import { MapShape } from '@/components/MapShape'
import { FormBlock } from '@/components/forms/FormBlock'
import { Fill } from '@/components/sections/shared'
import { Icon } from '@/components/brand/Icons'

type Params = { site: string; lang: string; slug: string }
type Props = { params: Promise<Params> }

// Rendered on the first request, then cached and regenerated like the CMS pages (cache tags, every five minutes).
export const revalidate = 300

const load = ({ lang, slug }: Params) => fetchContent({ query: EVENT, params: { lang, slug }, tags: [cacheTag('type:fieldShowcase'), cacheTag('type:author')], requestTag: 'events.event' })

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const event = await load(await params)
  return event ? { title: event.title, description: event.summary ?? undefined } : {}
}

export default async function EventPage({ params }: Props) {
  const p = await params
  if (p.site !== 'main' || !languageOf(p.site, p.lang)) notFound()
  const [event, c] = await Promise.all([load(p), getCopy(p.lang)])
  if (!event) notFound()
  const path = localePath(p.site, p.lang, `/events/${p.slug}`)
  const tag = languageOf(p.site, p.lang)!.tag
  const tz = 'Europe/Bratislava'
  const date = event.startsAt ? new Date(event.startsAt).toLocaleDateString(tag, { dateStyle: 'long', timeZone: tz }) : event.eventDate
  const time = event.startsAt ? new Date(event.startsAt).toLocaleTimeString(tag, { timeStyle: 'short', timeZone: tz }) : null
  const programme = event.brochure && fileUrl(event.brochure)
  const price = event.ticket?.price ?? event.price
  const quote = event.quotes?.[0]
  return (
    <>
      <SiteHeader site={p.site} lang={p.lang} switcher={appSwitcher(p.site, p.lang, `/events/${p.slug}`)} />
      <main id="main" tabIndex={-1} className="event">
        <section className="hero hero--background">
          <div className="hero__media"><Fill image={event.cover} width={2000} sizes="100vw" priority decorative /></div>
          <div className="hero__shade" />
          <div className="wrap">
            <p className="eyebrow">{date}{event.venue?.address && ` · ${event.venue.address}`}</p>
            <h1 className="display">{event.title}</h1>
            {event.summary && <p className="lead">{event.summary}</p>}
            <div className="actions">
              <a className="btn btn--primary btn--lg" href="#form-eventRegistration">{c('event.register', { title: event.title })}<Icon name="arrow" /></a>
              {programme && <a className="btn btn--ghost btn--lg" href={programme} download={event.brochure?.originalFilename ?? undefined}><Icon name="download" />{c('event.programme')}</a>}
            </div>
          </div>
        </section>

        <section className="sec rails first" aria-label={c('event.facts')}>
          <div className="wrap">
            <div className="prose"><Body value={event.body} /></div>
            <dl className="facts">
              <div><dt>{c('event.date')}</dt><dd>{date}</dd></div>
              {(event.opensAt || time) && <div><dt>{c('event.doors')}</dt><dd>{event.opensAt ?? time}</dd></div>}
              {event.details?.capacity != null && <div><dt>{c('event.capacity')}</dt><dd>{event.details.capacity}{event.details.room && ` · ${event.details.room}`}</dd></div>}
              {price != null && <div><dt>{c('event.price')}</dt><dd>€{price}{event.ticket?.tier && ` · ${event.ticket.tier}`}</dd></div>}
            </dl>
          </div>
        </section>

        {!!event.speakers?.length && (
          <section className="sec rails sec--alt" aria-labelledby="speakers">
            <div className="wrap">
              <div className="sec-head"><p className="eyebrow">{c('event.lineup')}</p><h2 id="speakers" className="h2">{c('event.speakers')}</h2></div>
              <ul className="grid grid--4">
                {event.speakers.map((s) => (
                  <li key={s._key}><div className="card person">
                    <div className="person__photo"><Fill image={s.avatar} width={600} sizes="(max-width: 600px) 100vw, 300px" decorative /></div>
                    <h3 className="h3">{s.name}</h3>{s.role && <p className="person__role">{s.role}</p>}
                  </div></li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {!!event.agenda?.length && (
          <section className="sec rails" aria-labelledby="agenda">
            <div className="wrap timeline">
              <div className="sec-head"><p className="eyebrow">{date}</p><h2 id="agenda" className="h2">{c('event.agenda')}</h2></div>
              <ol className="tl">{event.agenda.map((a) => <li key={a._key}><span className="label">{a.time}</span><strong>{a.topic}</strong></li>)}</ol>
            </div>
          </section>
        )}

        {(event.clip || event.video?.url) && (
          <section className="sec rails" aria-labelledby="watch">
            <div className="wrap media-text">
              <div className="media-text__text">
                <h2 id="watch" className="h2">{c('event.video')}</h2>
                {event.video?.url && <div style={{ marginTop: 24 }}><Embed value={{ ...event.video, url: event.video.url }} locale={tag} /></div>}
              </div>
              {event.clip && <div className="media-text__media media-text__media--video"><VideoBlock value={event.clip} /></div>}
            </div>
          </section>
        )}

        {event.episode && (
          <section className="sec rails sec--alt" aria-labelledby="listen">
            <div className="wrap podcast">
              <div className="sec-head"><h2 id="listen" className="h2">{c('event.audio')}</h2></div>
              <AudioBlock value={event.episode} />
            </div>
          </section>
        )}

        {!!event.photos?.length && <section className="sec rails" aria-label={c('event.photos')}><div className="wrap"><Gallery images={event.photos} display="grid" /></div></section>}

        {quote?.quote && (
          <section className="sec rails"><div className="wrap"><figure className="quote-single"><blockquote>{quote.quote}</blockquote>{quote.by && <figcaption className="byline"><div><strong>{quote.by}</strong></div></figcaption>}</figure></div></section>
        )}

        {(event.area || event.venue) && (
          <section className="sec rails sec--alt" aria-labelledby="venue">
            <div className="wrap location">
              <div>
                <p className="eyebrow">{c('event.venue')}</p>
                <h2 id="venue" className="h2">{event.venue?.address ?? event.title}</h2>
                {event.opensAt && <p className="location__hours">{c('event.doorsAt', { time: event.opensAt })}</p>}
              </div>
              <MapShape geometry={event.area} marker={event.venue ? { ...event.venue, label: event.venue.address } : null} title={event.venue?.address ?? event.title} />
            </div>
          </section>
        )}

        {event.snippet?.code && (
          <section className="sec rails" aria-labelledby="code">
            <div className="wrap media-text">
              <div className="media-text__text"><p className="eyebrow">{c('event.workshop')}</p><h2 id="code" className="h2">{c('event.code')}</h2></div>
              <CodeBlock value={event.snippet} />
            </div>
          </section>
        )}

        {!!event.posts?.length && (
          <section className="sec rails" aria-labelledby="social">
            <div className="wrap">
              <div className="sec-head"><h2 id="social" className="h2">{c('event.posts')}</h2></div>
              <div className="social-posts">{event.posts.map((post) => <Embed key={post._key} value={withoutNulls(post)} locale={tag} />)}</div>
            </div>
          </section>
        )}

        {!!event.faq?.length && (
          <section className="sec rails" aria-labelledby="faq">
            <div className="wrap faq">
              <div className="sec-head"><h2 id="faq" className="h2">{c('event.faq')}</h2></div>
              <div className="faq__list">
                {event.faq.map((q) => <details key={q._key} className="faq__item"><summary>{q.question}<span className="faq__icon" aria-hidden="true" /></summary><p className="faq__a">{q.answer}</p></details>)}
              </div>
            </div>
          </section>
        )}

        <section className="sec rails sec--alt form-sec">
          <div className="wrap"><FormBlock form="eventRegistration" title={c('event.register', { title: event.title })} page={path} site={p.site} lang={p.lang} refs={{ event: event._id }} /></div>
        </section>
      </main>
    </>
  )
}

/** Projections give null for missing fields; the embed card takes undefined. */
function withoutNulls<T extends Record<string, unknown>>(o: T) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null)) as { [K in keyof T]: Exclude<T[K], null> }
}

