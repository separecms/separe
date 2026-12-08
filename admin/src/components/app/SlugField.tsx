// The one slug input of the Studio, WordPress-style: a stored slug is shown locked and never
// changes by itself; Edit asks first (a changed slug can break links), then the field is editable with Generate (from
// its source, such as the title) and Cancel. While it is editable the slug is checked: a taken one says so and offers
// a free one (`-2`). A slug that is not stored yet follows its source (`auto`) until it is stored. Used by document
// slug fields (fields/SlugInput.tsx), the profile slug (settings/Members), and organization slugs.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Loader2, Lock, Pencil, Undo2, Wand2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'

/** What a collision check answers: taken (with a free suggestion), or null when the slug is free or cannot be checked. */
export interface SlugCheck { taken: boolean; suggestion?: string; message?: string }

export interface SlugFieldProps {
  id: string
  value: string
  onChange: (v: string) => void
  /** The current value is stored: it is shown locked until Edit. */
  stored: boolean
  /** Readers can reach it (a published document, a public profile): the confirmation says links break. */
  published?: boolean
  /** The slug follows its source while it is not stored (shown read-only, Edit without a confirmation). */
  auto?: boolean
  /** A new slug from the source, or '' when the source is empty. */
  generate?: () => string
  /** The source's name for the buttons and the hint ("title", "name"). */
  sourceLabel?: string
  /** Tells whether a slug is taken (debounced while editing). */
  check?: (slug: string) => Promise<SlugCheck | null>
  /** Clean up what was typed (on blur), e.g. slugify. */
  normalize?: (raw: string) => string
  /** Lock again when this changes (a form was saved). */
  relock?: unknown
  readOnly?: boolean
  /** Shown before the slug, e.g. "/". */
  prefix?: string
  placeholder?: string
  maxLength?: number
  /** What the stored slug is for, in the confirmation ("the profile's address on the website"). */
  what?: string
  invalid?: boolean
  describedBy?: string
  className?: string
  testId?: string
  /** Rendered under the field (a hint or the caller's own error). */
  children?: ReactNode
}

export function SlugField(props: SlugFieldProps) {
  const { id, value, onChange, stored, published, auto, generate, sourceLabel = 'source', check, normalize, relock, readOnly, prefix, placeholder, maxLength, what, invalid, describedBy, className, testId = 'slug-field', children } = props
  const lockedAtStart = (stored && !!value) || !!auto
  const [editing, setEditing] = useState(!lockedAtStart)
  const original = useRef(value)
  const [checking, setChecking] = useState(false)
  const [clash, setClash] = useState<SlugCheck | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const firstRelock = useRef(true)

  // A saved form locks the slug again (the new value is the stored one now). The parent may pass the saved value a
  // render after `relock` changes, so the lock waits for a stored, non-empty value.
  const pendingRelock = useRef(false)
  useEffect(() => {
    if (firstRelock.current) { firstRelock.current = false; return }
    pendingRelock.current = true
  }, [relock])
  useEffect(() => {
    if (!pendingRelock.current || !stored || !value) return
    pendingRelock.current = false
    setEditing(false); setClash(null); original.current = value
  }, [relock, stored, value])
  // Nothing to protect: an empty slug that does not follow a source is just an input.
  useEffect(() => { if (!editing && !value && !auto) setEditing(true) }, [editing, value, auto])

  // The collision check, debounced while the slug is editable and differs from the stored one.
  useEffect(() => {
    if (!check || !editing || readOnly || !value || (stored && value === original.current)) { setClash(null); setChecking(false); return }
    let on = true
    setChecking(true)
    const t = setTimeout(() => {
      check(value).then((r) => { if (on) setClash(r?.taken ? r : null) }).catch(() => { if (on) setClash(null) }).finally(() => { if (on) setChecking(false) })
    }, 450)
    return () => { on = false; clearTimeout(t) }
  }, [value, editing, check, readOnly, stored])

  const unlock = async () => {
    if (stored && value && !auto) {
      const ok = await confirmDialog({
        title: 'Change the slug?',
        description: published
          ? `${what ? `It is ${what}, and readers` : 'Readers'} can reach it now. Links to the current address stop working unless you add a redirect.`
          : `It is saved${what ? ` as ${what}` : ''}. Links and previews that use it stop working once you change it.`,
        confirmLabel: 'Edit slug',
      })
      if (!ok) return
    }
    original.current = value
    setEditing(true)
    setTimeout(() => inputRef.current?.focus(), 0)
  }
  const cancel = () => { if (value !== original.current) onChange(original.current); setEditing(false); setClash(null) }
  const regenerate = () => { const s = generate?.() ?? ''; if (s) onChange(s) }
  const canCancel = (stored || auto) && !!original.current

  if (!editing) {
    return (
      <div className={cn('space-y-1.5', className)} data-testid={testId} data-state={auto ? 'auto' : 'locked'}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-48">
            {prefix && <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-mono text-xs text-muted-foreground">{prefix}</span>}
            <Input id={id} value={value} readOnly placeholder={placeholder ?? `Made from the ${sourceLabel}`} aria-describedby={describedBy} data-testid={`${testId}-value`}
              className={cn('bg-muted/40 pr-8 font-mono text-sm focus-visible:ring-1', prefix && 'pl-6')} />
            {!auto && <Lock className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />}
          </div>
          {!readOnly && <Button type="button" variant="outline" size="sm" onClick={unlock} data-testid={`${testId}-edit`}><Pencil />Edit</Button>}
        </div>
        {auto && <p className="text-xs text-muted-foreground">Follows the {sourceLabel} until it is published. Edit to set your own.</p>}
        {children}
      </div>
    )
  }

  return (
    <div className={cn('space-y-1.5', className)} data-testid={testId} data-state="editing">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-48">
          {prefix && <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-mono text-xs text-muted-foreground">{prefix}</span>}
          <Input ref={inputRef} id={id} value={value} readOnly={readOnly} placeholder={placeholder} maxLength={maxLength} spellCheck={false} autoCapitalize="none" autoComplete="off"
            className={cn('font-mono text-sm', prefix && 'pl-6')} aria-invalid={invalid || !!clash || undefined} aria-describedby={describedBy}
            onChange={(e) => onChange(e.target.value)} onBlur={(e) => { if (normalize) { const s = normalize(e.target.value); if (s !== e.target.value) onChange(s) } }}
            onKeyDown={(e) => { if (e.key === 'Escape' && canCancel) { e.preventDefault(); cancel() } }} data-testid={`${testId}-input`} />
        </div>
        {!readOnly && (
          <div className="flex shrink-0 items-center gap-1.5">
            {generate && <Button type="button" variant="outline" size="sm" onClick={regenerate} title={`Generate from the ${sourceLabel}`} data-testid={`${testId}-generate`}><Wand2 />Generate</Button>}
            {canCancel && <Button type="button" variant="ghost" size="sm" onClick={cancel} data-testid={`${testId}-cancel`}><Undo2 />Cancel</Button>}
          </div>
        )}
      </div>
      {checking && <p className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite"><Loader2 className="size-3 animate-spin" aria-hidden />Checking the slug…</p>}
      {!checking && clash && (
        <p role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-destructive" data-testid={`${testId}-taken`}>
          <span>{clash.message ?? `“${value}” is taken.`}</span>
          {clash.suggestion && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => onChange(clash.suggestion!)} data-testid={`${testId}-suggestion`}><Check />Use {clash.suggestion}</Button>}
        </p>
      )}
      {children}
    </div>
  )
}
