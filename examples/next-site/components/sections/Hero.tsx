// The hero, in four variants: centered (on the brand's grid and arches), split (the image in a browser frame), a
// background image, and a video background (muted and looping, its image the poster; still for reduced motion).
import { resolveVideo, type VideoValue } from 'separe/video'
import { videoOptions } from '@/lib/separe'
import { CtaLink, Fill, type Ctx, type Of } from './shared'
import { BackgroundVideo } from './BackgroundVideo'

/** The backdrop of separe.dev's hero: a faint grid, the mark's arches and a soft cobalt glow. Decoration only. */
function Backdrop() {
  const radii = [180, 300, 420, 540, 660, 780]
  return (
    <div className="hero__bg" aria-hidden="true">
      <div className="hero__grid" />
      <div className="hero__glow" />
      <svg className="hero__arches" viewBox="0 0 1600 700" preserveAspectRatio="xMidYMax slice">
        {radii.map((r) => <path key={r} d={`M${800 - r} 700V${700 - r * 0.55}a${r} ${r} 0 0 1 ${2 * r} 0V700`} />)}
      </svg>
    </div>
  )
}

export function Hero({ s, first, ...ctx }: { s: Of<'hero'>; first: boolean } & Ctx) {
  const variant = s.variant ?? 'centered'
  const H = first ? 'h1' : 'h2'
  const text = (
    <div className="hero__text">
      {s.eyebrow && <p className="eyebrow">{s.eyebrow}</p>}
      <H className="display">{s.heading}</H>
      {s.subheading && <p className="lead">{s.subheading}</p>}
      {(s.cta?.href || s.secondary?.href) && (
        <div className="actions">
          <CtaLink cta={s.cta} {...ctx} className="btn--lg" />
          <CtaLink cta={s.secondary} {...ctx} ghost className="btn--lg" />
        </div>
      )}
    </div>
  )
  if (variant === 'split') {
    return (
      <section className="hero hero--split">
        <Backdrop />
        <div className="wrap hero__in">
          {text}
          {s.image?.asset && (
            <div className="frame">
              <div className="frame__view"><Fill image={s.image} width={1400} sizes="(max-width: 900px) 100vw, 640px" priority={first} /></div>
            </div>
          )}
        </div>
      </section>
    )
  }
  if (variant === 'background' || variant === 'video') {
    const video = variant === 'video' ? resolveVideo(s.clip as VideoValue | null, videoOptions) : null
    return (
      <section className={`hero hero--${variant}`}>
        <div className="hero__media">
          <Fill image={s.image} width={2000} sizes="100vw" priority={first} decorative />
          {video?.kind === 'video' && <BackgroundVideo src={video.src} type={video.type} poster={video.poster} />}
        </div>
        <div className="hero__shade" />
        <div className="wrap">{text}</div>
      </section>
    )
  }
  return (
    <section className="hero hero--centered">
      <Backdrop />
      <div className="wrap">{text}</div>
    </section>
  )
}
