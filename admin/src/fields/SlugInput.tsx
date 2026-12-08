// The slug field of a document. (WordPress-style, components/app/SlugField.tsx): a stored slug is
// locked until Edit (a confirmation first: links can break), then editable with Generate and Cancel; a taken slug is
// shown with a free one to use. A slug of a document that was never published follows its source (options.source)
// while it still matches it, so a new post's slug tracks its title until the first publish or a slug of your own.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Lock, Pencil, Wand2 } from 'lucide-react'
import { contentSlug } from '@/lib/slug' // TES-750: titles in any script
import { pathSegments, isObj } from '@/lib/schema'
import { display } from '@/lib/preview'
import { api } from '@/lib/api'
import { SlugField, type SlugCheck } from '@/components/app/SlugField'
import { confirmDialog } from '@/components/app/confirm'
import { useForm, type FormContextValue, type WidgetProps } from './context'
import { DocumentUrls } from '@/components/routing/DocumentUrls' // WS-K
import { QUIET, RowAction, useAutoFocusRef, useCommitKeys } from './properties/compact'
import { cn } from '@/lib/utils'

type SlugValue = { _type: 'slug'; current: string }
const TAKEN = new Set(['unique', 'path_conflict'])

/** The source field's text in the shown language (the slug's own language for a localized slug). */
function sourceText(f: FormContextValue, field: any): string {
  const source: string | undefined = field.options?.source
  if (!source) return ''
  let v: any = f.doc
  for (const s of pathSegments(source)) v = v?.[s]
  if (isObj(v) && !v._type) v = v[field.localized ? f.locale : f.defaultLocale] ?? v[f.locale] ?? Object.values(v)[0]
  return display(v, f.locale)
}

/** The document with `value` at `path` (a copy), for the server's validation. Null for paths with keyed array items. */
function withValueAt(doc: Record<string, any>, path: string, value: unknown): Record<string, any> | null {
  if (!path || path.includes('[')) return null
  const out = structuredClone(doc)
  const segs = pathSegments(path)
  let cur: any = out
  for (let i = 0; i < segs.length - 1; i++) {
    if (!isObj(cur[segs[i]])) cur[segs[i]] = {}
    cur = cur[segs[i]]
  }
  cur[segs[segs.length - 1]] = value
  return out
}

/** Asks the server whether the slug is taken (the same check a publish runs): POST /data/validate. */
function useSlugCheck(f: FormContextValue, path: string): ((slug: string) => Promise<SlugCheck | null>) | undefined {
  const doc = useRef(f.doc)
  doc.current = f.doc
  const fn = useCallback(async (slug: string): Promise<SlugCheck | null> => {
    const d = withValueAt(doc.current, path, { _type: 'slug', current: slug })
    if (!d) return null
    const r = await api<{ results: { errors: { path: string; code: string; message: string; suggestion?: string }[] }[] }>(`${f.papi.base}/data/validate/${f.ds}`,
      { body: { documents: [{ ...d, _id: String(d._id ?? '').replace(/^drafts\./, '') }] }, passive: true })
    const hit = r.results[0]?.errors.find((i) => TAKEN.has(i.code) && (i.path === `${path}.current` || i.path === path))
    return hit ? { taken: true, suggestion: hit.suggestion, message: hit.code === 'path_conflict' ? hit.message : `“${slug}” is used by another document.` } : null
  }, [f.papi, f.ds, path])
  return f.doc && f.papi ? fn : undefined
}

export function SlugInput({ field, value, onChange, id, readOnly, path, variant, autoFocus }: WidgetProps<SlugValue>) {
  const f = useForm()
  const source: string | undefined = field.options?.source
  const max = Number(field.options?.maxLength ?? 96)
  const current = value?.current ?? ''
  const published = !!f.published
  const gen = source ? contentSlug(sourceText(f, field), max) : ''
  // Follows the source while the document was never published and the slug is empty or still the generated one.
  const auto = !!source && !published && !readOnly && (current === '' || current === gen)
  const set = (s: string) => onChange(s ? { _type: 'slug', current: s } : undefined)
  // The source changed: a slug that still followed it follows it again.
  const prevGen = useRef(gen)
  const following = useRef(auto)
  useEffect(() => {
    const was = prevGen.current
    prevGen.current = gen
    if (was === gen || readOnly || published) return
    if (following.current && (current === '' || current === was) && gen !== current) set(gen)
  }, [gen]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { following.current = auto }, [auto])
  const check = useSlugCheck(f, path)
  const blur = (raw: string) => { const s = contentSlug(raw, max); return raw && s !== raw && !/[/_]/.test(raw) ? s : raw }

  // 0.54 (TES-443): as a property: a quiet input after "/", the generate button on hover; locked like the full field.
  if (variant === 'property') return <QuietSlug id={id} value={current} onChange={set} readOnly={readOnly} autoFocus={autoFocus} normalize={blur} published={published} auto={auto} generate={source && !readOnly ? () => gen : undefined} source={source} />
  return (
    <>
      <SlugField id={id} value={current} onChange={set} stored={!!current} published={published} auto={auto} generate={source ? () => gen : undefined}
        sourceLabel={source ? String(source).split('.').pop() : undefined} check={check} normalize={blur} readOnly={readOnly} prefix="/" placeholder="my-page" maxLength={max}
        what="part of the document's address" testId="slug-input" />
      <DocumentUrls fieldName={field.name} path={path} />
    </>
  )
}

function QuietSlug({ id, value, onChange, readOnly, autoFocus, normalize, generate, source, published, auto }: { id: string; value: string; onChange: (v: string) => void; readOnly?: boolean; autoFocus?: boolean; normalize: (raw: string) => string; generate?: () => string; source?: string; published: boolean; auto: boolean }) {
  const [editing, setEditing] = useState(!value)
  const keys = useCommitKeys(value ? { _type: 'slug', current: value } : undefined, (v: any) => onChange(v?.current ?? ''))
  const ref = useAutoFocusRef<HTMLInputElement>(autoFocus)
  const unlock = async () => {
    // A slug that still follows its source (never published) opens without the question.
    if (!auto && !(await confirmDialog({ title: 'Change the slug?', description: published ? 'Readers can reach this document now. Links to the current address stop working unless you add a redirect.' : 'It is saved. Links and previews that use it stop working once you change it.', confirmLabel: 'Edit slug' }))) return
    setEditing(true)
    setTimeout(() => ref.current?.focus(), 0)
  }
  const locked = !editing && !!value
  return (
    <div className="group/quiet relative flex min-w-0 items-center">
      <span className="pointer-events-none absolute left-2 font-mono text-[13px] text-muted-foreground">/</span>
      <input ref={ref} id={id} value={value} readOnly={readOnly || locked} placeholder="Empty" spellCheck={false} {...keys}
        onChange={(e) => onChange(e.target.value)} onBlur={(e) => { const s = normalize(e.target.value); if (s !== e.target.value) onChange(s) }}
        className={cn(QUIET, 'pl-4 font-mono text-[13px]', locked && 'pr-7')} />
      {locked && !readOnly && <RowAction label="Edit slug" onClick={unlock}><Pencil className="size-3.5" /></RowAction>}
      {locked && readOnly && <Lock className="mr-2 size-3 shrink-0 text-muted-foreground" aria-hidden />}
      {!locked && generate && <RowAction label={`Generate from ${source}`} onClick={() => { const s = generate(); if (s) onChange(s) }}><Wand2 className="size-3.5" /></RowAction>}
    </div>
  )
}
