// Field wrapper (label, description, localization badge, inline issues, jump target), the dispatcher, and the
// L2 layout grid: widths, fieldsets (accordions), and the conditions of hidden, readOnly and required (TES-517 C8).
// 0.54 (TES-443): the same Field and FieldGrid in the "property" presentation of Notion-style pages: one row per field
// (type icon, name, compact value; issues under it), fieldsets as titled property sections. Inputs that have a compact
// presentation render with `variant="property"`; the others (images, objects, maps, …) show their summary and open
// their normal input in a side sheet.
import { InvalidValue } from './InvalidValue' // TES-514
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertCircle, AlertTriangle, ChevronRight, CopyPlus, Globe, Link2, Link2Off, Lock } from 'lucide-react'
import { kindOf, fieldTitle, isRequired, localeMap, isEmpty, clone, hasLocalizedFields, nestedLocales, validationRules } from '@/lib/schema'
import { WIDTH_CLASS, WIDTH_CLASS_COMPACT, widthOf, type FieldWidth } from '@/lib/fieldtypes'
import type { DocumentWriteInfo, FieldDef, Fieldset, ValidationIssue } from '@/lib/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { FormCtx, useForm, focusWithin, issuesUnder, type WidgetProps } from './context'
import { conditionOn, type Scope } from './conditions'
import { fieldEntry } from './registry'
import { JsonInput } from './primitives'
import { usePluginField } from '@/components/plugins/PluginsProvider' // WS-A
import { PluginBoundary } from '@/components/plugins/PluginBoundary' // WS-A
import { TermsInput } from '@/components/taxonomy/TermsInput'
import { PagesInput, treeTargetOf } from '@/components/tree/PagesInput' // TES-410
import { AgentFieldButton } from '@/components/agent/AgentAssist' // WS-D ✨ assist
import { FieldCommentButton } from '@/components/comments/FieldCommentButton' // TES-521
import { FieldPresence } from '@/components/realtime/Presence' // TES-434
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { propertyKind } from './properties/model'
import { HiddenValue, PrivateBadge, PrivateIcon } from '@/components/app/Private' // TES-858: the Studio's one privacy mark
import { useOptionalProject } from '@/lib/project'
import { isPrivateField } from '@separecms/groups'
import { WithPlaceholders, placeholderKind } from '@/components/templates/Placeholders' // TES-482 (N1)
import { propertyIcon } from './properties/icons'
import { PropertyRow } from './properties/PropertyRow'
import { PropertyValue } from './properties/PropertyValue'
import { QUIET } from './properties/compact'
import { ToneBadge } from '@/components/app/ToneBadge'
import { LocaleLabel } from '@/components/i18n/LocalePicker'

const OWN_SUFFIX: Record<string, string[]> = { slug: ['.current'], image: ['.asset', '.hotspot', '.crop'], file: ['.asset'], reference: ['._ref'], geopoint: ['.lat', '.lng'], link: ['.href', '.reference', '.kind', '.text', '.anchor'], embed: ['.url'], user: ['.id'] }

export function FieldInput(props: WidgetProps) {
  const f = useForm()
  const kind = kindOf(props.field, f.schema)
  // TES-482 (N1): in a template, dates, people and references may hold placeholders (@today, @me, $parent).
  const ph = f.doc?._template === true ? placeholderKind(kind, props.field) : null
  if (ph) return <WithPlaceholders kind={ph} props={props} render={(p) => <FieldInputOf {...p} />} />
  return <FieldInputOf {...props} />
}

function FieldInputOf(props: WidgetProps) {
  const f = useForm()
  const kind = kindOf(props.field, f.schema)
  // WS-A: Studio plugins can replace the input (by options.component or by field type).
  const plugin = usePluginField(props.field, kind)
  if (plugin) {
    const renderDefault = (o: Partial<WidgetProps> = {}) => <BuiltinFieldInput {...props} {...o} />
    return <PluginBoundary plugin={plugin.plugin} where="a field input" fallback={renderDefault()}><plugin.component {...props} renderDefault={renderDefault} /></PluginBoundary>
  }
  return <BuiltinFieldInput {...props} />
}

