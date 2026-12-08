// What every page builder section shares: its type from the query (lib/queries.ts, typed per `_type` by typegen), the
// call-to-action link, the section head (eyebrow, heading, intro) and an image that keeps the editor's hotspot in view.
import Link from 'next/link'
import { hotspotToObjectPosition } from 'separe/image'
import type { PageResult } from '@/lib/separe.types'
import { urlFor } from '@/lib/separe'
import { localizeHref } from '@/lib/i18n'
import { SepareImage } from '../SepareImage'
import { Icon } from '../brand/Icons'

export type Section = NonNullable<NonNullable<PageResult>['sections']>[number]
export type Of<T extends Section['_type']> = Extract<Section, { _type: T }>
export type Ctx = { site: string; lang: string }
export type Cta = { label: string | null; href: string | null } | null
type ImageValue = { asset?: { _ref: string } | null; alt?: string | null; lqip?: string | null; hotspot?: unknown; crop?: unknown }

/** A button from a cta field. Editors type "/blog"; in another language that is the archive there (localizeHref). */
export function CtaLink({ cta, site, lang, ghost, className = '' }: { cta: Cta; ghost?: boolean; className?: string } & Ctx) {
  if (!cta?.href || !cta.label) return null
  const href = localizeHref(site, lang, cta.href)
  const external = /^https?:\/\//.test(href)
  return (
    <Link className={`btn ${ghost ? 'btn--ghost' : 'btn--primary'} ${className}`.trim()} href={href} {...(external ? { rel: 'noopener noreferrer' } : {})}>
      {cta.label}{!ghost && <Icon name="arrow" />}
    </Link>
  )
}

/** The head of a section: eyebrow (a mono label, no ornament), heading and intro. */
export function SectionHead({ eyebrow, heading, intro, id, center, split, as: H = 'h2' }: {
  eyebrow?: string | null; heading?: string | null; intro?: string | null; id?: string; center?: boolean; split?: boolean; as?: 'h1' | 'h2'
}) {
  if (!eyebrow && !heading && !intro) return null
  const title = <>{eyebrow && <p className="eyebrow">{eyebrow}</p>}{heading && <H id={id} className={H === 'h1' ? 'h1' : 'h2'}>{heading}</H>}</>
  if (split) return <div className="sec-head sec-head--split"><div>{title}</div>{intro && <p className="sec-lead">{intro}</p>}</div>
  return <div className={center ? 'sec-head sec-head--center' : 'sec-head'}>{title}{intro && <p className="sec-lead">{intro}</p>}</div>
}

/** An image filling its box: Separe resizes it, and the editor's hotspot becomes the CSS object-position. */
export function Fill({ image, width, sizes, priority, decorative }: { image: ImageValue | null | undefined; width: number; sizes: string; priority?: boolean; decorative?: boolean }) {
  if (!image?.asset) return null
  return (
    <SepareImage src={urlFor(image as never).width(width).url()} alt={decorative ? '' : image.alt ?? ''} fill priority={priority} sizes={sizes}
      placeholder={image.lqip ? 'blur' : 'empty'} blurDataURL={image.lqip ?? undefined}
      style={{ objectFit: 'cover', objectPosition: hotspotToObjectPosition(image as never) }} />
  )
}

/** A stable id for a section's heading (aria-labelledby). */
export const headingId = (key: string) => `s-${key}`
