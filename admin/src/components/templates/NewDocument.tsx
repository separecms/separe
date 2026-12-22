// TES-883: "New" for a place that lists one or several document types (the desk's document list, the recent edits of a
// folder): a menu of the types, the New ▾ with templates of a single type that has them, or a plain button.
import { Loader2, Plus } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { templatesFor } from '@/lib/templates'
import { canAddInStudio } from '@/lib/forms'
import { typeIcon } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PrivateIcon, isPrivate } from '@/components/app/Private'
import { NewButton } from './NewButton'
import type { ViewTemplateControl } from './TemplatesDialog'

/** The types of `types` this person may add a document of here. */
export function useCreatableTypes(types: TypeDef[]): TypeDef[] {
  const p = useProject()
  // TES-684: no new documents of a locked type; TES-826: a form's only when it allows it, for admins.
  return p.can('content:write') ? types.filter((t) => !t.singleton && p.canWriteType(t.name) && !p.typeLocked(t.name) && canAddInStudio(t, p.can)) : []
}

export function NewDocument({ types, create, onCreated, hrefFor, busy, label = 'New', labelClassName, hint = '', view, testId = 'doc-list-new' }: {
  types: TypeDef[]
  /** A blank document of the type. */
  create: (t: TypeDef) => void
  /** After a document was made from a template. */
  onCreated: (id: string, t: TypeDef) => void
  hrefFor: (id: string, t: TypeDef) => string
  busy?: boolean
  label?: string
  labelClassName?: string
  /** Added to the tooltip ("in this list"). */
  hint?: string
  view?: ViewTemplateControl
  testId?: string
}) {
  const p = useProject()
  if (!types.length) return null
  const face = <>{busy ? <Loader2 className="animate-spin" /> : <Plus />}<span className={labelClassName}>{label}</span></>
  if (types.length > 1) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="sm" disabled={busy} data-testid={testId}>{face}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Create</DropdownMenuLabel>
          {types.map((t) => { const Icon = typeIcon(t); return <DropdownMenuItem key={t.name} onSelect={() => create(t)}><Icon />{t.title ?? t.name}{isPrivate(t) && <PrivateIcon inline className="ml-auto" />}</DropdownMenuItem> })}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  const t = types[0]
  if (templatesFor(p, t)) return <NewButton typeDef={t} onBlank={() => create(t)} onCreated={(id) => onCreated(id, t)} hrefFor={(id) => hrefFor(id, t)} busy={busy} label={label} labelClassName={labelClassName} view={view} testId={testId} />
  return (
    <Tooltip><TooltipTrigger asChild><Button size="sm" onClick={() => create(t)} disabled={busy} data-testid={testId}>{face}</Button></TooltipTrigger>
      <TooltipContent>Create a new {t.title ?? t.name}{hint}</TooltipContent></Tooltip>
  )
}