function BuiltinFieldInput(props: WidgetProps) {
  const f = useForm()
  const kind = kindOf(props.field, f.schema)
  // WS-H: terms fields (and a term's parent) resolve to references that carry the taxonomy name.
  if (props.field.taxonomy && (kind === 'reference' || kind === 'array')) return <TermsInput {...props} />
  // TES-410: references (or arrays of only references) to one page tree type pick from the tree, with each page's path.
  if (props.variant !== 'property' && (kind === 'reference' || kind === 'array') && treeTargetOf(props.field, f.schema)) return <PagesInput {...props} />
  const entry = fieldEntry(kind, props.field)
  if (!entry) return <div className="space-y-2"><p className="flex items-center gap-2 text-xs text-amber-600"><AlertTriangle className="size-3.5" />Unknown type “{props.field.type}” — editing as JSON.</p><JsonInput {...props} /></div>
  return <entry.Input {...props} />
}

export function IssueList({ issues, className }: { issues: ValidationIssue[]; className?: string }) {
  if (!issues.length) return null
  return (
    <ul className={cn('space-y-1', className)}>
      {issues.map((i, n) => (
        <li key={n} className={cn('flex items-start gap-1.5 text-xs', i.level === 'error' ? 'text-destructive' : 'text-amber-600 dark:text-amber-400')}>
          {i.level === 'error' ? <AlertCircle className="mt-px size-3.5 shrink-0" /> : <AlertTriangle className="mt-px size-3.5 shrink-0" />}
          <span>{i.message}{i.hint && i.code !== 'required' && <span className="text-muted-foreground"> — {i.hint}</span>}</span>
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------- scope (conditions)

/** Objects from the document down to the one whose fields are being rendered (arrays skipped). */
const ScopeCtx = createContext<Record<string, any>[] | null>(null)

/** TES-583: why a field is not this person's to change, in one sentence. */
const limitReason = (l: DocumentWriteInfo, name: string) => (l.frozenFields.includes(name)
  ? 'This field decides which documents you can change, so a project admin changes it.' : `You can change ${l.limit}. Ask a project admin to change this one.`)

export function Field({ field, value, onChange, path, top, level = 0, scope, tableCell, variant, autoFocus, cellOnly }: {
  field: FieldDef; value: any; onChange: (v: any) => void; path: string; top?: boolean; level?: number; scope?: Scope
  /** TES-231: a cell of an object table; the label moves to the table header from this container width up. */
  tableCell?: 'narrow' | 'wide'
  /** 0.54 (TES-443): a property row of a Notion-style page. */
  variant?: 'form' | 'property'
  /** 0.54: focus the input (or open its picker or sheet) on mount. */
  autoFocus?: boolean
  /** 0.54: the property's value cell only, without the name (database cells: PropertyInput). */
  cellOnly?: boolean
}) {
  const f = useForm()
  const project = useOptionalProject() // TES-858: may this person read private fields?
  const kind = kindOf(field, f.schema)
  const entry = fieldEntry(kind, field)
  const plugin = usePluginField(field, kind)
  const collapsible = kind === 'object' && (level > 0 || !!field.options?.collapsible || field.options?.collapsed !== undefined)
  const [collapsed, setCollapsed] = useState(collapsible && !!field.options?.collapsed)
  useEffect(() => { if (collapsed && focusWithin(f.focus, path)) setCollapsed(false) }, [f.focus])
  if (field.hidden === true) return null // a hidden condition is decided by the grid (Reveal)

  // 0.44 (TES-421): in a one-language document (document-level i18n) `localized` has no effect.
  const localized = !!field.localized && !f.oneLanguage
  const innerPath = localized ? `${path}.${f.locale}` : path
  const map = localized ? localeMap(value, f.defaultLocale) : null
  const inner = localized ? map![f.locale] : value
  const setInner = (v: any) => {
    if (!localized) return onChange(v)
    const next = { ...map }
    if (isEmpty(v)) delete next[f.locale]
    else next[f.locale] = v
    onChange(Object.keys(next).length ? next : undefined)
  }
  const issues: ValidationIssue[] = []
  const add = (p: string, prefix?: string) => (f.issueMap.get(p) ?? []).forEach((i) => issues.push(prefix ? { ...i, message: `${prefix}: ${i.message}` } : i))
  add(path)
  if (localized) { add(innerPath); for (const l of f.locales) if (l.id !== f.locale) add(`${path}.${l.id}`, l.id.toUpperCase()) }
  for (const s of OWN_SUFFIX[kind] ?? []) add(innerPath + s)
  // TES-385: a map field's GeoJSON issues sit at .type, .coordinates and .coordinates[i][j].
  if (kind === 'geopoint') for (const p of f.issueMap.keys()) if (p.startsWith(innerPath + '.coordinates') || p === innerPath + '.type') add(p)
  const hasError = issues.some((i) => i.level === 'error')
  const id = 'f-' + innerPath.replace(/[^a-zA-Z0-9_-]/g, '_')
  const filled = localized ? f.locales.filter((l) => !isEmpty(map![l.id])).map((l) => l.id) : []
  // L2: conditional readOnly and required follow the live values.
  const lockedIf = conditionOn(field.readOnly, scope)
  // TES-247: a linked (synced) field of a translation shows the source's value and is edited on the source.
  const synced = !!top && !!f.sync?.fields.includes(field.name)
  const syncLinked = synced && !f.sync!.unlinked.includes(field.name) as boolean
  const limited = !!top && !!f.limit?.readOnlyFields.includes(field.name) // TES-583
  // TES-583: with a limit on languages only the texts in those languages are the person's. A field that holds such texts
  // deeper (the SEO object, page sections) keeps its own shape read-only and leaves the decision to the fields inside.
  const holdsTexts = !!f.languages && !localized && hasLocalizedFields({ fields: [field] }, f.schema)
  const otherLanguage = !!f.languages && (localized ? !f.languages.includes(f.locale) : !holdsTexts)
  const readOnly = f.readOnly || field.readOnly === true || lockedIf || syncLinked || otherLanguage
  // TES-748: the marker says what blocks publishing, as the server decides it. The type's published date field
  // (options.dates.published) is filled by the first publish, so a draft may leave it empty (not a release's version).
  // A field inside an object that is not there (an image not chosen yet) is not checked until the object is.
  const publishFills = !!top && f.typeDef?.options?.dates?.published === field.name && !String(f.doc?._id ?? '').startsWith('versions.')
  const parent = !top ? scope?.chain.at(-1) : undefined
  const parentAbsent = !!parent && typeof parent === 'object' && !Array.isArray(parent) && Object.keys(parent).every((k) => k === '_type')
  const required = !publishFills && !parentAbsent && (isRequired(field) || validationRules(field).some((r) => (r.level ?? 'error') === 'error' && conditionOn(r.required, scope)))
  const isGroup = kind === 'object' || kind === 'array'
  // TES-858: a private top-level field (its own visibility, or its tab's or fieldset's).
  const privateField = !!top && !!f.typeDef && f.typeDef.type === 'document' && isPrivateField(f.typeDef, field)
  const hiddenValue = privateField && !!project && !project.can('content:private-fields') // the server never sent the value
  // 0.44 (TES-421): an object whose texts are per language (the SEO fields) is not "shared": its badge says which
  // languages have content.
  const perLocale = top && !localized && !synced && !f.oneLanguage && f.locales.length > 1 && isGroup
    ? nestedLocales(field, value, f.schema, f.locales.map((l) => l.id), f.defaultLocale) : null
  const ownInput = hiddenValue ? <HiddenValue /> : <FieldInput field={field} value={inner} onChange={setInner} path={innerPath} id={id} readOnly={readOnly || holdsTexts} level={level} />
  // What is inside a read-only field is read-only too: the fields of an object, an image's alt text, the items of an array.
  const input = <FormCtx.Provider value={readOnly && !f.readOnly ? { ...f, readOnly: true } : f.languages && localized ? { ...f, languages: undefined } : f}>{ownInput}</FormCtx.Provider>
  // TES-514: a stored value that does not fit this field (of the shown language, or the whole localized value). The
  // country input shows an unknown stored code itself ("Unknown code QQ", replaceable in place), so it keeps its input;
  // the editor's "Invalid values" panel still lists the value.
  const stray = field.type === 'country' ? undefined : f.integrity?.get(innerPath) ?? (localized ? f.integrity?.get(path) : undefined)

  // 0.54 (TES-443): a property row. A compact input when the field has one (and no plugin replaces it), else the
  // summary, which opens the field's normal input in a side sheet.
  if (variant === 'property') {
    const pk = propertyKind(field, kind)
    const compact = !plugin && pk !== 'other' && pk !== 'image' && !entry?.bare
    const cell = hiddenValue ? <HiddenValue /> : compact
      ? <div className="min-w-0">
          <FieldInput field={field} value={inner} onChange={setInner} path={innerPath} id={id} readOnly={readOnly || holdsTexts} level={level} variant="property" autoFocus={autoFocus} />
        </div>
      : <PropertySheet field={field} value={value} onChange={onChange} path={path} id={id} autoFocus={autoFocus} invalid={hasError} />
    if (cellOnly) return cell
    return (
      <PropertyRow path={path} icon={propertyIcon(field, pk)} nameFor={id} required={required} issues={issues} testId={`property-${field.name}`}
        name={<>{fieldTitle(field)}{localized && <span className="ml-1.5 font-mono text-[10px] text-muted-foreground/80 uppercase" aria-label={`in ${f.locale}`}>{f.locale}</span>}{synced && syncLinked && <Link2 className="ml-1 inline size-3" aria-label="synced from the source" />}{privateField && <PrivateIcon kind="field" className="ml-1 align-middle" />}<span className="ml-1.5 inline-flex align-middle empty:hidden"><FieldPresence field={field.name} path={top ? undefined : path} /></span></>}>
        {cell}
      </PropertyRow>
    )
  }

  // Inputs that draw their own chrome (message callouts).
  if (entry?.bare) return <div data-path={path} className="scroll-mt-24">{input}</div>

  return (
    <div data-path={path} className={cn('group/field scroll-mt-24 rounded-lg transition-shadow', isGroup && level === 0 ? 'space-y-2.5' : 'space-y-2')}>
      <div className={cn('flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1', tableCell === 'narrow' && '@min-[28rem]:sr-only', tableCell === 'wide' && '@min-[40rem]:sr-only')}>
        {collapsible ? (
          <button type="button" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed} className="-ml-1 flex items-center gap-1 rounded px-1 text-sm font-medium hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronRight className={cn('size-3.5 transition-transform', !collapsed && 'rotate-90')} />{fieldTitle(field)}
          </button>
        ) : <label htmlFor={id} className="text-sm font-medium">{fieldTitle(field)}</label>}
        {required && <span className="text-xs text-destructive animate-in fade-in" aria-label="required">*</span>}
        {privateField && <PrivateBadge kind="field" />}
        <FieldPresence field={field.name} path={top ? undefined : path} />{/* TES-592: nested fields show who is in them too */}
        {localized && (
          <Tooltip><TooltipTrigger asChild>
            <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[10px] font-medium uppercase"><Globe className="size-3" />{f.locale}
              {f.locales.length > 1 && <span className="ml-0.5 flex gap-0.5">{f.locales.map((l) => <span key={l.id} className={cn('size-1.5 rounded-full', filled.includes(l.id) ? 'bg-emerald-500' : 'bg-muted-foreground/30')} />)}</span>}
            </Badge>
          </TooltipTrigger><TooltipContent>Localized · filled in {filled.length ? filled.join(', ').toUpperCase() : 'no locale yet'}</TooltipContent></Tooltip>
        )}
        {localized && !readOnly && f.locales.length > 1 && <CopyFromLocale current={f.locale} locales={f.locales.filter((l) => l.id !== f.locale && !isEmpty(map![l.id]))} onPick={(l) => setInner(clone(map![l]))} label={fieldTitle(field)} />}
        {synced && <SyncBadge linked={syncLinked} canEdit={!f.readOnly} onToggle={() => f.sync!.toggle(field.name, syncLinked)} label={fieldTitle(field)} />}
        {perLocale && (
          <Tooltip><TooltipTrigger asChild>
            <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[10px] font-medium uppercase" data-testid="per-locale-badge"><Globe className="size-3" />{f.locale}
              <span className="ml-0.5 flex gap-0.5">{f.locales.map((l) => <span key={l.id} className={cn('size-1.5 rounded-full', perLocale.includes(l.id) ? 'bg-emerald-500' : 'bg-muted-foreground/30')} />)}</span>
            </Badge>
          </TooltipTrigger><TooltipContent className="max-w-64">Texts per language, settings shared · content in {perLocale.length ? perLocale.join(', ').toUpperCase() : 'no language yet'}</TooltipContent></Tooltip>
        )}
        {/* TES-825: only localized fields are marked (the language badge); a field without one has one value for every language. */}
        {field.deprecated && <ToneBadge tone="warn" className="h-5 px-1.5 text-[10px]">deprecated</ToneBadge>}
        {(readOnly || holdsTexts) && !f.readOnly && !syncLinked && kind !== 'inverse' && kind !== 'rollup' && kind !== 'formula' && <Tooltip><TooltipTrigger asChild><Lock className="size-3 text-muted-foreground" aria-label="read-only" /></TooltipTrigger><TooltipContent className="max-w-72">{limited || otherLanguage ? limitReason(f.limit!, field.name) : holdsTexts && !readOnly ? `You can change only its texts in ${f.languages!.map((l) => f.locales.find((x) => x.id === l)?.title ?? l).join(', ')}.` : lockedIf ? 'Read-only because of another field' : 'Read-only'}</TooltipContent></Tooltip>}
        {!readOnly && <AgentFieldButton field={field} path={path} kind={kind} locale={localized ? f.locale : undefined} />}
        {top && !tableCell && <FieldCommentButton path={path} title={fieldTitle(field)} />}{/* TES-521 */}
      </div>
      {field.description && !collapsed && <p className="-mt-1 text-xs text-muted-foreground">{field.description}</p>}
      {!collapsed && stray && <InvalidValue issue={stray} label={fieldTitle(field)} readOnly={f.readOnly} onReset={() => (localized && stray.path === path ? onChange(undefined) : setInner(undefined))} />}
      {!collapsed && stray?.kind !== 'wrong_type' && <div className={cn(hasError && '[&_input]:border-destructive/60 [&_textarea]:border-destructive/60')}>{input}</div>}
      <IssueList issues={issues} />
    </div>
  )
}

/** 0.54 (TES-443): a property without a compact input: its summary, a button that opens its normal input in a sheet. */
function PropertySheet({ field, value, onChange, path, id, autoFocus, invalid }: { field: FieldDef; value: any; onChange: (v: any) => void; path: string; id: string; autoFocus?: boolean; invalid?: boolean }) {
  const f = useForm()
  const [open, setOpen] = useState(!!autoFocus)
  const title = fieldTitle(field)
  return (
    <>
      <button id={id} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={`Edit ${title}`} aria-invalid={invalid || undefined}
        className={cn(QUIET, 'flex items-center gap-2 text-left')} data-testid="property-sheet-trigger">
        <PropertyValue field={field} value={value} locale={f.locale} />
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-lg" data-testid="property-sheet">
          <SheetHeader className="border-b"><SheetTitle>{title}</SheetTitle><SheetDescription className={field.description ? undefined : 'sr-only'}>{field.description ?? `Edit ${title}`}</SheetDescription></SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4"><Field field={{ ...field, description: undefined }} value={value} onChange={onChange} path={path} top /></div>
        </SheetContent>
      </Sheet>
    </>
  )
}

/** 0.54 (TES-443): a fieldset among the properties: a titled section (collapsible like its accordion). */
function PropertySection({ set, paths, children }: { set: Fieldset; paths: string[]; children: ReactNode }) {
  const f = useForm()
  const collapsible = set.collapsible !== false && (set.collapsible || set.collapsed !== undefined)
  const [open, setOpen] = useState(!(collapsible && set.collapsed))
  useEffect(() => { if (!open && paths.some((p) => focusWithin(f.focus, p))) setOpen(true) }, [f.focus])
  const errors = paths.flatMap((p) => issuesUnder(f.issueMap, p)).filter((i) => i.level === 'error').length
  const title = set.title || set.name
  const bodyId = `ps-${set.name}`
  return (
    <section role="group" aria-label={title} data-fieldset={set.name} className="pt-3">
      {collapsible ? (
        <h3 className="m-0">
          <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}
            className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronRight className={cn('size-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />{title}{set.visibility === 'private' && <PrivateIcon kind="field" inline />}
            {!open && errors > 0 && <Badge variant="destructive" className="ml-auto h-4 px-1.5 text-[10px]">{errors}</Badge>}
          </button>
        </h3>
      ) : <h3 className="m-0 flex h-7 items-center px-2 text-xs font-medium text-muted-foreground">{title}</h3>}
      {set.description && open && <p className="px-2 pb-1 text-xs text-muted-foreground">{set.description}</p>}
      <Reveal show={open}><div id={bodyId} className="space-y-px">{children}</div></Reveal>
    </section>
  )
}

// ---------------------------------------------------------------- TES-247: translation helpers

/** Field-level i18n: fill the current language from another language's value (a starting point for translating). */
function CopyFromLocale({ current, locales, onPick, label }: { current: string; locales: { id: string; title?: string }[]; onPick: (l: string) => void; label: string }) {
  if (!locales.length) return null
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" className="size-5 text-muted-foreground opacity-70 hover:opacity-100 focus-visible:opacity-100" aria-label={`Copy ${label} from another language`}><CopyPlus className="size-3.5" /></Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Copy from another language</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Copy into {current.toUpperCase()} from</DropdownMenuLabel>
        {locales.map((l) => <DropdownMenuItem key={l.id} onSelect={() => onPick(l.id)}><LocaleLabel locale={l} /></DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Document-level translation sync: "Synced" (read-only, follows the source) with Unlink, or "Unlinked" with Relink. */
function SyncBadge({ linked, canEdit, onToggle, label }: { linked: boolean; canEdit: boolean; onToggle: () => void; label: string }) {
  return (
    <span className="inline-flex items-center gap-1" data-testid="sync-badge">
      <Tooltip><TooltipTrigger asChild>
        <Badge variant="outline" className={cn('h-5 gap-1 px-1.5 text-[10px] font-medium', linked ? 'border-sky-500/40 text-sky-700 dark:text-sky-300' : 'text-muted-foreground')}>
          {linked ? <Link2 className="size-3" /> : <Link2Off className="size-3" />}{linked ? 'Synced' : 'Unlinked'}
        </Badge>
      </TooltipTrigger><TooltipContent className="max-w-64">{linked ? 'Copied from the source document on every save. Edit it there, or unlink it to keep a value for this language.' : 'This translation keeps its own value. Relink to follow the source document again.'}</TooltipContent></Tooltip>
      {canEdit && <Button type="button" variant="ghost" size="xs" className="h-5 px-1.5 text-[11px]" onClick={onToggle} aria-label={`${linked ? 'Unlink' : 'Relink'} ${label}`}>{linked ? 'Unlink' : 'Relink'}</Button>}
    </span>
  )
}

// ---------------------------------------------------------------- reveal (conditional fields)

/** Height + opacity transition for fields that appear and disappear (reduced motion: instant). */
export function Reveal({ show, className, children }: { show: boolean; className?: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(show)
  const [open, setOpen] = useState(show)
  const [settled, setSettled] = useState(true)
  // Shown from the start: nothing animates, so the content is settled (not clipped) at once. Clipping only while the
  // height moves; otherwise it cuts the focus ring of every input inside.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    const ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220
    if (show) {
      setMounted(true); setSettled(false)
      let t: ReturnType<typeof setTimeout> | undefined
      // transitionend does not fire with reduced motion (no transition): settle after the duration in any case.
      const r = requestAnimationFrame(() => requestAnimationFrame(() => { setOpen(true); t = setTimeout(() => setSettled(true), ms) }))
      return () => { cancelAnimationFrame(r); clearTimeout(t) }
    }
    setSettled(false); setOpen(false)
    const t = setTimeout(() => setMounted(false), ms)
    return () => clearTimeout(t)
  }, [show])
  if (!mounted) return null
  return (
    <div className={cn('grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none', open ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0', className)}
      aria-hidden={!open || undefined} inert={!open || undefined} onTransitionEnd={(e) => { if (e.target === e.currentTarget && open) setSettled(true) }}>
      <div className={cn('min-h-0 min-w-0', !(open && settled) && 'overflow-hidden')}>{children}</div>
    </div>
  )
}

// ---------------------------------------------------------------- grid

interface GridItem { kind: 'field'; field: FieldDef; width: FieldWidth }
type Block = GridItem | { kind: 'fieldset'; set: Fieldset; items: GridItem[] }

const COLUMNS: Record<number, FieldWidth> = { 1: 'full', 2: '1/2', 3: '1/3', 4: '1/4' }

/** Group fields into blocks: plain fields and fieldsets (at their first member's position). */
function layout(fields: FieldDef[], fieldsets: Fieldset[] | undefined, schema: any, fallback: FieldWidth = 'full'): Block[] {
  const sets = new Map((fieldsets ?? []).filter((s) => s?.name).map((s) => [s.name, s]))
  const blocks: Block[] = []
  const open = new Map<string, Extract<Block, { kind: 'fieldset' }>>()
  const item = (fd: FieldDef, fallback: FieldWidth = 'full'): GridItem => ({ kind: 'field', field: fd, width: widthOf(fd, fallback) })
  void schema
  for (const fd of fields) {
    if (fd.hidden === true) continue
    const set = fd.fieldset ? sets.get(fd.fieldset) : undefined
    if (!set) { blocks.push(item(fd, fallback)); continue }
    let b = open.get(set.name)
    if (!b) { b = { kind: 'fieldset', set, items: [] }; open.set(set.name, b); blocks.push(b) }
    b.items.push(item(fd, COLUMNS[Number(set.columns)] ?? 'full'))
  }
  return blocks
}

/**
 * The editor grid: 12 columns from 40rem of container width (full width below), fieldsets as accordions, fields
 * shown or hidden by their conditions. `onFieldChange(name, value)` receives top-level keys of `value`.
 */
export function FieldGrid({ fields, value, onFieldChange, path, level = 0, fieldsets, top, compact, columns, table, variant, autoFocus }: {
  fields: FieldDef[]; value: any; onFieldChange: (name: string, v: any) => void; path: string; level?: number; fieldsets?: Fieldset[]; top?: boolean
  /** 0.54 (TES-443): property rows (a Notion-style page); fieldsets become property sections. */
  variant?: 'form' | 'property'
  /** 0.54: the name of the field whose input takes the focus on mount (a property just added). */
  autoFocus?: string | null
  /** Widths apply from 24rem instead of 40rem (repeater rows). */
  compact?: boolean
  /** TES-231: default width of fields without their own `width` (1–4 per row; an object's `options.columns`). */
  columns?: number
  /** TES-231: an object's `layout: "table"`: one row with the labels as a header (stacked on narrow containers). */
  table?: boolean
}) {
  const widths = compact ? WIDTH_CLASS_COMPACT : WIDTH_CLASS
  const f = useForm()
  const outer = useContext(ScopeCtx)
  const obj = value && typeof value === 'object' ? value : {}
  const chain = top ? [f.doc] : outer ? [...outer, obj] : [f.doc, obj]
  const scope: Scope = { root: f.doc, chain, locale: f.locale, defaultLocale: f.defaultLocale }
  const blocks = layout(fields, table ? undefined : fieldsets, f.schema, COLUMNS[Number(columns)] ?? 'full')
  const at = (name: string) => (path ? `${path}.${name}` : name)
  const visible = (fd: FieldDef) => !conditionOn(fd.hidden, scope)

  if (variant === 'property') {
    const row = (fd: FieldDef) => (
      <Reveal key={fd.name} show={visible(fd)}>
        <Field field={fd} value={obj[fd.name]} level={level} path={at(fd.name)} top={top} scope={scope} variant="property" autoFocus={autoFocus === fd.name} onChange={(v) => onFieldChange(fd.name, v)} />
      </Reveal>
    )
    return (
      <ScopeCtx.Provider value={chain}>
        <div className="@container/props space-y-px" data-property-list>
          {blocks.map((b) => b.kind === 'field' ? row(b.field) : (
            <Reveal key={`set:${b.set.name}`} show={b.items.some((it) => visible(it.field))}>
              <PropertySection set={b.set} paths={b.items.map((it) => at(it.field.name))}>{b.items.map((it) => row(it.field))}</PropertySection>
            </Reveal>
          ))}
        </div>
      </ScopeCtx.Provider>
    )
  }

  if (table) {
    const cells = blocks.flatMap((b) => (b.kind === 'field' ? [b.field] : b.items.map((it) => it.field)))
    const cols = { '--cols': `repeat(${cells.length}, minmax(0, 1fr))` } as CSSProperties
    // Up to three columns fit the editor pane next to the desk lists; more need a wider container.
    const size = cells.length > 3 ? 'wide' : 'narrow'
    const at28 = size === 'narrow'
    return (
      <ScopeCtx.Provider value={chain}>
        <div className="@container" data-object-layout="table">
          <div className="overflow-hidden rounded-lg border bg-card">
            <div aria-hidden className={cn('hidden gap-x-3 border-b bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground', at28 ? '@min-[28rem]:grid @min-[28rem]:[grid-template-columns:var(--cols)]' : '@min-[40rem]:grid @min-[40rem]:[grid-template-columns:var(--cols)]')} style={cols}>
              {cells.map((fd) => <span key={fd.name} className="truncate">{fieldTitle(fd)}{isRequired(fd) && <span className="text-destructive"> *</span>}</span>)}
            </div>
            <div className={cn('grid grid-cols-1 gap-x-3 gap-y-4 p-3', at28 ? '@min-[28rem]:[grid-template-columns:var(--cols)]' : '@min-[40rem]:[grid-template-columns:var(--cols)]')} style={cols}>
              {cells.map((fd) => (
                <div key={fd.name} className="min-w-0">
                  <Reveal show={visible(fd)}>
                    <Field field={fd} value={obj[fd.name]} level={level} path={at(fd.name)} scope={scope} tableCell={size} onChange={(v) => onFieldChange(fd.name, v)} />
                  </Reveal>
                </div>
              ))}
            </div>
          </div>
        </div>
      </ScopeCtx.Provider>
    )
  }

  const renderItem = (it: GridItem) => {
    const fd = it.field
    return (
      <Reveal key={fd.name} show={visible(fd)} className={widths[it.width]}>
        <Field field={fd} value={obj[fd.name]} level={level} path={at(fd.name)} top={top} scope={scope} onChange={(v) => onFieldChange(fd.name, v)} />
      </Reveal>
    )
  }
  return (
    <ScopeCtx.Provider value={chain}>
      <div className="@container">
        <div className={cn('grid grid-cols-12 gap-x-4', top ? 'gap-y-8' : compact ? 'gap-y-3' : 'gap-y-5')}>
          {blocks.map((b) => {
            if (b.kind === 'field') return renderItem(b)
            const any = b.items.some((it) => visible(it.field))
            return (
              <Reveal key={`set:${b.set.name}`} show={any} className={WIDTH_CLASS.full}>
                <FieldsetBox set={b.set} paths={b.items.map((it) => at(it.field.name))}>
                  {b.items.map(renderItem)}
                </FieldsetBox>
              </Reveal>
            )
          })}
        </div>
      </div>
    </ScopeCtx.Provider>
  )
}

function FieldsetBox({ set, paths, children }: { set: Fieldset; paths: string[]; children: ReactNode }) {
  const f = useForm()
  const collapsible = set.collapsible !== false && (set.collapsible || set.collapsed !== undefined)
  const [open, setOpen] = useState(!(collapsible && set.collapsed))
  useEffect(() => { if (!open && paths.some((p) => focusWithin(f.focus, p))) setOpen(true) }, [f.focus])
  const nested = paths.flatMap((p) => issuesUnder(f.issueMap, p))
  const errors = nested.filter((i) => i.level === 'error').length
  const title = set.title || set.name
  const bodyId = `fs-${set.name}`
  const head = (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2 text-sm font-semibold">{title}{set.visibility === 'private' && (collapsible ? <PrivateIcon kind="field" inline /> : <PrivateBadge kind="field" />)}</span>
      {set.description && <span className="block text-xs font-normal text-muted-foreground">{set.description}</span>}
    </span>
  )
  return (
    <section role="group" aria-label={title} data-fieldset={set.name} className={cn('rounded-xl border bg-card shadow-xs', errors > 0 && !open && 'border-destructive/50')}>
      {collapsible ? (
        <h3 className="m-0">
          <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}
            className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
            {head}
            {!open && errors > 0 && <Badge variant="destructive" className="h-5 px-1.5 text-[10px]">{errors} error{errors > 1 ? 's' : ''}</Badge>}
          </button>
        </h3>
      ) : <div className="flex px-4 pt-3">{head}</div>}
      <Reveal show={open}>
        <div id={bodyId} className={cn('px-4 pb-4', collapsible ? 'border-t pt-4' : 'pt-3')}>
          <div className="@container"><div className="grid grid-cols-12 gap-x-4 gap-y-5">{children}</div></div>
        </div>
      </Reveal>
    </section>
  )
}

export function FieldList({ fields, value, onChange, path, level = 0, exclude = [], fieldsets, compact, columns, table }: {
  fields: FieldDef[]; value: any; onChange: (v: any) => void; path: string; level?: number; exclude?: string[]; fieldsets?: Fieldset[]; compact?: boolean; columns?: number; table?: boolean
}) {
  const obj = value && typeof value === 'object' ? value : {}
  return (
    <FieldGrid fields={exclude.length ? fields.filter((fd) => !exclude.includes(fd.name)) : fields} value={obj} path={path} level={level + 1} fieldsets={fieldsets} compact={compact} columns={columns} table={table}
      onFieldChange={(name, v) => { const next = { ...obj }; if (v === undefined) delete next[name]; else next[name] = v; onChange(next) }} />
  )
}
