// 0.17: one type in the Schema explorer, read-only. Schema screen: a header that says what the type
// is (icon, title, name, description and readable chips: Notion-style page, Page tree, One per site, Private, Website
// form, translations, featured image, publishing dates), its fields as a tree (FieldTree) with the fields its options
// and plugins add, and its definition as highlighted code (defineType / defineForm from GET /schema/code).
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronsDownUp, ChevronsUpDown, Code2, DatabaseZap, Eye, FileText, MoreHorizontal, PencilRuler, Puzzle } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CodeBlock, ErrorState, EmptyState } from '@/components/app/common'
import { PrivateBadge, isPrivate } from '@/components/app/Private'
import { LockTypeMenuItem, TypeLockNotice } from '@/components/app/TypeLockNotice' // TES-684
import { builtinSources, typeTitle, typeTraits, usedBy, type Trait } from './model'
import { FieldTree, hasNested } from './FieldTree'
import { schemaTypeIcon } from './icons'

/** The body of `defineSchema([...])` for one type: the defineType / defineForm call at the top level. */
export const typeCodeOf = (module: string) => module.replace(/^[\s\S]*?export default defineSchema\(\[\n/, '').replace(/\n\]\)\n$/, '').replace(/,$/, '').replace(/^ {2}/gm, '')

function TraitChip({ trait }: { trait: Trait }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} data-trait={trait.key} className="inline-flex h-6 items-center gap-1 rounded-md border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
          <span className="font-medium">{trait.label}</span>
          {trait.detail && <span className="text-muted-foreground">· {trait.detail}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{trait.hint}</TooltipContent>
    </Tooltip>
  )
}

