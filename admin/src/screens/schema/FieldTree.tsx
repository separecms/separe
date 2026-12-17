// Schema screen: a type's fields as a tree. Each row: the field kind's icon, the title and the name, the type in words
// ("Reference → Page, Blog post", "Select · 5 options" with the options one click away, "List of Hero, Call to action"),
// the rules compact and the flags as icons. Nested object fields and the kinds of items a list holds are indented with
// guide lines and fold; fieldsets fold like the editor's; groups (the editor's tabs) are sections. Fields that options
// or plugins add are marked.
import { createContext, useContext, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronRight, EyeOff, Globe, PenOff, Puzzle, Rows3, Sparkles, Split } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { childNodes, describeField, sentenceCase, fieldFlags, fieldLayout, fieldNode, pluginOf, typeTitle, type BuiltinSource, type FieldDef, type Fieldset, type FieldNode, type LayoutSection, type NamedField, type SchemaDef } from './model'
import { fieldIcon } from './icons'
import { PrivateBadge } from '@/components/app/Private' // TES-858
import { isPrivateField } from '@separecms/groups'

interface TreeCtx { schema: SchemaDef; builtins: Map<string, BuiltinSource>; hrefOf: (type: string) => string; expand: 'auto' | 'all' | 'none'; privateNames?: Set<string> }
const Ctx = createContext<TreeCtx | null>(null)
const useTree = () => useContext(Ctx)!


/** A small, focusable hint (keyboard users reach the tooltip too). */
function Hint({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={label} className={cn('inline-flex shrink-0 items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60', className)}>{children}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{label}</TooltipContent>
    </Tooltip>
  )
}

function TypeLink({ name }: { name: string }) {
  const { schema, hrefOf } = useTree()
  const t = schema.types.find((x) => x.name === name)
  if (!t) return <code className="font-mono text-xs">{name}</code>
  return <Link to={hrefOf(name)} className="font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground">{typeTitle(t)}</Link>
}

/** The field's type in words, with links to the types it uses and its options one click away. */
function TypeSummary({ field }: { field: FieldDef }) {
  const { schema } = useTree()
  const d = describeField(field, schema)
  const list = (names: string[]) => names.slice(0, 3).map((n, i) => <span key={n}>{i ? ', ' : ''}<TypeLink name={n} /></span>)
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1 text-[13px] text-muted-foreground" data-testid="field-type">
      {/* The spaces between the parts keep the text readable for screen readers and copy (flex ignores them). */}
      {d.objectType ? <><span>Object</span> <span aria-hidden>·</span> <TypeLink name={d.objectType} /></> : <span className="text-foreground/80">{d.label}</span>}
      {d.targets && d.targets.length > 0 && <> <span aria-hidden>→</span> {list(d.targets)}{d.targets.length > 3 && <span> +{d.targets.length - 3}</span>}</>}
      {d.members && d.members.length > 0 && <> </>}
      {d.members && d.members.length > 0 && <span className="min-w-0 [overflow-wrap:anywhere]">{d.kind === 'portableText' ? `with ${d.members.join(', ')}` : `of ${d.members.join(', ')}`}</span>}
      {d.options && d.options.length > 0 && ' '}
      {d.options && d.options.length > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="rounded-sm underline decoration-dotted underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
              {d.options.length} {d.options.length === 1 ? 'option' : 'options'}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-3" align="start">
            <p className="mb-2 text-xs font-medium text-muted-foreground">Options of {field.title || ('name' in field && field.name ? sentenceCase(field.name) : 'this field')}</p>
            <ul className="flex flex-wrap gap-1">{d.options.map((o) => <li key={o} className="rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono text-xs">{o}</li>)}</ul>
          </PopoverContent>
        </Popover>
      )}
    </span>
  )
}

