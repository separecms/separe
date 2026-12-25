// L2 (TES-182): link picker. Internal document (search), external URL, email, phone, file (library or upload) or an
// anchor on the page, with link text (`text`: optional / required / none) and "open in a new tab".
// Value: { _type: 'link', kind, reference?, href?, text?, newTab?, anchor? }.
import { useRef, useState } from 'react'
import { AtSign, ExternalLink, FileIcon, Hash, Library, Link2, Loader2, Phone, Upload, X, type LucideIcon } from 'lucide-react'
import { documentTypes } from '@/lib/schema'
import { LINK_KINDS, opt, type LinkKind } from '@/lib/fieldtypes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { useForm, type WidgetProps } from './context'
import { ReferenceInput } from './ReferenceInput'
import { useAssetDoc, useUpload } from './assets'
import { safeHref } from '@/lib/urls'
import { isPrivateDocument } from '@/lib/forms'

export interface LinkValue { _type: 'link'; kind: LinkKind; reference?: { _type: 'reference'; _ref: string }; href?: string; text?: string; newTab?: boolean; anchor?: string }

const KIND: Record<LinkKind, { title: string; icon: LucideIcon; placeholder?: string }> = {
  internal: { title: 'Page', icon: Link2 },
  external: { title: 'URL', icon: ExternalLink, placeholder: 'https://example.com' },
  email: { title: 'Email', icon: AtSign, placeholder: 'name@example.com' },
  phone: { title: 'Phone', icon: Phone, placeholder: '+421 900 123 456' },
  file: { title: 'File', icon: FileIcon },
  anchor: { title: 'Anchor', icon: Hash, placeholder: 'section-id' },
}

export function linkSummary(v: any): string {
  if (!v || typeof v !== 'object') return ''
  if (v.text) return v.text
  if (v.kind === 'anchor') return `#${v.anchor ?? ''}`
  return v.href ?? v.reference?._ref ?? ''
}
export const validUrl = (s: string) => /^(https?:\/\/[^\s]+|\/[^\s]*)$/i.test(s)
export const validEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)
export const validPhone = (s: string) => /^\+?[\d\s().-]{5,}$/.test(s)