export function TypeView({ type, stored, onEdit, canEdit, onDataCheck, stray }: { type: TypeDef; stored?: TypeDef; /** Open the type builder (TES-480). */ onEdit?: () => void; canEdit?: boolean
  /** TES-514: open the type's Data check; `stray` is the number of stored document versions with data the schema does not describe. */ onDataCheck?: () => void; stray?: number }) {
  const p = useProject()
  const [showCode, setShowCode] = useState(false)
  const [expand, setExpand] = useState<{ mode: 'auto' | 'all' | 'none'; n: number }>({ mode: 'auto', n: 0 })
  const code = useQuery({ queryKey: ['schema-code', p.pid, p.schemaVersion, type.name], enabled: showCode && !type.plugin, queryFn: () => p.papi.schemaCode(type.name) })
  const Icon = schemaTypeIcon(type)
  const builtins = useMemo(() => builtinSources(type, stored), [type, stored])
  const traits = typeTraits(type, p.schema)
  const fields = type.fields
  const hrefOf = (name: string) => p.to('schema', name)
  const users = type.type === 'object' ? usedBy(type.name, p.schema) : []
  const nested = hasNested(fields, p.schema)
  const own = fields.length - builtins.size
  const opensInContent = type.type === 'document' && !type.form
  const lockable = type.type === 'document' && !type.form && !type.plugin && !type.name.startsWith('separe.')
  return (
    <section aria-labelledby={`type-${type.name}`} className="space-y-5" data-testid="type-view">
      <header className="space-y-3">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-xl border bg-accent/60 text-accent-foreground"><Icon className="size-5" aria-hidden /></div>
          <div className="min-w-0 flex-1 basis-56">
            <h2 id={`type-${type.name}`} className="font-display text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{typeTitle(type)}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <code className="font-mono text-foreground/80">{type.name}</code>
              <span aria-hidden>·</span><span>{type.type === 'object' ? 'Object type' : type.taxonomy ? 'Taxonomy' : 'Document type'}</span>
              <span aria-hidden>·</span><span>{own} {own === 1 ? 'field' : 'fields'}{builtins.size ? ` + ${builtins.size} built in` : ''}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {onEdit && <Button variant={canEdit ? 'default' : 'outline'} size="sm" onClick={onEdit} data-testid="edit-fields">{canEdit ? <PencilRuler /> : <Eye />}{canEdit ? 'Edit fields' : 'Open in builder'}</Button>}
            {/* TES-517 (A9): one primary action per type. The Data check shows as a button only while it has something to
                report; the rest is in the menu (the code is also the builder's Code tab). */}
            {onDataCheck && type.type === 'document' && !!stray && <Button variant="outline" size="sm" onClick={onDataCheck} data-testid="open-data-check"><DatabaseZap />Data check<span className="rounded-full bg-amber-500/15 px-1.5 text-[11px] font-semibold text-amber-700 tabular-nums dark:text-amber-400">{stray}</span></Button>}
            {(opensInContent || !type.plugin || (onDataCheck && type.type === 'document' && !stray)) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="outline" size="icon-sm" aria-label={`More for ${typeTitle(type)}`} data-testid="type-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {opensInContent && <DropdownMenuItem asChild><Link to={p.to('content', type.name)}><FileText />Open in Content</Link></DropdownMenuItem>}
                  {!type.plugin && <DropdownMenuItem onSelect={() => setShowCode((c) => !c)} data-testid="type-show-code"><Code2 />{showCode ? 'Hide code' : 'Show code'}</DropdownMenuItem>}
                  {onDataCheck && type.type === 'document' && !stray && <DropdownMenuItem onSelect={onDataCheck} data-testid="open-data-check"><DatabaseZap />Data check</DropdownMenuItem>}
                  {lockable && <LockTypeMenuItem type={type.name} title={typeTitle(type)} />}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        {type.description && <p className="max-w-3xl text-sm text-muted-foreground">{type.description}</p>}
        {(traits.length > 0 || isPrivate(type) || type.plugin) && (
          <div className="flex flex-wrap gap-1.5" aria-label="What this type is" role="list">
            {isPrivate(type) && <span role="listitem"><PrivateBadge className="h-6 px-2 text-xs" /></span>}
            {traits.map((t) => <span role="listitem" key={t.key}><TraitChip trait={t} /></span>)}
            {type.plugin && <span role="listitem" className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed px-2 text-xs text-muted-foreground"><Puzzle className="size-3" aria-hidden />From plugin {type.plugin}</span>}
          </div>
        )}
        {/* TES-684: the type's lock while it is locked (Unlock for admins); "Locked in the schema" when options.locked decides.
            TES-825: Lock on an unlocked type is in the menu. */}
        {lockable && <TypeLockNotice type={type.name} title={typeTitle(type)} variant="panel" />}
        {users.length > 0 && (
          <p className="text-xs text-muted-foreground">Used in {users.map((u, i) => <span key={u}>{i ? ', ' : ''}<Link className="font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground" to={hrefOf(u)}>{typeTitle(p.schema.types.find((t) => t.name === u), u)}</Link></span>)}</p>
        )}
      </header>

      {showCode && (code.isError ? <ErrorState error={code.error} onRetry={() => code.refetch()} />
        : code.data ? <CodeBlock code={typeCodeOf(code.data)} lang="ts" lineNumbers wrap={false} label="As code (separe.config.ts)" className="[&_pre]:max-h-[28rem]" testId="type-code" />
        : <Skeleton className="h-40" />)}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{type.taxonomy ? 'Term fields' : 'Fields'} <span className="font-normal text-muted-foreground">({fields.length})</span></h3>
          {nested && (
            <div className="flex gap-1">
              <Button variant="ghost" size="xs" onClick={() => setExpand((e) => ({ mode: 'all', n: e.n + 1 }))}><ChevronsUpDown />Expand all</Button>
              <Button variant="ghost" size="xs" onClick={() => setExpand((e) => ({ mode: 'none', n: e.n + 1 }))}><ChevronsDownUp />Collapse all</Button>
            </div>
          )}
        </div>
        {fields.length === 0
          ? <EmptyState variant="card" size="compact" title="No fields yet." />
          : <FieldTree key={`${type.name}-${expand.n}`} type={type} fields={fields} schema={p.schema} builtins={builtins} hrefOf={hrefOf} expand={expand.mode} />}
      </div>
    </section>
  )
}
