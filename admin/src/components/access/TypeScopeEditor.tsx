// C15 (TES-517): one editor for the type scope `{ read, write }` of custom roles, project tokens and agent credentials.
// Two modes: every type (tokens: plus the private types they may read), or one read and write choice per type. The
// server normalizes `write` into `read` (src/auth/permissions.ts normalizeTypes); this editor never offers more.
import { useMemo, useState } from 'react'
import { Lock, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useProject } from '@/lib/project'
import { documentTypes } from '@/lib/schema'
import { ANY_TYPE, type TypeScope } from '@/lib/types'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/** TES-982: the read-list entry for private files of the media library (src/auth/permissions.ts); they are no document type. */
export const PRIVATE_MEDIA = 'separe.privateMedia'

type Choice = 'none' | 'read' | 'write'

/** Can documents of this type be private (a private type, or per-document visibility)? */
const holdsPrivate = (t: { visibility?: string; perDocumentVisibility?: boolean }) => t.visibility === 'private' || t.perDocumentVisibility === true

/** The scope a credential gets for "every type" (no private content) and a role (everything). */
export const allTypes = (credential: boolean): TypeScope => (credential ? { read: [ANY_TYPE], write: null } : { read: null, write: null })

/** A short description of a scope for lists ("Every type", "Reads post, author; writes post"). */
export function describeTypes(s: TypeScope | null | undefined, credential = true, /** TES-820: a type's title (default its name). */ title: (type: string) => string = (t) => t): string {
  if (!s || (s.read === null && s.write === null)) return credential ? 'Every type, private content included' : 'Every type'
  const named = (s.read ?? []).filter((t) => t !== ANY_TYPE).map((t) => (t === PRIVATE_MEDIA ? 'media files' : title(t)))
  const reads = s.read === null ? 'every type' : s.read.includes(ANY_TYPE) ? `every type${named.length ? ` + private ${named.join(', ')}` : ''}` : named.join(', ') || 'nothing'
  const writes = s.write === null ? '' : `; writes ${s.write.map(title).join(', ') || 'nothing'}`
  return `Reads ${reads}${writes}`
}

interface TypeScopeProps {
  value: TypeScope
  onChange: (v: TypeScope) => void
  /** Tokens and agent credentials: "every type" leaves out private content unless a type is ticked. Roles: everything. */
  credential: boolean
  /** Offer write choices (the role or token holds a write permission). */
  canWrite: boolean
  /** Admin tokens read and write every type; the editor only says so. */
  admin?: boolean
  idPrefix?: string
}
/** A document type as the editor lists it. */
export interface ScopeType { name: string; title?: string; visibility?: string; perDocumentVisibility?: boolean }

/** The project's editor: the types of the open project's schema. */
export function TypeScopeEditor(props: TypeScopeProps) {
  const p = useProject()
  const types = useMemo(() => documentTypes(p.schema).filter((t) => !t.name.startsWith('separe.')), [p.schema])
  return <TypeScopeFields {...props} types={types} />
}

/**
 * The editor for a given list of types (feat/org-roles: an organization role has no single schema, so its page passes
 * the type names it knows and lets people add more by name). `onAddType` shows an "Add a type" field in per-type mode.
 */
