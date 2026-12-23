// TES-883: "New" for a place that lists one or several document types (the desk's document list, the recent edits of a
// folder): a menu of the types, the New ▾ with templates of a single type that has them, or a plain button. TES-891: with `notes` a note is a choice
// too, and `describe` says under each choice who will read it ("New page").
import type { ComponentType } from 'react'
import { ChevronDown, Loader2, Plus } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { templatesFor } from '@/lib/templates'
import { canAddInStudio } from '@/lib/forms'
import { typeIcon } from '@/lib/icons'
import { NOTE_KINDS, newPageReaders, type NoteVisibility } from '@/lib/pages'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PrivateIcon, isPrivate } from '@/components/app/Private'
import { NewButton } from './NewButton'
import type { ViewTemplateControl } from './TemplatesDialog'

/** The types of `types` this person may add a document of here. */
export function useCreatableTypes(types: TypeDef[]): TypeDef[] {
  const p = useProject()
  // TES-684: no new documents of a locked type; TES-826: a form's only when it allows it, for admins.
  return p.can('content:write') ? types.filter((t) => !t.singleton && p.canCreateType(t.name) && !p.typeLocked(t.name) && canAddInStudio(t, p.can)) : []
}

export function NewDocument({ types, create, onCreated, hrefFor, busy, label = 'New', labelClassName, hint = '', view, notes, describe, testId = 'doc-list-new' }: {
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
  /** TES-891: a note is a choice too, personal or shared. */
  notes?: (visibility: NoteVisibility) => void
  /** TES-891: "New page": every choice says who will read it. */
  describe?: boolean
  testId?: string
}) {
  const p = useProject()
  if (!types.length && !notes) return null
  const face = <>{busy ? <Loader2 className="animate-spin" /> : <Plus />}<span className={labelClassName}>{label}</span></>
  if (types.length > 1 || notes) {
    const noteItems = notes && NOTE_KINDS.map((k) => <Choice key={k.visibility} icon={k.icon} label={k.label} text={k.readers} onSelect={() => notes(k.visibility)} testId={`${testId}-${k.visibility}`} />)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size={describe ? undefined : 'sm'} disabled={busy} data-testid={testId}>{face}{describe && <ChevronDown className="-mr-1 opacity-70" />}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={notes || describe ? 'w-80' : undefined}>
          {describe && noteItems}
          {types.length > 0 && <>
            {describe && noteItems && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-xs text-muted-foreground">{describe ? 'Page in a knowledge base or page tree' : 'Create'}</DropdownMenuLabel>
            {types.map((t) => {
              const Icon = typeIcon(t)
              return describe ? <Choice key={t.name} icon={Icon} label={t.title ?? t.name} text={newPageReaders(t)} onSelect={() => create(t)} testId={`${testId}-${t.name}`} />
                : <DropdownMenuItem key={t.name} onSelect={() => create(t)}><Icon />{t.title ?? t.name}{isPrivate(t) && <PrivateIcon inline className="ml-auto" />}</DropdownMenuItem>
            })}
          </>}
          {!describe && noteItems && <><DropdownMenuSeparator />{noteItems}</>}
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

/** A choice of "New page": what it is, and under it who will read it. */
function Choice({ icon: Icon, label, text, onSelect, testId }: { icon: ComponentType<{ className?: string }>; label: string; text: string; onSelect: () => void; testId: string }) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="items-start" data-testid={testId}>
      <Icon className="mt-0.5" /><span className="min-w-0"><span className="block truncate">{label}</span><span className="block text-xs text-muted-foreground">{text}</span></span>
    </DropdownMenuItem>
  )
}
