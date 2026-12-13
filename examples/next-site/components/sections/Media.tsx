// Media sections: media and text (an image in a well, or a video with controls), the gallery (a mosaic or a carousel),
// a video, an audio player (a podcast episode with its cover and chapters) and an embed card.
import type { VideoValue } from 'separe/video'
import type { AudioValue } from 'separe/audio'
import { imagePoints } from 'separe/image'
import { urlFor } from '@/lib/separe'
import { SepareImage } from '../SepareImage'
import { AudioBlock, Embed, Gallery, VideoBlock } from '../ArticleBlocks'
import { Icon } from '../brand/Icons'
import { CtaLink, SectionHead, headingId, type Ctx, type Of } from './shared'
import Link from 'next/link'
import { localizeHref } from '@/lib/i18n'

export function MediaText({ s, site, lang }: { s: Of<'mediaText'> } & Ctx) {
  const id = headingId(s._key)
  const video = s.variant === 'video' && s.clip ? s.clip as VideoValue : null
  const href = s.cta?.href ? localizeHref(site, lang, s.cta.href) : null
  return (
    <section className="sec rails" aria-labelledby={id}>
      <div className={`wrap media-text${s.reverse ? ' media-text--reverse' : ''}`}>
        <div className="media-text__text">
          {s.eyebrow && <p className="eyebrow">{s.eyebrow}</p>}
          <h2 id={id} className="h2">{s.heading}</h2>
          {s.text && <p>{s.text}</p>}
          {!!s.points?.length && <ul className="checks">{s.points.map((p) => <li key={p}>{p}</li>)}</ul>}
          {href && s.cta?.label && <Link className="link" href={href}>{s.cta.label}<Icon name="arrow" /></Link>}
        </div>
        {video ? (
          <div className="media-text__media media-text__media--video"><VideoBlock value={video} /></div>
        ) : s.image?.asset ? (
          <div className="media-text__media">
            <div className="points-figure">
              <SepareImage src={urlFor(s.image).width(1400).url()} alt={s.image.alt ?? ''} width={s.image.dimensions?.width ?? 1600} height={s.image.dimensions?.height ?? 1000}
                sizes="(max-width: 900px) 100vw, 640px" placeholder={s.image.lqip ? 'blur' : 'empty'} blurDataURL={s.image.lqip ?? undefined} />
              <ImagePoints image={s.image} site={site} lang={lang} />
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}

/**
 * TES-573: the points of an image (a lookbook): numbered links placed on the picture with separe/image's imagePoints(),
 * which maps each point (stored relative to the whole image) through the crop. The label shows on hover and focus.
 */
function ImagePoints({ image, site, lang }: { image: NonNullable<Of<'mediaText'>['image']> } & Ctx) {
  const points = imagePoints(image).filter((p) => p.visible && p.href)
  if (!points.length) return null
  return (
    <ol className="points" aria-label="Points on the image">
      {points.map((p, i) => (
        <li key={p._key} className="point" style={p.style}>
          <Link className="point__link" href={localizeHref(site, lang, p.href!)} aria-label={p.label || `Point ${i + 1}`}>{i + 1}</Link>
          {p.label && <span className="point__label" aria-hidden="true">{p.label}</span>}
        </li>
      ))}
    </ol>
  )
}

export function GallerySection({ s }: { s: Of<'gallery'> }) {
  return <section className="sec rails"><div className="wrap"><Gallery images={s.images} display={s.display} /></div></section>
}

/** The `video` section: an uploaded file (served with Range support, so the browser can seek) or a link to a video. */
export function VideoSection({ s }: { s: Of<'video'> }) {
  const value = s.video?.url ? { asset: s.video, alt: s.caption ?? undefined, description: s.caption ?? undefined }
    : s.url ? { url: s.url, alt: s.caption ?? undefined, description: s.caption ?? undefined } : null
  return <section className="sec rails"><div className="wrap wrap--narrow"><VideoBlock value={value} /></div></section>
}

export function Podcast({ s, site, lang }: { s: Of<'podcast'> } & Ctx) {
  const id = headingId(s._key)
  return (
    <section className="sec rails sec--alt" aria-labelledby={id}>
      <div className="wrap podcast">
        <div>
          <SectionHead eyebrow={s.eyebrow} heading={s.heading} intro={s.text} id={id} />
          <CtaLink cta={s.cta} site={site} lang={lang} ghost />
        </div>
        <AudioBlock value={s.episode as AudioValue | null} />
      </div>
    </section>
  )
}

export function EmbedSection({ s, lang }: { s: Of<'embed'>; lang: string }) {
  if (!s.url) return null
  return (
    <section className="sec rails">
      <div className="wrap"><div className="embed-sec"><Embed value={{ url: s.url, provider: s.provider ?? undefined, title: s.embedTitle ?? undefined }} locale={lang} /></div></div>
    </section>
  )
}
