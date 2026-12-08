// WS-G: a generated wireframe thumbnail for members without a preview image.
// The layout is inferred from the variant name (split, grid, banner…) and, failing that, from the member's
// field types (image + heading → split, array of objects → cards, rich text → paragraphs, …), so every
// section type still gets a recognisable, distinct picture instead of a generic icon.
import { memo, useState, type ReactNode } from 'react'
import type { MemberDef, MemberVariant, SchemaDef } from '@/lib/types'
import { kindOf, resolveFields, isPortableText } from '@/lib/schema'
import { cn } from '@/lib/utils'

type Layout = 'centered' | 'split' | 'background' | 'grid' | 'list' | 'banner' | 'card' | 'text' | 'gallery' | 'video' | 'image' | 'reference' | 'form'

const KEYWORDS: [RegExp, Layout][] = [
  [/background|overlay|cover|bleed|full/i, 'background'],
  [/split|left|right|side|media/i, 'split'],
  [/grid|cards|columns|tiles/i, 'grid'],
  [/list|rows|stack|steps|timeline/i, 'list'],
  [/banner|band|strip/i, 'banner'],
  [/card|box|panel/i, 'card'],
  [/cent(er|re)|minimal|simple|plain/i, 'centered'],
]
const HEADING = /^(heading|title|headline|name|label)$/i

export function layoutFor(member: MemberDef, schema: SchemaDef | undefined, variant?: MemberVariant): Layout {
  if (variant) for (const [re, l] of KEYWORDS) if (re.test(`${variant.value} ${variant.title ?? ''}`)) return l
  const kind = kindOf(member, schema)
  if (kind === 'image') return 'image'
  if (kind === 'reference') return 'reference'
  const fields = resolveFields(member, schema)
  const kinds = fields.map((f) => kindOf(f, schema))
  const has = (k: string) => kinds.includes(k)
  const heading = fields.some((f) => HEADING.test(f.name)) || has('string')
  const imageArrays = fields.filter((f) => f.type === 'array' && (f.of ?? []).every((m) => kindOf(m, schema) === 'image'))
  const objectArrays = fields.filter((f) => f.type === 'array' && !isPortableText(f) && (f.of ?? []).some((m) => kindOf(m, schema) === 'object'))
  const pt = fields.some((f) => isPortableText(f))
  const video = fields.some((f) => f.type === 'file' && String(f.options?.accept ?? '').includes('video')) || fields.some((f) => /video|embed|youtube/i.test(f.name))
  if (imageArrays.length && !objectArrays.length) return 'gallery'
  if (video) return 'video'
  if (objectArrays.length) return 'grid'
  if (pt) return 'text'
  if (has('image') && heading) return 'split'
  if (heading) return 'centered'
  return 'form'
}

// Primitives (viewBox 160×100). Colours come from the theme so thumbnails work in light and dark mode.
const Bar = ({ x, y, w, h = 4, o = 0.18, accent }: { x: number; y: number; w: number; h?: number; o?: number; accent?: boolean }) =>
  <rect x={x} y={y} width={w} height={h} rx={h / 2} className={accent ? 'fill-primary' : 'fill-foreground'} fillOpacity={accent ? 0.85 : o} />
const Heading = ({ x, y, w, center, light }: { x: number; y: number; w: number; center?: boolean; light?: boolean }) => (
  <>{[1, 0.62].map((f, i) => <rect key={i} x={center ? x + (w - w * f) / 2 : x} y={y + i * 7} width={w * f} height={5} rx={1.5} className={light ? 'fill-background' : 'fill-foreground'} fillOpacity={light ? 0.95 : 0.7} />)}</>
)
const Lines = ({ x, y, w, n, center, o = 0.16 }: { x: number; y: number; w: number; n: number; center?: boolean; o?: number }) => (
  <>{Array.from({ length: n }, (_, i) => { const f = [1, 0.9, 0.7, 0.84][i % 4]; return <Bar key={i} x={center ? x + (w - w * f) / 2 : x} y={y + i * 5} w={w * f} h={2.4} o={o} /> })}</>
)
const Button = ({ x, y, w = 22, ghost }: { x: number; y: number; w?: number; ghost?: boolean }) => ghost
  ? <rect x={x} y={y} width={w} height={7} rx={3.5} className="fill-none stroke-foreground" strokeOpacity={0.25} strokeWidth={0.8} />
  : <rect x={x} y={y} width={w} height={7} rx={3.5} className="fill-primary" fillOpacity={0.85} />
function Img({ x, y, w, h, r = 3 }: { x: number; y: number; w: number; h: number; r?: number }) {
  const b = y + h
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={r} className="fill-foreground" fillOpacity={0.08} />
      <circle cx={x + w * 0.72} cy={y + h * 0.32} r={Math.min(w, h) * 0.09} className="fill-foreground" fillOpacity={0.16} />
      <path d={`M${x + r} ${b} L${x + w * 0.34} ${y + h * 0.5} L${x + w * 0.6} ${b} Z`} className="fill-foreground" fillOpacity={0.14} />
      <path d={`M${x + w * 0.32} ${b} L${x + w * 0.64} ${y + h * 0.4} L${x + w - r} ${b} Z`} className="fill-foreground" fillOpacity={0.2} />
    </g>
  )
}
const Card = ({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children?: ReactNode }) => (
  <g><rect x={x} y={y} width={w} height={h} rx={3} className="fill-background stroke-foreground" strokeOpacity={0.12} strokeWidth={0.8} />{children}</g>
)