export function LinkInput({ field, value, onChange, path, id, readOnly }: WidgetProps<LinkValue>) {
  const f = useForm()
  const kinds = ((opt<string[]>(field, 'kinds') ?? []).filter((k) => (LINK_KINDS as readonly string[]).includes(k)) as LinkKind[])
  const allowed: LinkKind[] = kinds.length ? kinds : [...LINK_KINDS]
  const textMode = (opt<string>(field, 'text') ?? 'optional') as 'optional' | 'required' | 'none'
  const kind: LinkKind = value?.kind && allowed.includes(value.kind) ? value.kind : allowed[0]
  const write = (patch: Partial<LinkValue>) => {
    const next: Record<string, any> = { ...(value ?? {}), _type: 'link', kind, ...patch }
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === '' || next[k] === false) delete next[k]
    const meaningful = ['reference', 'href', 'text', 'anchor'].some((k) => next[k] !== undefined)
    onChange(meaningful ? next as LinkValue : undefined)
  }
  const setKind = (k: LinkKind) => {
    if (k === kind) return
    const keep: Partial<LinkValue> = { text: value?.text, newTab: k === 'internal' || k === 'external' || k === 'file' ? value?.newTab : undefined }
    const next: Record<string, any> = { _type: 'link', kind: k, ...keep }
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]
    onChange(next.text ? next as LinkValue : ({ _type: 'link', kind: k } as LinkValue))
  }
  const targets = opt<{ type: string }[] | string[]>(field, 'to')
  const toTypes = (Array.isArray(targets) && targets.length ? targets.map((t: any) => (typeof t === 'string' ? { type: t } : t)) : documentTypes(f.schema).filter((t) => t.visibility !== 'private' && !t.singleton).map((t) => ({ type: t.name })))
  const href = value?.href ?? ''
  const hrefBad = !!href && (kind === 'external' ? !validUrl(href) : kind === 'email' ? !validEmail(href) : kind === 'phone' ? !validPhone(href) : false)
  const meta = KIND[kind]

  return (
    <div className="space-y-3 rounded-lg border bg-card p-3">
      {allowed.length > 1 && (
        <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={kind} disabled={readOnly} onValueChange={(k) => k && setKind(k as LinkKind)} aria-label="Link type" className="max-w-full flex-wrap">
          {allowed.map((k) => { const K = KIND[k]; return <ToggleGroupItem key={k} value={k} aria-label={K.title} className="gap-1.5 px-2.5"><K.icon className="size-3.5" />{K.title}</ToggleGroupItem> })}
        </ToggleGroup>
      )}

      <div className="space-y-1.5">
        {kind === 'internal' && (
          <ReferenceInput field={{ name: 'reference', type: 'reference', to: toTypes, options: { filter: opt(field, 'filter') } }} value={value?.reference} path={`${path}.reference`} id={id} readOnly={readOnly}
            onChange={(r) => write({ reference: r?._ref ? { _type: 'reference', _ref: r._ref } : undefined })} />
        )}
        {(kind === 'external' || kind === 'email' || kind === 'phone') && (
          <>
            <Input id={id} type={kind === 'email' ? 'email' : kind === 'phone' ? 'tel' : 'url'} inputMode={kind === 'phone' ? 'tel' : kind === 'email' ? 'email' : 'url'} aria-label={meta.title}
              placeholder={meta.placeholder} value={href} readOnly={readOnly} aria-invalid={hrefBad || undefined}
              onChange={(e) => write({ href: e.target.value.trim() || undefined })} />
            {hrefBad && <p className="text-xs text-destructive">{kind === 'external' ? 'Use a full URL (https://…) or a path starting with /' : kind === 'email' ? 'Use an email address like name@example.com' : 'Use digits, spaces and an optional leading +'}</p>}
          </>
        )}
        {kind === 'file' && <FileLink value={value} readOnly={readOnly} onChange={(ref, url) => write({ reference: ref ? { _type: 'reference', _ref: ref } : undefined, href: url })} />}
        {(kind === 'anchor' || kind === 'internal') && (
          <div className="flex items-center gap-2">
            {kind === 'internal' && <Label htmlFor={`${id}-anchor`} className="shrink-0 text-xs font-normal text-muted-foreground">Anchor</Label>}
            <div className="relative min-w-0 flex-1">
              <Hash className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input id={kind === 'anchor' ? id : `${id}-anchor`} aria-label="Anchor" className="pl-7 font-mono text-sm" placeholder={kind === 'anchor' ? meta.placeholder : 'optional, e.g. pricing'} value={value?.anchor ?? ''} readOnly={readOnly}
                onChange={(e) => write({ anchor: e.target.value.replace(/^#/, '').trim() || undefined })} />
            </div>
          </div>
        )}
      </div>

      {(textMode !== 'none' || kind === 'internal' || kind === 'external' || kind === 'file') && (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2 border-t pt-3">
          {textMode !== 'none' && (
            <div className="min-w-48 flex-1 space-y-1">
              <Label htmlFor={`${id}-text`} className="text-xs font-normal text-muted-foreground">Link text{textMode === 'required' && <span className="text-destructive"> *</span>}</Label>
              <Input id={`${id}-text`} value={value?.text ?? ''} readOnly={readOnly} placeholder={textMode === 'required' ? 'Required' : 'Defaults to the page title or URL'} onChange={(e) => write({ text: e.target.value || undefined })} />
            </div>
          )}
          {(kind === 'internal' || kind === 'external' || kind === 'file') && (
            <label className="flex h-9 items-center gap-2 text-sm text-muted-foreground">
              <Switch checked={!!value?.newTab} disabled={readOnly} onCheckedChange={(c) => write({ newTab: c })} aria-label="Open in a new tab" />New tab
            </label>
          )}
          {value && !readOnly && <Button type="button" variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={() => onChange(undefined)}><X />Clear link</Button>}
        </div>
      )}
    </div>
  )
}

function FileLink({ value, readOnly, onChange }: { value?: LinkValue; readOnly?: boolean; onChange: (ref?: string, url?: string) => void }) {
  const f = useForm()
  const ref = value?.reference?._ref
  const asset = useAssetDoc(ref)
  const [picker, setPicker] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const [busy, upload] = useUpload('files', (doc) => onChange(doc._id, doc.url))
  return (
    <div className="flex flex-wrap items-center gap-2">
      {ref ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
          <FileIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{asset.data?.originalFilename ?? asset.data?.title ?? ref}</span>
          {value?.href && <a href={safeHref(value.href)} target="_blank" rel="noreferrer" aria-label="Open file" className="ml-auto text-muted-foreground hover:text-foreground"><ExternalLink className="size-3.5" /></a>}
        </span>
      ) : <span className="text-sm text-muted-foreground">No file selected</span>}
      {!readOnly && <>
        <Button type="button" size="sm" variant="outline" onClick={() => setPicker(true)}><Library />Library</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Loader2 className="animate-spin" /> : <Upload />}Upload</Button>
        <input ref={input} type="file" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
        <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker} onOpenChange={setPicker} kind="file" onSelect={(a) => onChange(a._id, a.url)} />
      </>}
    </div>
  )
}
