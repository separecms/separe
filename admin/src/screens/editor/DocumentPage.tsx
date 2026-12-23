// 0.54 (TES-443, TES-449): the Notion-style layout of the document editor, for types with `editor.mode: "document"`.
// Editor.tsx renders it in place of the form on the "Page" tab; the header, the other tabs (field groups, plugin views,
// JSON), the footer (publish, schedule, preview), autosave, validation and the language switch stay the editor's.
// Top to bottom: the cover, the emoji icon, the title as a large input, the properties (the type's fields through
// FieldGrid's property presentation: one row each, fieldsets as sections, hidden while empty), a note's own properties
// (the built-in note type only), "+ Add property" (an empty property of the type) and "+ New property" (a field for
// every page, with schema:write; TES-650), then the body: the writing-mode Portable Text editor (slash menu,
// selection toolbar) with its outline, word count, Paste Markdown (TES-724) and a button into writing mode.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { fieldTitle, kindOf } from '@/lib/schema'
import { newKey } from '@/lib/pt'
import type { ExtraProperty, ExtraPropertyKind, FieldDef, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Command, CommandGroup, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { useProject } from '@/lib/project'
import { useForm, issuesUnder } from '@/fields/context'
import { FieldGrid, IssueList, Reveal } from '@/fields/Field'
import { PortableTextInput } from '@/fields/PortableTextInput'
import { Outline } from '@/fields/pt/WritingMode'
import { EXTRA_ICON, EXTRA_KINDS, EXTRA_MAX, ExtraProperties, Picker, isEmptyValue, nextExtraName, pageLayout, propertyIcon, propertyKind } from '@/fields/properties'
import { AddCoverButton, AddIconButton, HOVER_REVEAL, PageCover, PageIcon, type CoverValue } from './PageHeader'
import { NewPropertyDialog } from './NewPropertyDialog'
import { BodyBar, PageTitle, useBodyText, useTextField, useWidth } from './PageText'
import { FieldPresence } from '@/components/realtime/Presence' // TES-434: who is in the title and the body

/** The built-in fields when the schema carries them (the server adds them); the contract's shapes otherwise. */
const COVER_FIELD: FieldDef = { name: 'cover', type: 'image', title: 'Cover', options: { hotspot: true } }

export function DocumentPage({ typeDef, doc, onField, canWrite, noNewProperties }: {
  typeDef: TypeDef
  doc: Record<string, any>
  onField: (name: string, v: unknown) => void
  /** The person can edit this document (not only this form: a note's own properties need it too). */
  canWrite: boolean
  /** TES-586: a built-in type (a note) whose schema nobody edits: no "+ New property". */
  noNewProperties?: boolean
}) {
  const f = useForm()
  const p = useProject()
  /** TES-650: "+ New property" adds a field to the type, so it needs schema:write. */
  const canNew = !noNewProperties && p.can('schema:write')
  const layout = useMemo(() => pageLayout(typeDef), [typeDef])
  const readOnly = f.readOnly
  const coverField = typeDef.fields.find((x) => x.name === 'cover' && x.type === 'image') ?? COVER_FIELD
  const extraField = typeDef.fields.find((x) => x.name === 'extraProperties')
  const extraType = extraField?.of?.[0]?.name // the array member's name, when the schema names it

  // ---------------------------------------------------------------- title
  const titleField = layout.title
  const titleText = useTextField(titleField, doc, onField)
  const titleIssues = titleField ? issuesUnder(f.issueMap, titleField.name) : []

  // ---------------------------------------------------------------- properties: hidden while empty
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set(layout.properties.filter((p) => !isEmptyValue(doc[p.name])).map((p) => p.name)))
  const [focusName, setFocusName] = useState<string | null>(null)
  // TES-482: an inverse relation is computed (the document holds no value for it), so its row always shows; so do (N2)
  // rollups and formulas.
  const shownProps = layout.properties.filter((p) => p.type === 'inverse' || p.type === 'rollup' || p.type === 'formula' || revealed.has(p.name) || !isEmptyValue(doc[p.name]) || issuesUnder(f.issueMap, p.name).length > 0)
  const emptyProps = layout.properties.filter((p) => !shownProps.includes(p) && p.readOnly !== true)
  const reveal = (name: string) => { setRevealed((s) => new Set(s).add(name)); setFocusName(name) }
  // TES-724: a property takes the focus when it is added, not again: once it has a value, a row mounted anew (the save
  // coming back) does not pull the focus from where the person is typing now.
  const onProperty = (name: string, v: unknown) => { if (name === focusName) setFocusName(null); onField(name, v) }
  // A property added to the schema from this page shows (and takes the focus) once the schema has it.
  const [pendingNew, setPendingNew] = useState<string | null>(null)
  useEffect(() => { if (pendingNew && layout.properties.some((p) => p.name === pendingNew)) { reveal(pendingNew); setPendingNew(null) } }, [pendingNew, layout.properties])
  const [moreOpen, setMoreOpen] = useState(false)

  // ---------------------------------------------------------------- a note's own properties
  const extras: ExtraProperty[] = Array.isArray(doc.extraProperties) ? doc.extraProperties : []
  const [renameKey, setRenameKey] = useState<string | null>(null)
  const fixed = (name: string) => readOnly || typeDef.fields.some((x) => x.name === name && x.readOnly === true) // TES-583: a field outside the person's write limit
  const canExtra = layout.extra && canWrite && !fixed('extraProperties')
  const addExtra = (kind: ExtraPropertyKind, name?: string, to?: string[]) => {
    if (extras.length >= EXTRA_MAX) return
    const title = EXTRA_KINDS.find((k) => k.kind === kind)?.title ?? 'Property'
    const item: ExtraProperty = { _key: newKey(), ...(extraType ? { _type: extraType } : {}), name: name ?? nextExtraName(title, extras), kind, ...(kind === 'relation' && to?.length ? { to } : {}) }
    onField('extraProperties', [...extras, item])
    if (!name) setRenameKey(item._key)
  }
  const extraIssues = (i: number) => {
    const key = extras[i]?._key
    return [...issuesUnder(f.issueMap, `extraProperties[${i}]`), ...(key ? issuesUnder(f.issueMap, `extraProperties[_key=="${key}"]`) : [])]
  }
  const listIssues = f.issueMap.get('extraProperties') ?? []

  // ---------------------------------------------------------------- body
  const body = layout.body
  const text = useBodyText(body, doc, onField)
  const { headings } = text
  const rootRef = useRef<HTMLDivElement>(null)
  const wide = useWidth(rootRef) >= 1100
  const [outlineOpen, setOutlineOpen] = useState(false)
  const focusBody = () => rootRef.current?.querySelector<HTMLElement>('[data-testid=pt-page-editor] [contenteditable=true]')?.focus()
  const goToHeading = (key: string) => {
    if (!wide) setOutlineOpen(false)
    rootRef.current?.querySelector(`[data-block-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  const [newOpen, setNewOpen] = useState(false)
  const icon = typeof doc.icon === 'string' && doc.icon ? doc.icon : null
  const cover = doc.cover as CoverValue | undefined
  const hasCover = layout.cover && !!cover?.asset?._ref
  const addables = canWrite && !readOnly && (emptyProps.length > 0 || canExtra)

  return (
    <div ref={rootRef} className="relative pb-6" data-testid="document-page">
      {hasCover && <PageCover field={coverField} value={cover!} onChange={(v) => onField('cover', v)} readOnly={fixed('cover')} />}
      <div className={cn('mx-auto flex w-full max-w-[77rem] gap-8 px-4 sm:px-10', wide && outlineOpen ? 'justify-between' : 'justify-center')}>
        <div className="w-full max-w-[56rem] min-w-0">
          {/* head: icon, add icon / add cover, title */}
          <div className={cn('group/head', !hasCover && 'pt-8 sm:pt-12')}>
            {layout.icon && icon && <PageIcon value={icon} onChange={(v) => onField('icon', v)} readOnly={fixed('icon')} overCover={hasCover} />}
            {((layout.icon && !icon && !fixed('icon')) || (layout.cover && !hasCover && !fixed('cover'))) && (
              <div className={cn('flex h-8 items-center gap-1', icon ? 'mt-1' : hasCover ? 'mt-3' : '', HOVER_REVEAL)} data-testid="page-head-actions">
                {layout.icon && !icon && !fixed('icon') && <AddIconButton onChange={(v) => onField('icon', v)} />}
                {layout.cover && !hasCover && !fixed('cover') && <AddCoverButton field={coverField} onChange={(v) => onField('cover', v)} />}
              </div>
            )}
            {titleField && (
              <div data-path={titleField.name} className="scroll-mt-24 pt-1">
                <div className="flex items-start gap-2">
                  <PageTitle value={titleText.value} onChange={titleText.set} readOnly={titleText.readOnly} label={fieldTitle(titleField)} onEnter={focusBody} invalid={titleIssues.some((i) => i.level === 'error')} />
                  <span className="mt-2 flex min-h-6 max-w-[45%] shrink-0 items-center empty:hidden sm:mt-3" data-testid="page-title-presence"><FieldPresence field={titleField.name} /></span>
                </div>
                <IssueList issues={titleIssues} className="pb-2" />
              </div>
            )}
          </div>

          {/* properties */}
          <section aria-label="Properties" className="mt-1 space-y-px" data-testid="page-properties">
            {shownProps.length > 0 && <FieldGrid fields={shownProps} value={doc} path="" top fieldsets={typeDef.fieldsets} onFieldChange={onProperty} variant="property" autoFocus={focusName} />}
            {layout.extra && extras.length > 0 && (
              <div className="@container/props space-y-px" data-testid="extra-properties">
                <ExtraProperties items={extras} readOnly={fixed('extraProperties') || !canWrite} renameKey={renameKey} onRenamed={() => setRenameKey(null)} issuesFor={extraIssues}
                  onChange={(next) => onField('extraProperties', next)} />
              </div>
            )}
            {listIssues.length > 0 && <IssueList issues={listIssues} className="px-2 py-1" />}
            {layout.rest.length > 0 && (
              <div className="pt-1">
                <button type="button" onClick={() => setMoreOpen(!moreOpen)} aria-expanded={moreOpen}
                  className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
                  <ChevronRight className={cn('size-3.5 transition-transform', moreOpen && 'rotate-90')} />{layout.rest.length} more field{layout.rest.length === 1 ? '' : 's'}
                </button>
                <Reveal show={moreOpen}><FieldGrid fields={layout.rest} value={doc} path="" top fieldsets={typeDef.fieldsets} onFieldChange={onField} variant="property" /></Reveal>
              </div>
            )}
            {canWrite && !readOnly && (addables || canNew) && (
              <div className="flex flex-wrap items-center gap-1 pt-1" data-testid="property-actions">
                {addables && <AddPropertyMenu typeDef={typeDef} empty={emptyProps} canExtra={canExtra && extras.length < EXTRA_MAX} onReveal={reveal} onExtra={(k) => addExtra(k)} onNew={canNew ? () => setNewOpen(true) : undefined} extraHeading={`This ${(typeDef.title ?? 'note').toLowerCase()} only`} />}
                {canNew && <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-muted-foreground" onClick={() => setNewOpen(true)} data-testid="new-property"><Plus />New property</Button>}
              </div>
            )}
          </section>

          {/* body */}
          {body && (
            <section aria-label={fieldTitle(body)} className="mt-4 border-t pt-2" data-path={body.name}>
              <BodyBar body={body} text={text} outlineOpen={outlineOpen} onOutline={() => setOutlineOpen(!outlineOpen)} />
              <PortableTextInput field={body} value={text.value} onChange={text.set} path={text.path} id={'page-' + text.path} readOnly={text.readOnly} variant="page" />
            </section>
          )}
        </div>
        {body && wide && outlineOpen && (
          <nav aria-label="Outline" className="sticky top-4 hidden max-h-[calc(100vh-12rem)] w-56 shrink-0 self-start overflow-y-auto pt-24 min-[1100px]:block" data-testid="page-outline">
            <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">Outline</p>
            <Outline headings={headings} active={null} onPick={goToHeading} />
          </nav>
        )}
      </div>
      {body && !wide && (
        <Sheet open={outlineOpen} onOpenChange={setOutlineOpen}>
          <SheetContent side="right" className="w-72 max-w-[85vw] gap-0 p-0" data-testid="page-outline">
            <SheetHeader className="border-b"><SheetTitle>Outline</SheetTitle><SheetDescription className="sr-only">Headings of the text; pick one to scroll to it.</SheetDescription></SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3"><Outline headings={headings} active={null} onPick={goToHeading} /></div>
          </SheetContent>
        </Sheet>
      )}
      {canNew && <NewPropertyDialog open={newOpen} onOpenChange={setNewOpen} typeDef={typeDef} onCreated={(name) => setPendingNew(name)} />}
    </div>
  )
}

/** "+ Add property": the type's empty properties (shown on demand), then (a note) the kinds of the note's own properties. */
function AddPropertyMenu({ typeDef, empty, canExtra, onReveal, onExtra, onNew, extraHeading }: {
  typeDef: TypeDef; empty: FieldDef[]; canExtra: boolean; onReveal: (name: string) => void; onExtra: (k: ExtraPropertyKind) => void
  /** Unset: no "New property…" (without schema:write, or a built-in type whose schema nobody edits, such as a note). */
  onNew?: () => void
  /** The heading of a note's own property kinds ("This note only"). */
  extraHeading: string
}) {
  const f = useForm()
  const [open, setOpen] = useState(false)
  const run = (fn: () => void) => { setOpen(false); fn() }
  return (
    <Picker open={open} onOpenChange={setOpen} title="Add a property" className="w-64" returnFocus={false} trigger={
      <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-muted-foreground" data-testid="add-property"><Plus />Add property</Button>
    }>
      <Command loop>
        <CommandList className="max-h-80">
          {empty.length > 0 && (
            <CommandGroup heading={`${typeDef.title ?? typeDef.name} properties`}>
              {empty.map((p) => {
                const Icon = propertyIcon(p, propertyKind(p, kindOf(p, f.schema)))
                return <CommandItem key={p.name} value={`field ${p.name} ${fieldTitle(p)}`} onSelect={() => run(() => onReveal(p.name))}><Icon className="text-muted-foreground" />{fieldTitle(p)}</CommandItem>
              })}
            </CommandGroup>
          )}
          {canExtra && <>
            {empty.length > 0 && <CommandSeparator />}
            <CommandGroup heading={extraHeading}>
              {EXTRA_KINDS.map((k) => { const Icon = EXTRA_ICON[k.kind]; return <CommandItem key={k.kind} value={`extra ${k.kind} ${k.title}`} onSelect={() => run(() => onExtra(k.kind))}><Icon className="text-muted-foreground" />{k.title}</CommandItem> })}
            </CommandGroup>
          </>}
          {onNew && <>
            <CommandSeparator />
            <CommandGroup>
              <CommandItem value="new property" onSelect={() => run(onNew)}><Plus />New property…</CommandItem>
            </CommandGroup>
          </>}
        </CommandList>
      </Command>
    </Picker>
  )
}