function Flags({ field, builtin, priv }: { field: FieldDef; builtin?: BuiltinSource; priv?: boolean }) {
  const { schema } = useTree()
  const f = fieldFlags(field)
  const plugin = pluginOf(field, schema)
  const computed = field.type === 'rollup' || field.type === 'formula' || field.type === 'inverse'
  return (
    <span className="flex shrink-0 flex-wrap items-center gap-1.5">
      {priv && <PrivateBadge kind="field" />}{/* TES-858 */}
      {f.required && <span className={cn('rounded-md px-1.5 py-px text-[11px] font-medium', f.required === 'error' ? 'bg-foreground/[0.07] text-foreground' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300')}>{f.required === 'error' ? 'Required' : 'Required (warning)'}</span>}
      {f.rules.length > 0 && <span className="text-[11px] text-muted-foreground">{f.rules.join(' · ')}</span>}
      {f.deprecated && <span className="rounded-md bg-destructive/10 px-1.5 py-px text-[11px] font-medium text-destructive">Deprecated</span>}
      {builtin && <Hint label={builtin.hint}><span className="inline-flex items-center gap-1 rounded-md border border-dashed px-1.5 py-px text-[11px] text-muted-foreground" data-testid="builtin-field"><Sparkles className="size-3" aria-hidden />{builtin.label}</span></Hint>}
      {plugin && <Hint label={`The ${plugin} plugin provides this field's type`}><span className="inline-flex items-center gap-1 rounded-md border border-dashed px-1.5 py-px text-[11px] text-muted-foreground"><Puzzle className="size-3" aria-hidden />{plugin}</span></Hint>}
      {f.localized && <Hint label="Localized: a value per language" className="text-muted-foreground"><Globe className="size-3.5" aria-hidden /></Hint>}
      {f.conditional && <Hint label="Conditional: shown, required or read-only only when a condition holds" className="text-muted-foreground"><Split className="size-3.5" aria-hidden /></Hint>}
      {/* TES-482 (N2): computed fields (rollups, formulas, inverse relations) store nothing; that is not a read-only setting. */}
      {computed
        ? <Hint label="Computed when it is read: nothing is stored"><span className="rounded-md border border-dashed px-1.5 py-px text-[11px] text-muted-foreground" data-testid="computed-field">Computed</span></Hint>
        : f.readOnly && <Hint label="Read-only in the Studio" className="text-muted-foreground"><PenOff className="size-3.5" aria-hidden /></Hint>}
      {f.hidden && <Hint label="Hidden in the Studio" className="text-muted-foreground"><EyeOff className="size-3.5" aria-hidden /></Hint>}
    </span>
  )
}

function Row({ node, depth }: { node: FieldNode; depth: number }) {
  const { schema, builtins, expand, privateNames } = useTree()
  const field = node.field
  const kids = node.children()
  const [open, setOpen] = useState(() => expand === 'all' || (expand === 'auto' && depth === 0 && !node.member && kids.length > 0 && kids.length <= 8))
  const d = describeField(field, schema)
  const Icon = fieldIcon(d.kind)
  const name = 'name' in field ? field.name : undefined
  const title = field.title || (name ? sentenceCase(name) : d.objectType ? typeTitle(schema.types.find((t) => t.name === d.objectType)) : d.label)
  const builtin = depth === 0 && name ? builtins.get(name) : undefined
  const description = field.description?.replace(/\*\*?|`/g, '')
  return (
    <li className="min-w-0" data-field={name ?? undefined} data-member={node.member || undefined}>
      <div className={cn('flex min-w-0 items-start gap-2 py-2 pr-3', builtin && 'bg-muted/25')}>
        {kids.length > 0
          ? <button type="button" className="mt-0.5 -ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
              aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the ${node.member ? 'fields of' : 'contents of'} ${title}`} onClick={() => setOpen((o) => !o)}>
              <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
            </button>
          : <span className="size-5 shrink-0" aria-hidden />}
        <span className={cn('mt-px flex size-6 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground', node.member && 'border-dashed')} aria-hidden><Icon className="size-3.5" /></span>
        <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-4 gap-y-1">
          <div className="min-w-0 flex-1 basis-44">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              {/* TES-758: a kind of item is marked by its dashed icon and the list it is in ("Inside …"), not a prefix: "Item: Item item" read badly. */}
              <span className="text-sm font-medium [overflow-wrap:anywhere]">{title}</span>
              {name && <code className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{name}</code>}
            </div>
            {description && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]" title={description}>{description}</p>}
          </div>
          <div className="flex min-w-0 basis-full flex-wrap items-center justify-between gap-x-3 gap-y-1 sm:basis-auto sm:justify-end">
            <TypeSummary field={field} />
            <Flags field={field} builtin={builtin} priv={depth === 0 && !node.member && !!name && !!privateNames?.has(name)} />
          </div>
        </div>
      </div>
      {open && kids.length > 0 && (
        <ul role="list" className="ml-[1.3rem] border-l border-border pl-3" aria-label={`Inside ${title}`}>
          {kids.map((k) => <Row key={k.key} node={k} depth={depth + 1} />)}
        </ul>
      )}
    </li>
  )
}

function FieldsetRow({ fieldset, fields, depth }: { fieldset: Fieldset; fields: NamedField[]; depth: number }) {
  const { schema, expand } = useTree()
  const [open, setOpen] = useState(expand !== 'none')
  const title = fieldset.title || sentenceCase(fieldset.name)
  return (
    <li className="min-w-0" data-fieldset={fieldset.name}>
      <div className="flex min-w-0 items-center gap-2 py-2 pr-3">
        <button type="button" className="-ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
          aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the fieldset ${title}`} onClick={() => setOpen((o) => !o)}>
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        </button>
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden><Rows3 className="size-3.5" /></span>
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">Fieldset · {fields.length} {fields.length === 1 ? 'field' : 'fields'}{fieldset.collapsed ? ' · starts folded' : ''}</span>
      </div>
      {open && <ul role="list" className="ml-[1.3rem] border-l border-border pl-3">{fields.map((f) => <Row key={f.name} node={fieldNode(f, schema, f.name)} depth={depth} />)}</ul>}
    </li>
  )
}

function Section({ section, depth }: { section: LayoutSection; depth: number }) {
  const { schema } = useTree()
  return (
    <ul role="list" className="divide-y divide-border/70 pl-3">
      {section.items.map((it) => it.kind === 'field'
        ? <Row key={it.field.name} node={fieldNode(it.field, schema, it.field.name)} depth={depth} />
        : <FieldsetRow key={`fs-${it.fieldset.name}`} fieldset={it.fieldset} fields={it.fields} depth={depth} />)}
    </ul>
  )
}

/** The fields of a type (or the extra fields of a taxonomy), grouped by the type's groups and fieldsets. */
export function FieldTree({ type, fields, schema, builtins, hrefOf, expand = 'auto' }: {
  type: { type?: string; fields: NamedField[]; fieldsets?: Fieldset[]; groups?: { name: string; title: string; default?: boolean; visibility?: string }[] }
  fields: NamedField[]; schema: SchemaDef; builtins: Map<string, BuiltinSource>; hrefOf: (type: string) => string; expand?: TreeCtx['expand']
}) {
  const sections = fieldLayout(type, fields)
  // TES-858: private fields of a document type (their own visibility, a private tab or fieldset).
  const privateNames = new Set(type.type === 'document' ? fields.filter((f) => isPrivateField(type, f)).map((f) => f.name) : [])
  return (
    <Ctx.Provider value={{ schema, builtins, hrefOf, expand, privateNames }}>
      <div className="divide-y overflow-hidden rounded-xl border bg-card" data-testid="field-tree">
        {sections.map((s, i) => (
          <div key={s.group?.name ?? `s${i}`} role="group" aria-label={s.group ? `Group ${s.group.title}` : 'Fields'}>
            {s.group && (
              <div className="flex items-center gap-2 bg-muted/40 px-4 py-1.5 text-xs font-medium text-muted-foreground">
                <span>Group <span className="text-foreground">{s.group.title}</span>{s.group.default ? ' · opens first' : ''}</span>
                {'visibility' in s.group && s.group.visibility === 'private' && <PrivateBadge kind="field" />}
                <span className="ml-auto tabular-nums">{s.items.reduce((n, it) => n + (it.kind === 'field' ? 1 : it.fields.length), 0)}</span>
              </div>
            )}
            {!s.group && sections.length > 1 && <div className="bg-muted/40 px-4 py-1.5 text-xs font-medium text-muted-foreground">In every group</div>}
            <Section section={s} depth={0} />
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}

/** Number of rows a type's tree can open (to offer Expand all only when there is something to expand). */
export const hasNested = (fields: NamedField[], schema: SchemaDef) => fields.some((f) => childNodes(f, schema, f.name).length > 0)
