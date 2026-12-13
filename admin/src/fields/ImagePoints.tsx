// TES-573: points on an image (options.points): numbered markers on the picture, each linked to a document (the
// reference picker) or a URL, with a label. Mouse: click the picture to add a point, drag a marker to move it. Keyboard:
// Add point puts one in the middle, Tab moves between markers, the arrow keys move the focused one (Shift: 10 %),
// Delete removes it. x and y are fractions of the original image (the crop and the focal point do not move them).
import { useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react'
import { CircleAlert, ImageOff, Link2, MapPin, Plus, Sparkles, Trash2 } from 'lucide-react'
import { imagePointLabel, imagePointsOptions, pointCoord, type ImagePointsOptions, type ImagePointValue } from '@separecms/fields'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/app/common'
import { useAgentAssist } from '@/components/agent/AgentAssist'
import { fieldTitle } from '@/lib/schema'
import { sized } from '@/lib/forms'
import { newKey } from '@/lib/pt'
import { cn } from '@/lib/utils'
import type { TypeDef } from '@/lib/types'
import { useForm } from './context'
import { ReferenceInput } from './ReferenceInput'
import { useRefDocs } from './properties/refs'

type Point = ImagePointValue & { _key: string }

export { imagePointsOptions }

/** The points of an image value (items without a key get none here; a save assigns it). */
export const pointsOf = (value: unknown): Point[] => {
  const pts = (value as { points?: unknown } | null | undefined)?.points
  return Array.isArray(pts) ? pts.filter((p): p is Point => !!p && typeof p === 'object' && typeof (p as Point).x === 'number' && typeof (p as Point).y === 'number') : []
}

/** The value with these points (the key goes away with the last point). */
function withPoints<T extends object>(value: T | null | undefined, points: Point[]): T {
  const { points: _p, ...rest } = (value ?? {}) as T & { points?: unknown }
  return (points.length ? { ...rest, points } : rest) as T
}

const pct = (n: number) => `${Math.round(n * 100)}%`
const where = (p: Point) => `${pct(p.x)} from the left, ${pct(p.y)} from the top`

/** "3 points" / "No points yet · up to 8". */
export function pointsSummary(value: unknown, o: ImagePointsOptions): string {
  const n = pointsOf(value).length
  return `${n ? `${n} point${n === 1 ? '' : 's'}` : 'No points yet'}${o.max ? ` · up to ${o.max}` : ''}`
}

/** Small numbered markers over a thumbnail (read-only: the thumbnail opens the image details). */
export function PointMarkers({ value }: { value: unknown }) {
  return <>{pointsOf(value).map((p, i) => (
    <span key={p._key ?? i} aria-hidden className="pointer-events-none absolute flex size-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white bg-foreground text-[9px] font-semibold text-background shadow"
      style={{ left: pct(p.x), top: pct(p.y) }}>{i + 1}</span>
  ))}</>
}

/** The document types a point may link to: the option's, else every document type of the project. */
function targetTypes(o: ImagePointsOptions, types: TypeDef[]): TypeDef[] {
  const names = new Set(o.to.map((t) => t.type))
  return types.filter((t) => t.type === 'document' && !t.name.startsWith('separe.') && !t.form && (names.size ? names.has(t.name) : true))
}

export function ImagePointsDialog({ field, url, value, path, onChange, onClose }: {
  field: any; url: string; value: any; path: string; onChange: (next: any) => void; onClose: () => void
}) {
  const f = useForm()
  const a = useAgentAssist()
  const o = imagePointsOptions(field)!
  const points = pointsOf(value)
  const types = targetTypes(o, f.schema.types)
  const refs = useRefDocs(points.map((p) => p.ref?._ref ?? ''), types, f.locale)
  const [sel, setSel] = useState<string | null>(points[0]?._key ?? null)
  const [drag, setDrag] = useState<{ key: string; x: number; y: number } | null>(null)
  const [img, setImg] = useState<'loading' | 'ready' | 'error'>('loading')
  const box = useRef<HTMLDivElement>(null)
  const addBtn = useRef<HTMLButtonElement>(null)
  const markers = useRef(new Map<string, HTMLButtonElement>())
  const shown = drag ? points.map((p) => (p._key === drag.key ? { ...p, x: drag.x, y: drag.y } : p)) : points
  const full = o.max !== undefined && points.length >= o.max
  const readOnly = f.readOnly
  const title = fieldTitle(field)
  const ai = !!a?.enabled && !a.mediaBlocked && !readOnly

  const commit = (next: Point[]) => onChange(withPoints(value, next))
  const update = (key: string, patch: Partial<Point>) => commit(points.map((p) => (p._key === key ? clean({ ...p, ...patch }) : p)))
  const add = (x: number, y: number) => {
    if (full || readOnly) return
    const p: Point = { _type: 'imagePoint', _key: newKey(12), x: pointCoord(x), y: pointCoord(y) }
    commit([...points, p])
    setSel(p._key)
    return p._key
  }
  const remove = (key: string) => {
    const i = points.findIndex((p) => p._key === key)
    const next = points.filter((p) => p._key !== key)
    commit(next)
    const after = next[Math.min(i, next.length - 1)]
    setSel(after?._key ?? null)
    requestAnimationFrame(() => (after ? markers.current.get(after._key) : addBtn.current)?.focus())
  }
  const at = (e: RPointerEvent) => {
    const r = box.current!.getBoundingClientRect()
    return { x: pointCoord((e.clientX - r.left) / r.width), y: pointCoord((e.clientY - r.top) / r.height) }
  }
  const markerKey = (e: KeyboardEvent, p: Point) => {
    if (readOnly) return
    const d = e.shiftKey ? 0.1 : 0.01
    const by: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }
    const m = by[e.key]
    if (m) { e.preventDefault(); update(p._key, { x: pointCoord(p.x + m[0]), y: pointCoord(p.y + m[1]) }); return }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(p._key) }
  }

  const current = points.find((p) => p._key === sel) ?? null
  const index = current ? points.indexOf(current) : -1
  const issues = (i: number) => [...f.issueMap.entries()].filter(([k]) => k.startsWith(`${path}.points[${i}]`)).flatMap(([, list]) => list)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-5xl" data-testid="image-points-dialog">
        <DialogHeader>
          <DialogTitle>Points · {title}</DialogTitle>
          <DialogDescription>
            {readOnly ? 'The places marked on this image and where they link.' : 'Click the image to add a point and drag a point to move it. With a point focused, the arrow keys move it (Shift moves further) and Delete removes it.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 gap-6 md:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex min-h-64 items-center justify-center rounded-lg bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-2">
            {img === 'error' ? (
              <EmptyState icon={ImageOff} title="The image could not be loaded" size="compact">The points are kept. Try again later, or open the image in the media library.</EmptyState>
            ) : (
              <div ref={box} data-testid="points-canvas" className={cn('relative inline-block touch-none select-none', !readOnly && !full && 'cursor-crosshair')}
                onPointerDown={(e) => { if (e.button !== 0 || e.target !== e.currentTarget.querySelector('img')) return; const p = at(e); add(p.x, p.y) }}>
                {img === 'loading' && <Skeleton className="absolute inset-0 min-h-64 min-w-96" />}
                <img src={sized(url, 'w=1200&auto=format')} alt={value?.alt || ''} draggable={false} className="block max-h-[min(60vh,36rem)] max-w-full"
                  onLoad={() => setImg('ready')} onError={() => setImg('error')} />
                {shown.map((p, i) => {
                  const label = imagePointLabel(p, f.locale)
                  return (
                    <button key={p._key} type="button" data-point={p._key} data-testid="image-point" ref={(el) => { if (el) markers.current.set(p._key, el); else markers.current.delete(p._key) }}
                      aria-label={`Point ${i + 1}${label ? `: ${label}` : ''}, ${where(p)}`} aria-pressed={p._key === sel}
                      className={cn('absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-foreground text-xs font-semibold text-background shadow-md outline-none transition-shadow',
                        'focus-visible:ring-4 focus-visible:ring-ring/60', p._key === sel && 'bg-primary text-primary-foreground ring-4 ring-primary/30', !readOnly && 'cursor-grab active:cursor-grabbing')}
                      style={{ left: pct(p.x), top: pct(p.y) }}
                      onClick={() => setSel(p._key)} onKeyDown={(e) => markerKey(e, p)}
                      onPointerDown={(e) => { if (readOnly || e.button !== 0) return; e.stopPropagation(); setSel(p._key); e.currentTarget.setPointerCapture(e.pointerId); setDrag({ key: p._key, x: p.x, y: p.y }) }}
                      onPointerMove={(e) => { if (drag?.key === p._key && e.buttons === 1) setDrag({ key: p._key, ...at(e) }) }}
                      onPointerUp={() => { if (drag?.key !== p._key) return; const was = points.find((q) => q._key === p._key); if (was && (drag.x !== was.x || drag.y !== was.y)) update(p._key, { x: drag.x, y: drag.y }); setDrag(null) }}
                      onPointerCancel={() => setDrag(null)}>
                      {i + 1}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-col gap-3">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-sm text-muted-foreground" data-testid="points-count">{points.length ? pointsSummary(value, o) : o.max ? `Up to ${o.max} points` : ''}</p>
              {!readOnly && <Button ref={addBtn} type="button" size="sm" variant="outline" disabled={full} onClick={() => { const k = add(0.5, 0.5); if (k) requestAnimationFrame(() => markers.current.get(k)?.focus()) }}><Plus />Add point</Button>}
            </div>
            {points.length === 0 ? (
              <EmptyState icon={MapPin} title="No points yet" size="compact" variant="card">
                {readOnly ? 'Nothing is marked on this image.' : <>Click the image where an item is, or use <span className="font-medium text-foreground">Add point</span> and move it with the arrow keys.</>}
              </EmptyState>
            ) : (
              <ol className="max-h-48 space-y-1 overflow-y-auto" aria-label="Points">
                {points.map((p, i) => {
                  const label = imagePointLabel(p, f.locale)
                  const target = p.ref?._ref ? (refs.docs.get(p.ref._ref)?.title ?? (refs.loading ? '…' : 'Missing document')) : p.href ?? ''
                  const bad = issues(i).some((x) => x.level === 'error')
                  return (
                    <li key={p._key}>
                      <button type="button" onClick={() => setSel(p._key)} aria-current={p._key === sel ? 'true' : undefined} data-testid="image-point-row"
                        className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', p._key === sel && 'bg-accent')}>
                        <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold', p._key === sel ? 'bg-primary text-primary-foreground' : 'bg-muted')}>{i + 1}</span>
                        <span className={cn('min-w-0 flex-1 truncate', !label && 'text-muted-foreground')}>{label || 'No label'}</span>
                        {target && <span className="max-w-28 truncate text-xs text-muted-foreground">{target}</span>}
                        {bad && <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-label="Has a problem" />}
                      </button>
                    </li>
                  )
                })}
              </ol>
            )}
            {current && <PointEditor key={current._key} n={index + 1} point={current} options={o} types={types} path={`${path}.points[${index}]`} readOnly={readOnly}
              issues={issues(index)} onChange={(patch) => update(current._key, patch)} onRemove={() => remove(current._key)} />}
          </div>
        </div>
        <DialogFooter className="gap-2">
          {ai && <Button type="button" variant="ghost" className="sm:mr-auto" disabled={full} data-testid="suggest-points"
            onClick={() => { onClose(); a!.run({ action: 'points', path, locale: f.locale }, `Suggest points for ${title}`) }}><Sparkles />Suggest points</Button>}
          <Button type="button" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A point without empty keys (no empty href, label or reference is stored). */
function clean(p: Point): Point {
  const out = { ...p }
  if (out.href !== undefined && !out.href) delete out.href
  if (typeof out.label === 'string' && !out.label) delete out.label
  if (out.ref !== undefined && !out.ref?._ref) delete out.ref
  return out
}

function PointEditor({ n, point, options, types, path, readOnly, issues, onChange, onRemove }: {
  n: number; point: Point; options: ImagePointsOptions; types: TypeDef[]; path: string; readOnly: boolean
  issues: { path: string; message: string; level: string }[]; onChange: (patch: Partial<Point>) => void; onRemove: () => void
}) {
  const f = useForm()
  const [mode, setMode] = useState<'document' | 'url'>(point.href !== undefined && options.links ? 'url' : 'document')
  const localized = !!point.label && typeof point.label === 'object'
  const label = localized ? (point.label as Record<string, string>)[f.locale] ?? '' : (point.label as string | undefined) ?? ''
  const setLabel = (text: string) => onChange({ label: localized ? { ...(point.label as Record<string, string>), [f.locale]: text } : text })
  const id = `point-${point._key}`
  return (
    <div className="space-y-3 rounded-lg border bg-card p-3" data-testid="image-point-editor">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Point {n} <span className="font-normal text-muted-foreground">· {pct(point.x)} × {pct(point.y)}</span></p>
        {!readOnly && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove point ${n}`} onClick={onRemove}><Trash2 /></Button>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-label`}>Label{localized && <span className="ml-1 font-mono text-xs text-muted-foreground">{f.locale.toUpperCase()}</span>}</Label>
        <Input id={`${id}-label`} value={label} disabled={readOnly} placeholder="e.g. Linen shirt" onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${id}-${mode}`}>Links to</Label>
          {options.links && !readOnly && (
            <ToggleGroup type="single" size="sm" variant="outline" value={mode} aria-label="Link to a document or a URL"
              onValueChange={(v) => { if (!v) return; setMode(v as 'document' | 'url'); onChange(v === 'url' ? { ref: undefined } : { href: undefined }) }}>
              <ToggleGroupItem value="document" aria-label="A document"><MapPin />Document</ToggleGroupItem>
              <ToggleGroupItem value="url" aria-label="A URL"><Link2 />URL</ToggleGroupItem>
            </ToggleGroup>
          )}
        </div>
        {mode === 'document' || !options.links ? (
          <ReferenceInput id={`${id}-document`} path={`${path}.ref`} readOnly={readOnly} field={{ name: 'ref', type: 'reference', to: types.map((t) => ({ type: t.name })), ...(options.weak ? { weak: true } : {}) }}
            value={point.ref} onChange={(r: { _ref?: string; _weak?: boolean } | undefined) => onChange({ ref: r?._ref ? { _type: 'reference', _ref: r._ref, ...(options.weak ? { _weak: true } : {}) } : undefined })} />
        ) : (
          <Input id={`${id}-url`} type="url" inputMode="url" value={point.href ?? ''} disabled={readOnly} placeholder="https://… or /path" onChange={(e) => onChange({ href: e.target.value })} />
        )}
      </div>
      {issues.length > 0 && (
        <ul className="space-y-0.5 text-xs" role="alert">
          {issues.map((x, i) => <li key={i} className={x.level === 'error' ? 'text-destructive' : 'text-muted-foreground'}>{x.message}</li>)}
        </ul>
      )}
    </div>
  )
}