function Drawing({ layout, member, schema }: { layout: Layout; member: MemberDef; schema?: SchemaDef }) {
  switch (layout) {
    case 'centered': return <><Bar x={68} y={22} w={24} h={4} o={0.1} /><Heading x={34} y={31} w={92} center /><Lines x={44} y={50} w={72} n={2} center /><Button x={56} y={64} /><Button x={82} y={64} ghost /></>
    case 'split': return <><Heading x={14} y={28} w={58} /><Lines x={14} y={47} w={54} n={3} /><Button x={14} y={66} /><Img x={86} y={16} w={62} h={68} /></>
    case 'background': return <><Img x={6} y={6} w={148} h={88} r={4} /><Heading x={16} y={58} w={70} light /><rect x={16} y={76} width={22} height={7} rx={3.5} className="fill-background" fillOpacity={0.95} /></>
    case 'grid': return <><Heading x={50} y={14} w={60} center /><>{[0, 1, 2].map((i) => <Card key={i} x={12 + i * 47} y={34} w={42} h={52}><rect x={18 + i * 47} y={40} width={9} height={9} rx={2.5} className="fill-primary" fillOpacity={0.18} /><Bar x={18 + i * 47} y={54} w={24} h={3.4} o={0.5} /><Lines x={18 + i * 47} y={62} w={30} n={3} /></Card>)}</></>
    case 'list': return <><Heading x={12} y={24} w={48} /><Lines x={12} y={42} w={44} n={3} /><>{[0, 1, 2].map((i) => <Card key={i} x={72} y={12 + i * 27} w={76} h={22}><circle cx={82} cy={23 + i * 27} r={5} className="fill-primary" fillOpacity={0.18} /><Bar x={92} y={18 + i * 27} w={34} h={3.4} o={0.5} /><Bar x={92} y={25 + i * 27} w={46} h={2.4} /></Card>)}</></>
    case 'banner': return <><rect x={10} y={22} width={140} height={56} rx={5} className="fill-primary" fillOpacity={0.85} /><>{[1, 0.6].map((f, i) => <rect key={i} x={40 + (80 - 80 * f) / 2} y={34 + i * 7} width={80 * f} height={5} rx={1.5} className="fill-primary-foreground" fillOpacity={0.9} />)}</><rect x={56} y={59} width={22} height={7} rx={3.5} className="fill-primary-foreground" /><rect x={82} y={59} width={22} height={7} rx={3.5} className="fill-none stroke-primary-foreground" strokeOpacity={0.7} strokeWidth={0.8} /></>
    case 'card': return <Card x={36} y={14} w={88} h={72}><rect x={74} y={21} width={12} height={12} rx={3} className="fill-primary" fillOpacity={0.18} /><Heading x={48} y={39} w={64} center /><Lines x={54} y={57} w={52} n={2} center /><Button x={58} y={70} w={20} /><Button x={82} y={70} w={20} ghost /></Card>
    case 'text': return <><Bar x={24} y={16} w={64} h={5} o={0.7} /><Lines x={24} y={28} w={112} n={4} /><Bar x={24} y={52} w={44} h={4} o={0.5} /><Lines x={24} y={62} w={112} n={4} /></>
    case 'gallery': return <>{[0, 1, 2, 3, 4, 5].map((i) => <Img key={i} x={14 + (i % 3) * 45} y={14 + Math.floor(i / 3) * 37} w={41} h={33} />)}</>
    case 'video': return <><rect x={22} y={14} width={116} height={64} rx={4} className="fill-foreground" fillOpacity={0.12} /><circle cx={80} cy={46} r={11} className="fill-background" /><path d="M76 40 L87 46 L76 52 Z" className="fill-foreground" fillOpacity={0.6} /><Lines x={22} y={84} w={70} n={1} /></>
    case 'image': return <Img x={22} y={12} w={116} h={76} r={4} />
    case 'reference': return <Card x={24} y={32} w={112} h={36}><rect x={32} y={40} width={20} height={20} rx={4} className="fill-foreground" fillOpacity={0.1} /><Bar x={60} y={43} w={50} h={4} o={0.55} /><Bar x={60} y={52} w={34} h={2.4} /></Card>
    case 'form': {
      // Fallback: one row per field, shaped by field type.
      const fields = resolveFields(member, schema).slice(0, 4)
      return <>{fields.map((f, i) => {
        const y = 12 + i * 21
        const k = kindOf(f, schema)
        return <g key={f.name}><Bar x={20} y={y} w={30} h={2.6} o={0.4} />
          {k === 'boolean' ? <rect x={20} y={y + 6} width={14} height={8} rx={4} className="fill-primary" fillOpacity={0.6} />
            : k === 'image' ? <Img x={20} y={y + 5} w={22} h={13} r={2} />
            : <rect x={20} y={y + 5} width={120} height={k === 'text' ? 12 : 9} rx={2} className="fill-background stroke-foreground" strokeOpacity={0.15} strokeWidth={0.8} />}
        </g>
      })}</>
    }
  }
}

export const Schematic = memo(function Schematic({ member, schema, variant, className }: { member: MemberDef; schema?: SchemaDef; variant?: MemberVariant; className?: string }) {
  const layout = layoutFor(member, schema, variant)
  return (
    <svg viewBox="0 0 160 100" preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${layout} layout`} className={cn('size-full bg-muted/60', className)}>
      <Drawing layout={layout} member={member} schema={schema} />
    </svg>
  )
})

/** A 16:10 preview: the image when there is one (falling back to the schematic if it fails to load). */
export function PreviewThumb({ src, member, schema, variant, className, alt = '' }: { src?: string; member: MemberDef; schema?: SchemaDef; variant?: MemberVariant; className?: string; alt?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  const show = src && failed !== src
  return (
    <span className={cn('relative block aspect-[16/10] overflow-hidden rounded-md bg-muted', className)}>
      {show
        ? <img src={src} alt={alt} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(src)} className="size-full object-cover" />
        : <Schematic member={member} schema={schema} variant={variant} />}
    </span>
  )
}
