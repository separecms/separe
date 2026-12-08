// TES-567: the corrections and updates log of a document (types with `options.corrections`; src/schema/corrections.ts).
//   - CorrectionsInput: the built-in field in the editor, a readable list (date, kind, text) with add, edit and remove;
//   - useWhatChanged: the "What changed?" prompt of the editor's Publish when a published document is published again
//     (a note, "Minor change, no note", or Cancel). The server never asks: the prompt helps editors, it enforces nothing.
//   - OptionalNote (TES-688): the same note as an optional, collapsed block of the Schedule dialog and the bulk Publish
//     dialog, where nobody is there to ask when the publish runs.
import { useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { TypeDef } from '@/lib/types'
import { isObj } from '@/lib/schema'
import { newKey } from '@/lib/pt'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { Kbd, modKey } from '@/components/app/common'
import { isoToLocal, localToIso } from '@/fields/primitives'
import type { WidgetProps } from '@/fields/context'

export type CorrectionKind = 'correction' | 'update' | 'clarification'
export interface Correction { _key: string; _type: 'correction'; date: string; kind: CorrectionKind; text: string }
/** The kinds, as the server knows them (CORRECTION_KINDS), with their label, tone and meaning. */
export const CORRECTION_KINDS: { value: CorrectionKind; label: string; tone: Tone; hint: string }[] = [
  { value: 'correction', label: 'Correction', tone: 'warn', hint: 'A factual error was fixed' },
  { value: 'update', label: 'Update', tone: 'info', hint: 'New information was added' },
  { value: 'clarification', label: 'Clarification', tone: 'violet', hint: 'The wording was made clearer' },
]
/** The longest note (CORRECTION_TEXT_MAX on the server). */
export const CORRECTION_TEXT_MAX = 500
const kindOf = (k: unknown) => CORRECTION_KINDS.find((x) => x.value === k) ?? CORRECTION_KINDS[0]

/** The corrections field of a type (the resolved schema carries `options.corrections: { field }`), or null. */
export function correctionsFieldOf(t: Pick<TypeDef, 'type' | 'options' | 'fields'> | undefined): string | null {
  const o = t?.type === 'document' ? t.options?.corrections : undefined
  const name = o === true ? 'corrections' : isObj(o) ? (typeof o.field === 'string' && o.field ? o.field : 'corrections') : null
  return name && t!.fields.some((f) => f.name === name && f.type === 'array') ? name : null
}

/** The notes of a stored value that have a date, newest first. */
export function correctionsOf(value: unknown): Correction[] {
  if (!Array.isArray(value)) return []
  return (value.filter((c) => isObj(c) && typeof c.date === 'string' && !Number.isNaN(Date.parse(c.date))) as Correction[])
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

// ---------------------------------------------------------------- the form (kind, text, date)

interface Draft { kind: CorrectionKind; text: string; date?: string }

function NoteForm({ value, onChange, idPrefix, withDate, onSubmit }: { value: Draft; onChange: (v: Draft) => void; idPrefix: string; withDate?: boolean; onSubmit: () => void }) {
  const left = CORRECTION_TEXT_MAX - value.text.length
  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Kind</legend>
        <RadioGroup value={value.kind} onValueChange={(k) => onChange({ ...value, kind: k as CorrectionKind })} className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Kind">
          {CORRECTION_KINDS.map((k) => (
            <Label key={k.value} htmlFor={`${idPrefix}-${k.value}`} className="flex items-center gap-2 font-normal" title={k.hint}>
              <RadioGroupItem value={k.value} id={`${idPrefix}-${k.value}`} />{k.label}
            </Label>
          ))}
        </RadioGroup>
        <p className="text-xs text-muted-foreground">{kindOf(value.kind).hint}.</p>
      </fieldset>
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-text`}>What changed</Label>
        <Textarea id={`${idPrefix}-text`} rows={3} value={value.text} maxLength={CORRECTION_TEXT_MAX} autoFocus
          placeholder="For example: An earlier version gave the wrong date for the launch. It is on 3 March."
          onChange={(e) => onChange({ ...value, text: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSubmit() } }} />
        <p className="flex justify-between gap-2 text-xs text-muted-foreground"><span>Readers see this note under the article.</span><span aria-live="polite">{left < 100 ? `${left} left` : ''}</span></p>
      </div>
      {withDate && (
        <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-date`}>Date</Label>
          <Input id={`${idPrefix}-date`} type="datetime-local" className="w-full sm:w-64" value={isoToLocal(value.date)} onChange={(e) => onChange({ ...value, date: localToIso(e.target.value) || value.date })} />
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- an optional note (Schedule, bulk Publish)

/** A note to add, or nothing. */
export interface NoteDraft { kind: CorrectionKind; text: string }
/** The note to send: null when the block is closed or the text is empty (a note is never required). */
export const noteToSend = (v: NoteDraft | null): NoteDraft | null => (v && v.text.trim() ? { kind: v.kind, text: v.text.trim() } : null)

/**
 * TES-688: "What changed?" as an optional block: collapsed by default; opened, the kind and the text. `value` null is no
 * note. `hint` says which documents get it and its date. Closing the block drops the note.
 */
export function OptionalNote({ value, onChange, hint, idPrefix, onSubmit }: { value: NoteDraft | null; onChange: (v: NoteDraft | null) => void; hint: ReactNode; idPrefix: string; onSubmit?: () => void }) {
  const open = value !== null
  return (
    <Collapsible open={open} onOpenChange={(o) => onChange(o ? { kind: 'update', text: '' } : null)} className="rounded-md border" data-testid="optional-note">
      <CollapsibleTrigger asChild>
        <button type="button" className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="optional-note-toggle">
          <ChevronRight className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
          <span className="min-w-0 flex-1">What changed? <span className="font-normal text-muted-foreground">Optional note for readers</span></span>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-3 border-t px-3 py-3">
        <p className="text-xs text-muted-foreground">{hint}</p>
        {value && <NoteForm value={value} onChange={(d) => onChange({ kind: d.kind, text: d.text })} idPrefix={idPrefix} onSubmit={onSubmit ?? (() => {})} />}
      </CollapsibleContent>
    </Collapsible>
  )
}

// ---------------------------------------------------------------- the publish prompt

/** What the person chose: a note to add, a minor change (no note), or nothing (Cancel: no publish). */
export type WhatChanged = { kind: CorrectionKind; text: string } | 'minor' | null

/**
 * "What changed?" before a republish. `ask()` opens the dialog and resolves with the choice; render `dialog` once.
 * The kind starts at "update"; the note gets the time of the publish.
 */
export function useWhatChanged(): { ask: () => Promise<WhatChanged>; dialog: ReactNode } {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft>({ kind: 'update', text: '' })
  const resolve = useRef<((v: WhatChanged) => void) | null>(null)
  const done = (v: WhatChanged) => { resolve.current?.(v); resolve.current = null; setOpen(false) }
  const ask = () => new Promise<WhatChanged>((r) => { resolve.current = r; setDraft({ kind: 'update', text: '' }); setOpen(true) })
  const text = draft.text.trim()
  const submit = () => { if (text) done({ kind: draft.kind, text }) }
  const dialog = (
    <Dialog open={open} onOpenChange={(o) => { if (!o) done(null) }}>
      <DialogContent className="sm:max-w-lg" data-testid="what-changed">
        <DialogHeader>
          <DialogTitle>What changed?</DialogTitle>
          <DialogDescription>This document is already published. Tell readers what changed: the note goes to its corrections and updates with today’s date. A typo fix needs no note.</DialogDescription>
        </DialogHeader>
        <NoteForm value={draft} onChange={setDraft} idPrefix="what-changed" onSubmit={submit} />
        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" onClick={() => done(null)}>Cancel</Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="outline" onClick={() => done('minor')} data-testid="what-changed-minor">Minor change, no note</Button>
            <Button type="button" disabled={!text} onClick={submit} data-testid="what-changed-publish">Publish with note <Kbd className="border-primary-foreground/20 bg-transparent text-primary-foreground/80">{modKey}↵</Kbd></Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return { ask, dialog }
}

// ---------------------------------------------------------------- the field

/** The log as a list (newest first) with add, edit and remove; read-only without write access. */
export function CorrectionsInput({ value, onChange, readOnly, id }: WidgetProps<unknown[] | undefined>) {
  const items = correctionsOf(value)
  const [editing, setEditing] = useState<{ key: string | null; draft: Draft } | null>(null)
  const save = () => {
    if (!editing || !editing.draft.text.trim()) return
    const note = { kind: editing.draft.kind, text: editing.draft.text.trim(), date: editing.draft.date || new Date().toISOString() }
    const list = Array.isArray(value) ? value : []
    onChange(editing.key
      ? list.map((c) => (isObj(c) && c._key === editing.key ? { ...c, ...note } : c))
      : [{ _key: newKey(), _type: 'correction', ...note }, ...list])
    setEditing(null)
  }
  const remove = (key: string) => {
    const list = (Array.isArray(value) ? value : []).filter((c) => !(isObj(c) && c._key === key))
    onChange(list.length ? list : undefined)
  }
  return (
    <div className="grid gap-2" id={id} data-testid="corrections-input">
      {items.length === 0
        ? <p className="rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">No corrections or updates yet. When you publish a change readers should know about, the Studio asks what changed.</p>
        : (
          <ul className="divide-y rounded-md border" aria-label="Corrections and updates">
            {items.map((c) => {
              const k = kindOf(c.kind)
              return (
                <li key={c._key} className="flex items-start gap-3 px-3 py-2.5" data-testid="correction-item">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <ToneBadge tone={k.tone}>{k.label}</ToneBadge>
                      <time dateTime={c.date} className="text-xs text-muted-foreground">{when(c.date)}</time>
                    </div>
                    <p className="text-sm break-words whitespace-pre-line">{c.text}</p>
                  </div>
                  {!readOnly && (
                    <div className="flex shrink-0 gap-0.5">
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit the ${k.label.toLowerCase()} of ${when(c.date)}`} onClick={() => setEditing({ key: c._key, draft: { kind: k.value, text: c.text, date: c.date } })}><Pencil /></Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove the ${k.label.toLowerCase()} of ${when(c.date)}`} onClick={() => remove(c._key)}><Trash2 /></Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      {!readOnly && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing({ key: null, draft: { kind: 'correction', text: '', date: new Date().toISOString() } })} data-testid="correction-add"><Plus />Add a note</Button>
        </div>
      )}
      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null) }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing?.key ? 'Edit note' : 'Add a note'}</DialogTitle>
            <DialogDescription>A correction, an update or a clarification for readers. It is part of the draft until you publish.</DialogDescription>
          </DialogHeader>
          {editing && <NoteForm value={editing.draft} onChange={(d) => setEditing({ ...editing, draft: d })} idPrefix="correction-note" withDate onSubmit={save} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button type="button" disabled={!editing?.draft.text.trim()} onClick={save} data-testid="correction-save">{editing?.key ? 'Save' : 'Add'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
