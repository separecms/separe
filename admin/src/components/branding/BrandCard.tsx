// TES-830: the Brand card of Settings › General (a project's and an organization's): the display name and three drop
// zones (logo, logo for dark backgrounds, mark), each with a light and a dark preview and the rule it checks. A project
// shows its organization's images where it has none of its own ("From the organization"). Uploads go to
// PUT …/brand/<slot>; the server checks the image and answers with the rule it breaks.
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { ImageUp, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { BRAND_ACCEPT, BRAND_NAME_MAX, BRAND_RULES, BRAND_SLOTS, BRAND_SLOT_LABEL, brandApi, type BrandImage, type BrandSlot, type BrandView } from '@/lib/branding'

export function BrandCard({ base, brand, canEdit, scope, placeholder, onSaveName, onChanged }: {
  /** /v1/projects/<id> or /v1/organizations/<id> */
  base: string
  brand: BrandView | undefined
  canEdit: boolean
  scope: 'project' | 'organization'
  /** The name shown when the display name is empty (the project's or organization's name). */
  placeholder: string
  onSaveName: (name: string | null) => Promise<void>
  /** Read the brand again (the view, the switchers and the lists). */
  onChanged: () => Promise<unknown>
}) {
  const [name, setName] = useState(brand?.name ?? '')
  const [saving, setSaving] = useState(false)
  useEffect(() => setName(brand?.name ?? ''), [brand?.name])
  const dirty = (name.trim() || null) !== (brand?.name ?? null)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!dirty) return
    setSaving(true)
    try { await onSaveName(name.trim() || null); toast.success('Display name saved'); await onChanged() } catch (err) { toastError(err) } finally { setSaving(false) }
  }
  const inherited = scope === 'project' && brand?.effective.from.name === 'organization' ? brand.effective.name : null
  return (
    <section aria-labelledby={`brand-${scope}`} className="rounded-xl border bg-card" data-testid="brand-card">
      <div className="space-y-1 border-b px-4 py-4 sm:px-5">
        <h2 id={`brand-${scope}`} className="text-base font-semibold">Brand</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          {scope === 'project'
            ? 'How this project shows in Separe: the project menus and rows, the sidebar, the dashboard, invitations, emails and the browser tab. What you leave empty shows the organization\'s brand.'
            : 'How the organization shows in Separe: the organization switcher, its projects\' menus and rows, invitations and emails. Its projects show it where they have no brand of their own.'}
          {' '}The Studio's colours stay the same, and the sign-in page keeps the server's brand.
        </p>
      </div>
      <form onSubmit={save} className="grid gap-3 border-b px-4 py-5 sm:px-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-8" aria-label="Display name">
        <div className="space-y-1">
          <label htmlFor={`brand-name-${scope}`} className="text-sm font-medium">Display name</label>
          <p className="text-sm text-muted-foreground">A short name beside the mark, at most {BRAND_NAME_MAX} characters. Empty: {inherited ? <>the organization's (<span className="font-medium text-foreground">{inherited}</span>)</> : `the ${scope}'s name`}.</p>
        </div>
        <div className="flex min-w-0 items-start gap-2">
          <Input id={`brand-name-${scope}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={BRAND_NAME_MAX} placeholder={inherited ?? placeholder} readOnly={!canEdit} autoComplete="off" data-testid="brand-name" />
          {canEdit && <Button type="submit" variant="outline" disabled={!dirty || saving} className="shrink-0">{saving && <Loader2 className="animate-spin" />}Save</Button>}
        </div>
      </form>
      <div className="grid gap-4 p-4 sm:p-5 md:grid-cols-3">
        {BRAND_SLOTS.map((slot) => <BrandZone key={slot} slot={slot} base={base} brand={brand} canEdit={canEdit} scope={scope} onChanged={onChanged} />)}
      </div>
    </section>
  )
}

