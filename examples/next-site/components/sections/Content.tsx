// Content sections: features (a grid of cards with icons, or numbered rows), stats (a row, or the cobalt band), a
// timeline or numbered steps, FAQ (questions that open), the team (from author profiles), a location with a map, and
// rich text.
import Link from 'next/link'
import { urlFor } from '@/lib/separe'
import { Body } from '../Body'
import { MapShape } from '../MapShape'
import { SepareImage } from '../SepareImage'
import { FeatureIcon, Icon } from '../brand/Icons'
import { CtaLink, Fill, SectionHead, headingId, type Ctx, type Of } from './shared'

const cols = (n: number) => (n % 4 === 0 ? 'grid--4' : n === 2 ? 'grid--2' : 'grid--3')

export function Features({ s }: { s: Of<'features'> }) {
  const items = s.items ?? []
  const id = headingId(s._key)
  if (s.variant === 'list') {
    return (
      <section className="sec rails" aria-labelledby={id}>
        <div className="wrap feature-list">
          <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} />
          <ol className="rows">
            {items.map((i) => <li key={i._key}>{i.icon && <FeatureIcon name={i.icon} />}<div><strong>{i.title}</strong>{i.text && <p>{i.text}</p>}</div></li>)}
          </ol>
        </div>
      </section>
    )
  }
  return (
    <section className="sec rails sec--alt" aria-labelledby={id}>
      <div className="wrap">
        <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} split={!!s.intro} />
        <ul className={`grid ${cols(items.length)}`}>
          {items.map((i) => (
            <li key={i._key}><div className="card"><FeatureIcon name={i.icon} /><h3 className="h3">{i.title}</h3>{i.text && <p>{i.text}</p>}</div></li>
          ))}
        </ul>
      </div>
    </section>
  )
}

export function Stats({ s }: { s: Of<'stats'> }) {
  const id = headingId(s._key)
  const items = s.items ?? []
  return (
    <section className={s.variant === 'band' ? 'sec band' : 'sec rails'} aria-labelledby={s.heading ? id : undefined}>
      <div className="wrap">
        <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} />
        <ul className="stats" style={{ '--n': Math.max(2, items.length) } as React.CSSProperties}>
          {items.map((i) => <li key={i._key}><span className="stat__v">{i.value}</span><span className="stat__l">{i.label}</span>{i.text && <p className="stat__t">{i.text}</p>}</li>)}
        </ul>
      </div>
    </section>
  )
}

export function Steps({ s }: { s: Of<'steps'> }) {
  const id = headingId(s._key)
  const items = s.items ?? []
  if (s.variant === 'steps') {
    return (
      <section className="sec rails" aria-labelledby={id}>
        <div className="wrap">
          <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} />
          <ol className={`grid steps ${cols(items.length)}`}>
            {items.map((i, n) => (
              <li key={i._key}><div className="card"><span className="step__n" aria-hidden="true">{String(n + 1).padStart(2, '0')}</span>
                {i.label && <p className="label">{i.label}</p>}<h3 className="h3">{i.title}</h3>{i.text && <p>{i.text}</p>}</div></li>
            ))}
          </ol>
        </div>
      </section>
    )
  }
  return (
    <section className="sec rails" aria-labelledby={id}>
      <div className="wrap timeline">
        <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} />
        <ol className="tl">
          {items.map((i) => <li key={i._key}>{i.label && <span className="label">{i.label}</span>}<strong>{i.title}</strong>{i.text && <p>{i.text}</p>}</li>)}
        </ol>
      </div>
    </section>
  )
}

export function Faq({ s }: { s: Of<'faq'> }) {
  const id = headingId(s._key)
  return (
    <section className="sec rails" aria-labelledby={id}>
      <div className={s.variant === 'stacked' ? 'wrap faq faq--stacked' : 'wrap faq'}>
        <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} />
        <div className="faq__list">
          {(s.items ?? []).map((i) => (
            <details key={i._key} className="faq__item">
              <summary>{i.question}<span className="faq__icon" aria-hidden="true" /></summary>
              <p className="faq__a">{i.answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}

export function Team({ s }: { s: Of<'team'> }) {
  const id = headingId(s._key)
  const people = (s.people ?? []).filter((p): p is NonNullable<typeof p> => !!p)
  return (
    <section className="sec rails" aria-labelledby={id}>
      <div className="wrap">
        <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} />
        {s.variant === 'list' ? (
          <ul className="people-list">
            {people.map((p) => (
              <li key={p._id}>
                {p.avatar?.asset && <SepareImage src={urlFor(p.avatar).width(128).height(128).fit('crop').url()} alt="" width={64} height={64} />}
                <div><strong>{p.name}</strong><p className="person__role">{p.role}</p></div>
                {p.bio && <p className="soft">{p.bio}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <ul className={`grid ${cols(people.length === 6 ? 3 : people.length)}`}>
            {people.map((p) => (
              <li key={p._id}>
                <div className="card person">
                  <div className="person__photo"><Fill image={p.avatar} width={600} sizes="(max-width: 600px) 100vw, 360px" decorative /></div>
                  <h3 className="h3">{p.name}{p.country?.flag && <span aria-label={p.country.title ?? undefined}> {p.country.flag}</span>}</h3>
                  {p.role && <p className="person__role">{p.role}</p>}
                  {p.bio && <p className="person__bio">{p.bio}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

export function Location({ s, site, lang }: { s: Of<'location'> } & Ctx) {
  const id = headingId(s._key)
  const venue = s.venue as { lat?: number; lng?: number; address?: string } | null
  return (
    <section className="sec rails sec--alt" aria-labelledby={id}>
      <div className="wrap location">
        <div>
          {s.eyebrow && <p className="eyebrow">{s.eyebrow}</p>}
          <h2 id={id} className="h2">{s.heading}</h2>
          {s.intro && <p className="sec-lead">{s.intro}</p>}
          {s.address && <address>{s.address}</address>}
          {s.hours && <p className="location__hours">{s.hours}</p>}
          {s.cta?.href && <div className="actions"><CtaLink cta={s.cta} site={site} lang={lang} /></div>}
        </div>
        <div className="location__media">
          {s.image?.asset && <div className="location__photo"><Fill image={s.image} width={1200} sizes="(max-width: 900px) 100vw, 640px" /></div>}
          {venue?.lat != null && venue.lng != null && (
            <MapShape marker={{ lat: venue.lat, lng: venue.lng, label: venue.address ?? s.heading ?? undefined }} title={venue.address ?? s.heading ?? ''} />
          )}
        </div>
      </div>
    </section>
  )
}

export function RichText({ s, lang }: { s: Of<'richText'>; lang: string }) {
  return <section className="sec rails"><div className="wrap"><div className="prose"><Body value={s.content} locale={lang} /></div></div></section>
}

/** A page's subpages as cards (a parent page of the tree lists its children). */
export function Subpages({ items, title }: { items: { _id: string; title: string | null; href: string | null }[]; title: string }) {
  const list = items.filter((p) => p.href)
  if (!list.length) return null
  return (
    <section className="sec rails" aria-label={title}>
      <div className="wrap">
        <ul className="subpages">{list.map((p) => <li key={p._id}><Link href={p.href!}>{p.title}<Icon name="arrow" /></Link></li>)}</ul>
      </div>
    </section>
  )
}
