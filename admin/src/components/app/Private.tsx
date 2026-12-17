// 0.54: privacy at a glance. One mark (a crossed-out eye since 2026-11-30: the padlock is the locked
// type of the type_locks module, components/app/TypeLock.tsx, and the two stood side by side) for private document types (`visibility: "private"`: form
// TES-455: and for private documents of types with per-document visibility (kind "document"); TES-858: private fields, tabs and fieldsets (kind "field");
// submissions, the handbook, CRM types) and private datasets, used everywhere the Studio names them: structure items,
// pane and sidebar headers, the database and editor headers, new-document menus and type pickers, the command palette,
// the Schema list and the dataset switcher. One size and colour (a muted 14 px lock), a tooltip that keyboard users
// reach (the standalone lock takes the focus), and no layout shift (it is always as wide as the icon).
// Inside a link, button or menu item (`inline`) the mark adds "(private)" to the item's
// accessible name (TES-791) and shows the hint as the mouse tooltip, so it never nests a focus stop in an interactive element.
import { EyeOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export type PrivateKind = 'type' | 'dataset' | 'document' | 'field'
export const PRIVATE_HINT: Record<PrivateKind, string> = {
  // TES-791: the first words say what it means at a glance ("Hidden from the website"), the rest says who reads it.
  type: 'Private, hidden from the website: never returned to the website or public tokens; only members and granted tokens read it',
  dataset: 'Private dataset, hidden from the website: never returned to the website or anonymous requests; only members and tokens with access read it',
  document: 'Private document, hidden from the website: the website gets 404 for it and public tokens never see it; only members and granted tokens read it',
  // TES-858: a private field, tab or fieldset of a public type.
  field: 'Not on the website; only people and tokens allowed to read private fields',
}

/** A muted lock with the privacy hint. `inline`: decorative, inside an interactive element (link, button, menu item). */
export function PrivateIcon({ kind = 'type', inline, className }: { kind?: PrivateKind; inline?: boolean; className?: string }) {
  const icon = <EyeOff className="size-3.5" aria-hidden />
  const cls = cn('inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground', className)
  // TES-748: the Studio's tooltip on hover (a native title shows too late to be noticed); still no focus stop.
  if (inline) return (
    <Tooltip>
      <TooltipTrigger asChild><span className={cls} data-testid="private-icon" data-kind={kind}>{icon}<span className="sr-only"> (private)</span></span></TooltipTrigger>
      <TooltipContent className="max-w-64">{PRIVATE_HINT[kind]}</TooltipContent>
    </Tooltip>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" tabIndex={0} aria-label={PRIVATE_HINT[kind]} data-testid="private-icon" data-kind={kind}
          className={cn(cls, 'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60')}>{icon}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{PRIVATE_HINT[kind]}</TooltipContent>
    </Tooltip>
  )
}

/** The lock with the word "Private" (the editor header, the Schema list and type views). */
export function PrivateBadge({ kind = 'type', className }: { kind?: PrivateKind; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={PRIVATE_HINT[kind]} data-testid="private-badge" data-kind={kind}
          className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60', className)}>
          <EyeOff className="size-3" aria-hidden />Private
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{PRIVATE_HINT[kind]}</TooltipContent>
    </Tooltip>
  )
}

/** Whether a type (or anything with `visibility`) is private. TES-455: a type whose documents choose is not. */
export const isPrivate = (x?: { visibility?: string; perDocumentVisibility?: boolean } | null) => x?.visibility === 'private' && x.perDocumentVisibility !== true

/**
 * TES-858: the value of a private field for someone without content:private-fields (a viewer): "Hidden", never an empty
 * cell or input, so nobody takes it for a missing value.
 */
export function HiddenValue({ className }: { className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} data-testid="private-hidden" aria-label={`Hidden. ${PRIVATE_HINT.field}`}
          className={cn('inline-flex shrink-0 items-center gap-1 rounded-sm text-xs text-muted-foreground italic outline-none focus-visible:ring-2 focus-visible:ring-ring/60', className)}>
          <EyeOff className="size-3" aria-hidden />Hidden
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">Private field. {PRIVATE_HINT.field}; your role does not include them.</TooltipContent>
    </Tooltip>
  )
}
