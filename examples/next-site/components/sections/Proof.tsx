// Social proof and conversion: the logo strip, testimonials (one large quote or cards), pricing (one plan on the cobalt
// field) and the call to action (the cobalt field, or a quiet card).
import { fileUrl, urlFor } from '@/lib/separe'
import { SepareImage } from '../SepareImage'
import { Icon } from '../brand/Icons'
import { CtaLink, SectionHead, headingId, type Ctx, type Of } from './shared'

export function LogoStrip({ s }: { s: Of<'logoStrip'> }) {
  const logos = (s.logos ?? []).filter((l) => l.image?.asset)
  const id = headingId(s._key)
  const grid = s.variant === 'grid'
  return (
    <section className={grid ? 'sec rails' : 'sec sec--tight'} aria-labelledby={s.heading ? id : undefined} style={grid ? undefined : { borderTop: '1px solid var(--line)' }}>
      <div className="wrap">
        {s.heading && (grid ? <SectionHead heading={s.heading} id={id} center /> : <p id={id} className="logo-strip__head">{s.heading}</p>)}
        <ul className={grid ? 'logos logos--grid' : 'logos'}>
          {logos.map((l) => {
            // An SVG logo is served as is (no resizing), so it stays sharp at any size.
            const img = <img src={urlFor(l.image!).url()} alt={l.name} height={28} />
            return <li key={l._key}>{l.url ? <a href={l.url} rel="noopener noreferrer">{img}</a> : img}</li>
          })}
        </ul>
      </div>
    </section>
  )
}

function Byline({ name, role, avatar, size }: { name: string | null; role: string | null; avatar: { asset?: { _ref: string } | null } | null; size: number }) {
  return (
    <figcaption className="byline">
      {avatar?.asset && <SepareImage src={urlFor(avatar as never).width(size * 2).height(size * 2).fit('crop').url()} alt="" width={size} height={size} />}
      <div><strong>{name}</strong>{role && <span>{role}</span>}</div>
    </figcaption>
  )
}

export function Quotes({ s }: { s: Of<'quotes'> }) {
  const items = s.items ?? []
  const id = headingId(s._key)
  if (s.variant === 'single' || items.length === 1) {
    const q = items[0]
    if (!q) return null
    return (
      <section className="sec rails" aria-labelledby={s.heading ? id : undefined}>
        <div className="wrap">
          <SectionHead eyebrow={s.eyebrow} heading={s.heading} id={id} />
          <figure className="quote-single"><blockquote>{q.text}</blockquote><Byline name={q.name} role={q.role} avatar={q.avatar} size={52} /></figure>
        </div>
      </section>
    )
  }
  return (
    <section className="sec rails sec--alt" aria-labelledby={id}>
      <div className="wrap">
        <SectionHead eyebrow={s.eyebrow} heading={s.heading} id={id} />
        <ul className={`grid ${items.length === 2 ? 'grid--2' : 'grid--3'}`}>
          {items.map((q) => <li key={q._key}><figure className="card quote-card"><blockquote>{q.text}</blockquote><Byline name={q.name} role={q.role} avatar={q.avatar} size={40} /></figure></li>)}
        </ul>
      </div>
    </section>
  )
}

export function Pricing({ s, site, lang, featuredLabel, downloadLabel }: { s: Of<'pricing'>; featuredLabel: string; downloadLabel: string } & Ctx) {
  const id = headingId(s._key)
  const plans = s.plans ?? []
  const download = s.download ? fileUrl(s.download) : null
  return (
    <section className="sec rails" aria-labelledby={id}>
      <div className="wrap">
        <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.intro} id={id} split={!!s.intro} />
        <ul className="plans" style={{ '--n': plans.length } as React.CSSProperties}>
          {plans.map((p) => (
            <li key={p._key} className={p.featured ? 'plan plan--featured' : 'plan'}>
              <h3 className="plan__name">{p.name}{p.featured && <span className="plan__tag">{featuredLabel}</span>}</h3>
              <p className="plan__price"><span className="plan__amount">{p.price}</span>{p.unit && <span className="plan__unit">{p.unit}</span>}</p>
              {p.text && <p className="plan__text">{p.text}</p>}
              {!!p.features?.length && <ul className="plan__list">{p.features.map((f) => <li key={f}><Icon name="check" />{f}</li>)}</ul>}
              <CtaLink cta={p.cta} site={site} lang={lang} ghost={!p.featured} />
            </li>
          ))}
        </ul>
        {(s.note || download) && (
          <div className="plans__foot">
            {s.note && <p>{s.note}</p>}
            {download && <a className="link" href={download} download={s.download?.originalFilename ?? undefined}><Icon name="download" />{downloadLabel}</a>}
          </div>
        )}
      </div>
    </section>
  )
}

export function CallToAction({ s, site, lang }: { s: Of<'callToAction'> } & Ctx) {
  const id = headingId(s._key)
  if (s.variant === 'card') {
    return (
      <section className="sec rails" aria-labelledby={id}>
        <div className="wrap">
          <div className="cta-card">
            <h2 id={id} className="h2">{s.heading}</h2>
            {s.text && <p>{s.text}</p>}
            {(s.primary?.href || s.secondary?.href) && <div className="actions"><CtaLink cta={s.primary} site={site} lang={lang} /><CtaLink cta={s.secondary} site={site} lang={lang} ghost /></div>}
          </div>
        </div>
      </section>
    )
  }
  return (
    <section className="sec rails" aria-labelledby={id}>
      <div className="wrap">
        <div className="cta-field">
          <svg className="cta-arches" viewBox="0 0 400 260" aria-hidden="true">{[60, 110, 160, 210].map((r) => <path key={r} d={`M${200 - r} 260V${260 - r * 0.55}a${r} ${r} 0 0 1 ${2 * r} 0V260`} />)}</svg>
          <div><h2 id={id} className="h2">{s.heading}</h2>{s.text && <p>{s.text}</p>}</div>
          <div className="actions"><CtaLink cta={s.primary} site={site} lang={lang} className="btn--lg" /><CtaLink cta={s.secondary} site={site} lang={lang} ghost className="btn--lg" /></div>
        </div>
      </div>
    </section>
  )
}