export function TypeScopeFields({ value, onChange, credential, canWrite, admin = false, idPrefix = 'types', types, onAddType, emptyText = 'The schema has no document types yet.' }: TypeScopeProps & {
  types: ScopeType[]; onAddType?: (name: string) => void; emptyText?: string
}) {
  const privateCapable = types.filter(holdsPrivate)
  if (admin) return <p className="text-sm text-muted-foreground">Admin tokens read and write every document type, private content included.</p>
  if (!types.length && !onAddType) return <p className="text-sm text-muted-foreground">{emptyText}</p>

  const some = value.read !== null && !value.read.includes(ANY_TYPE)
  const choice = (t: string): Choice => (value.write === null ? (value.read ?? []).includes(t) : value.write.includes(t)) && canWrite ? 'write' : (value.read ?? []).includes(t) ? 'read' : 'none'
  const setChoice = (t: string, c: Choice) => {
    const others = types.map((x) => x.name).filter((x) => x !== t)
    const pick = (want: Choice[]) => [...others.filter((x) => want.includes(choice(x))), ...(want.includes(c) ? [t] : [])]
    onChange({ read: [...pick(['read', 'write']), ...(media ? [PRIVATE_MEDIA] : [])], write: canWrite ? pick(['write']) : [] })
  }
  const named = (value.read ?? []).filter((t) => t !== ANY_TYPE)
  const allPrivate = value.read === null
  const setPrivate = (t: string, on: boolean) => onChange({ read: [ANY_TYPE, ...(on ? [...new Set([...named, t])] : named.filter((x) => x !== t))], write: value.write })
  const limitWrites = !some && value.write !== null
  const media = named.includes(PRIVATE_MEDIA)
  const mediaGrant = (
    <label className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
      <Checkbox id={`${idPrefix}-media`} checked={media} data-testid="scope-private-media"
        onCheckedChange={(v) => onChange({ read: v === true ? [...value.read!, PRIVATE_MEDIA] : value.read!.filter((x) => x !== PRIVATE_MEDIA), write: value.write })} />
      <span className="min-w-0 flex-1 text-sm"><span className="flex items-center gap-1.5 font-medium"><Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />Private media files</span><span className="block text-xs text-muted-foreground">Files and folders of the media library that are set to private.</span></span>
    </label>
  )

  return (
    <fieldset className="min-w-0 space-y-3">{/* min-w-0 and the list's inline-size containment: long type names must not widen the dialog at 375 px */}
      <legend className="text-sm font-medium">Document types</legend>
      <RadioGroup value={some ? 'some' : 'all'} className="flex flex-wrap gap-x-4 gap-y-2"
        onValueChange={(m) => onChange(m === 'all' ? allTypes(credential) : { read: [], write: [] })}>
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" id={`${idPrefix}-all`} />Every type</label>
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" id={`${idPrefix}-some`} />Choose per type</label>
      </RadioGroup>

      {!some && (
        <div className="space-y-3">
          {credential ? (
              <div className="space-y-2" role="group" aria-label="Private content it may read">
                <p className="text-xs text-muted-foreground">Every type without its private content. Tick a type to read its private documents too (form submissions, a private handbook, private pages), or private media files. Grant this only to credentials that need it, never to a website's read token.</p>
                <label className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
                  <Checkbox id={`${idPrefix}-allpriv`} checked={allPrivate} onCheckedChange={(v) => onChange(v === true ? { read: null, write: value.write } : { read: [ANY_TYPE], write: value.write })} />
                  <span className="flex-1 text-sm"><span className="font-medium">All private content</span><span className="block text-xs text-muted-foreground">Of every type, also types added later.</span></span>
                </label>
                {!allPrivate && mediaGrant}
                {!allPrivate && privateCapable.map((t) => (
                  <label key={t.name} className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
                    <Checkbox checked={named.includes(t.name)} onCheckedChange={(v) => setPrivate(t.name, v === true)} />
                    <span className="min-w-0 flex-1 text-sm"><span className="flex items-center gap-1.5 font-medium"><Lock className="size-3.5 shrink-0 text-muted-foreground" />{t.title ?? t.name}</span> <code className="text-xs text-muted-foreground">{t.name}</code></span>
                  </label>
                ))}
              </div>
          ) : <p className="text-xs text-muted-foreground">Every type, private content included.</p>}
          {canWrite && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox id={`${idPrefix}-limitw`} checked={limitWrites} onCheckedChange={(v) => onChange({ read: value.read, write: v === true ? [] : null })} />
                Write only some types
              </label>
              {limitWrites && (
                <div className="grid max-h-44 grid-cols-1 gap-x-4 gap-y-2 overflow-y-auto rounded-lg border p-3 sm:grid-cols-2" role="group" aria-label="Types it may write">
                  {types.map((t) => (
                    <label key={t.name} className="flex min-w-0 items-center gap-2 text-sm">
                      <Checkbox checked={value.write!.includes(t.name)} onCheckedChange={(v) => onChange({ read: value.read, write: v === true ? [...new Set([...value.write!, t.name])] : value.write!.filter((x) => x !== t.name) })} />
                      <span className="truncate">{t.title ?? t.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {some && (
        <div className="space-y-2">
          {/* TES-749 (F9): the first surprise of a type-limited role, said where the limit is set. */}
          <p className="text-xs text-muted-foreground" data-testid="type-scope-public-note">This hides drafts and private content of the other types. Published documents of a public dataset stay readable, as they are for everyone.</p>
          {onAddType && <AddType onAdd={onAddType} idPrefix={idPrefix} known={types.map((t) => t.name)} />}
          {!types.length && <p className="text-sm text-muted-foreground">{emptyText}</p>}
          {types.length > 0 && <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border [contain:inline-size]" aria-label="Access per document type">
            {types.map((t) => (
              <li key={t.name} className="flex items-center justify-between gap-3 px-3 py-2">
                <label htmlFor={`${idPrefix}-t-${t.name}`} className="min-w-0 flex-1 text-sm">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium">{holdsPrivate(t) && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Can hold private documents" />}<span className="truncate">{t.title ?? t.name}</span></span>
                  {t.title && <code className="block truncate text-xs text-muted-foreground">{t.name}</code>}
                </label>
                <Select value={choice(t.name)} onValueChange={(v) => setChoice(t.name, v as Choice)}>
                  <SelectTrigger id={`${idPrefix}-t-${t.name}`} size="sm" className="w-36 shrink-0"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No access</SelectItem>
                    <SelectItem value="read">Read</SelectItem>
                    {canWrite && <SelectItem value="write">Read and write</SelectItem>}
                  </SelectContent>
                </Select>
              </li>
            ))}
          </ul>}
          {credential && mediaGrant}
          <p className="text-xs text-muted-foreground">A type it may read is read in full, private documents included. Other types stay invisible in drafts, raw queries and private datasets; published content of public datasets stays public.</p>
        </div>
      )}
    </fieldset>
  )
}

const TYPE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
/** feat/org-roles: add a document type by name (organization roles name types their projects may have). */
function AddType({ onAdd, idPrefix, known }: { onAdd: (name: string) => void; idPrefix: string; known: string[] }) {
  const [v, setV] = useState('')
  const name = v.trim()
  const bad = !!name && (!TYPE_NAME.test(name) || known.includes(name))
  const add = () => { if (name && !bad) { onAdd(name); setV('') } }
  return (
    <div className="space-y-1">
      <Label htmlFor={`${idPrefix}-add`} className="text-xs font-normal text-muted-foreground">Add a document type by name</Label>
      <div className="flex gap-2">
        <Input id={`${idPrefix}-add`} value={v} onChange={(e) => setV(e.target.value)} placeholder="page" className="h-8 font-mono text-sm" aria-invalid={bad || undefined}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
        <Button type="button" size="sm" variant="outline" onClick={add} disabled={!name || bad}><Plus />Add</Button>
      </div>
      {bad && <p className="text-xs text-destructive">{known.includes(name) ? 'Already in the list' : 'Letters, digits and _; it starts with a letter or _'}</p>}
    </div>
  )
}