/** One slot: the light and dark previews (the dark logo: dark only), the rule, Upload (or drop a file) and Remove. */
function BrandZone({ slot, base, brand, canEdit, scope, onChanged }: { slot: BrandSlot; base: string; brand: BrandView | undefined; canEdit: boolean; scope: 'project' | 'organization'; onChanged: () => Promise<unknown> }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null)
  const own = brand?.[slot] ?? null
  // What shows now: the project's own image, else the organization's (the two logos travel together).
  const eff = brand?.effective
  const shown: BrandImage | null = own ?? (scope === 'project' ? (slot === 'mark' ? eff?.mark : eff?.[slot]) ?? null : null)
  const fromOrg = !own && !!shown
  // The dark preview: the dark logo when there is one, else the logo (as the Studio shows it in dark mode).
  const darkShown = slot === 'logo' ? (brand?.logoDark ?? (scope === 'project' && !own ? eff?.logoDark : null) ?? shown) : shown
  const upload = async (file: File | undefined) => {
    if (!file || !canEdit) return
    setBusy(true); setError(null)
    try {
      await brandApi(base).set(slot, file)
      toast.success(`${BRAND_SLOT_LABEL[slot]} saved`)
      await onChanged()
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) setError({ message: err.message, hint: err.hint })
      else toastError(err)
    } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  const remove = async () => {
    setBusy(true); setError(null)
    try { await brandApi(base).remove(slot); toast.success(`${BRAND_SLOT_LABEL[slot]} removed`); await onChanged() } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files?.[0]) }
  const id = `brand-${scope}-${slot}`
  const preview = (img: BrandImage | null | undefined, dark: boolean) => (
    <div className={cn('flex h-24 min-w-0 flex-1 items-center justify-center p-3', dark ? 'bg-zinc-900' : 'bg-white')}>
      {img ? <img src={img.url} alt="" className={cn('max-h-full max-w-full object-contain', slot === 'mark' && 'size-14', fromOrg && 'opacity-60')} draggable={false} />
        : <span className={cn('text-xs', dark ? 'text-zinc-500' : 'text-zinc-400')}>{dark ? 'Dark' : 'Light'}</span>}
    </div>
  )
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`brand-zone-${slot}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span id={`${id}-label`} className="text-sm font-medium">{BRAND_SLOT_LABEL[slot]}</span>
        {fromOrg && <span className="text-xs text-muted-foreground" data-testid={`brand-from-org-${slot}`}>From the organization</span>}
      </div>
      <div onDragOver={(e) => { if (!canEdit) return; e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}
        className={cn('relative flex overflow-hidden rounded-lg border', over && 'ring-2 ring-ring', busy && 'opacity-60')} aria-busy={busy || undefined}>
        {/* The dark logo is only ever shown on dark backgrounds: one preview, on dark. */}
        {slot !== 'logoDark' && preview(shown, false)}
        {preview(darkShown, true)}
        {busy && <span className="absolute inset-0 flex items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Saving" /></span>}
      </div>
      <p className="text-xs text-muted-foreground" id={`${id}-rule`}>{BRAND_RULES[slot]}</p>
      {error && <p role="alert" className="text-xs text-destructive" data-testid={`brand-error-${slot}`}>{error.message}{error.hint ? <span className="block text-muted-foreground">{error.hint}</span> : null}</p>}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <input ref={input} type="file" accept={BRAND_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => upload(e.target.files?.[0])} data-testid={`brand-input-${slot}`} />
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()} aria-describedby={`${id}-rule`} aria-label={`${own ? 'Replace' : 'Upload'} ${BRAND_SLOT_LABEL[slot].toLowerCase()}`}>
            <ImageUp />{own ? 'Replace' : 'Upload'}
          </Button>
          {own && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={remove} aria-label={`Remove ${BRAND_SLOT_LABEL[slot].toLowerCase()}`}><Trash2 />Remove</Button>}
        </div>
      )}
    </div>
  )
}
