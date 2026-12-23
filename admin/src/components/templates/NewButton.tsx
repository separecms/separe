// TES-482 (N1): New ▾, wherever documents of a type are created (the page sidebar, a database, the desk's list). The
// button creates a page from the default template (the view's, else the type's) or a blank one; the arrow lists the
// type's templates with a preview of the one in focus, "Blank page", "New template" and "Templates…" (browse with a
// full preview, edit, set the default, delete). Keyboard: the arrow is a menu button (Enter or ↓ opens it, ↑↓ move,
// Enter picks, Esc closes). At phone width the preview is in the Templates dialog instead of beside the menu.
import { useState, type ReactNode } from 'react'
import { ChevronDown, FilePlus2, LayoutTemplate, Loader2, Plus, Settings2, Star } from 'lucide-react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { unitOf } from '@/lib/schema'
import { invalidateTemplates, templatesApi, templatesFor, useTemplates, type TemplateSummary } from '@/lib/templates'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { createDocument } from '@/screens/desk/actions'
import { invalidateDesk } from '@/components/structure/api'
import { invalidatePageTree } from '@/components/tree/api'
import { useMediaQuery } from '@/lib/hooks'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { TemplateIcon, TemplatePreview } from './preview'
import { TemplatesDialog, type ViewTemplateControl } from './TemplatesDialog'
import { ErrorState } from '@/components/app/StateScreen' // TES-808


/** Create from templates, refresh what lists the type's documents, and open. */
export function useTemplateActions(typeDef: TypeDef) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const refresh = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeDef.name] }), invalidatePageTree(qc, p.pid, p.ds, typeDef.name)])
    invalidateDesk(qc, p.pid, p.ds)
    invalidateTemplates(qc, p.pid, p.ds, typeDef.name)
  }
  return {
    /** A new draft from a template; returns its id. */
    use: async (template: string, opts: { parent?: string | null; attributes?: Record<string, unknown> } = {}) => {
      const r = await templatesApi(p).use(template, { ...opts, attributes: { ...opts.attributes, ...p.startValues(typeDef.name) } }) // TES-583
      await refresh()
      return r.id
    },
    /** A blank template of the type (the Templates dialog's New template); returns its id. */
    createBlank: async () => {
      const tf = typeDef.fields.find((f) => f.name === (typeDef.editor?.title ?? 'title') && f.type === 'string')
      const id = await createDocument(p, typeDef.name, { _template: true, ...(tf ? { [tf.name]: tf.localized ? { [p.defaultLocale]: 'New template' } : 'New template' } : {}) })
      await refresh()
      return id
    },
    setDefault: async (template: string | null) => { await templatesApi(p).setDefault(typeDef.name, template); await refresh() },
    refresh,
    open: (href: string) => navigate(href),
  }
}

export interface NewButtonProps {
  typeDef: TypeDef
  /** A blank document (what New did before templates). */
  onBlank: () => void | Promise<unknown>
  /** After a document was created from a template (open it). */
  onCreated: (id: string) => void
  /** The page it goes under (tree types: the parent; "$parent" in the template). */
  parent?: string | null
  /** The view's own template (its New uses it); undefined: the type's default. */
  preferred?: string | null
  /** Where a template opens for editing (Edit in the Templates dialog). */
  hrefFor: (id: string) => string
  label?: string
  /** Classes of the label of the `button` variant (the desk list keeps it for screen readers only in a narrow pane). */
  labelClassName?: string
  /** `sidebar`: the page sidebar's full-width "New page" row; `button`: a small primary split button. */
  variant?: 'button' | 'sidebar'
  disabled?: boolean
  busy?: boolean
  className?: string
  testId?: string
  /** Shown before the templates in the menu (the desk's "Create" list of several types). */
  extra?: ReactNode
  /** The open view (a database, the desk's list): its own template can be chosen in Templates…. */
  view?: ViewTemplateControl
}

export function NewButton({ typeDef, onBlank, onCreated, parent, preferred: preferredProp, hrefFor, label = 'New', labelClassName, variant = 'button', disabled, busy, className, testId = 'new-button', extra, view }: NewButtonProps) {
  const preferred = view ? view.template : preferredProp
  const p = useProject()
  const allowed = templatesFor(p, typeDef)
  const q = useTemplates(p, typeDef.name, allowed)
  const actions = useTemplateActions(typeDef)
  const wide = useMediaQuery('(min-width: 640px)')
  const [working, setWorking] = useState(false)
  const [menu, setMenu] = useState(false)
  const [focused, setFocused] = useState<TemplateSummary | null>(null)
  const [dialog, setDialog] = useState<{ open: boolean; select?: string }>({ open: false })
  const templates = q.data?.templates ?? []
  const defaultId = preferred !== undefined && preferred !== null && templates.some((t) => t.id === preferred) ? preferred : q.data?.defaults[typeDef.name] ?? null
  const def = templates.find((t) => t.id === defaultId) ?? null
  const unit = unitOf(typeDef)

  const fromTemplate = async (t: TemplateSummary) => {
    setWorking(true)
    try { onCreated(await actions.use(t.id, { parent: parent ?? null })) } catch (e) { toastError(e) } finally { setWorking(false) }
  }
  const primary = () => (def ? fromTemplate(def) : onBlank())
  const spinning = busy || working
  const tip = def ? `New ${unit} from “${def.title}”` : `New blank ${unit}`

  if (!p.canCreateType(typeDef.name)) return null // TES-583

  const items = (
    <>
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">New {unit}</DropdownMenuLabel>
      <DropdownMenuItem onSelect={() => onBlank()} onFocus={() => setFocused(null)} onPointerEnter={() => setFocused(null)} data-testid="new-blank">
        <FilePlus2 />Blank {unit}{!def && <span className="ml-auto text-xs text-muted-foreground">Default</span>}
      </DropdownMenuItem>
      {extra}
      {allowed && (q.isLoading ? (
        <div className="space-y-1 px-2 py-1.5" aria-busy="true">{[0, 1].map((i) => <Skeleton key={i} className="h-5" style={{ width: `${70 - i * 20}%` }} />)}</div>
      ) : q.error ? (
        <ErrorState size="compact" framed={false} className="p-2" title="Templates could not be loaded" error={q.error} onRetry={() => q.refetch()} />
      ) : templates.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Templates</DropdownMenuLabel>
          {templates.map((t) => (
            <DropdownMenuItem key={t.id} onSelect={() => fromTemplate(t)} onFocus={() => setFocused(t)} onPointerEnter={() => setFocused(t)} className="items-start" data-testid="new-from-template" data-template={t.id}>
              <TemplateIcon t={t} className="mt-px" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5"><span className="truncate">{t.title}</span>{t.id === defaultId && <Star className="size-3 shrink-0 fill-current text-amber-500" aria-label="Default" />}</span>
                {t.description && <span className="block truncate text-xs text-muted-foreground">{t.description}</span>}
              </span>
            </DropdownMenuItem>
          ))}
        </>
      ))}
      {allowed && <>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={async () => { try { onCreated(await actions.createBlank()) } catch (e) { toastError(e) } }} onFocus={() => setFocused(null)} data-testid="new-template"><Plus />New template</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setDialog({ open: true, select: focused?.id })} onFocus={() => setFocused(null)} data-testid="manage-templates"><Settings2 />Templates…</DropdownMenuItem>
      </>}
    </>
  )
  const content = (
    <DropdownMenuContent align={variant === 'sidebar' ? 'start' : 'end'} className={cn('w-72 p-0', focused && wide && 'w-[36rem]')} onCloseAutoFocus={(e) => { if (dialog.open) e.preventDefault() }}>
      <div className="flex">
        <div className="max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] w-72 shrink-0 overflow-y-auto p-1">{items}</div>
        {focused && wide && (
          <div className="w-72 border-l bg-muted/20 p-4" aria-live="polite" data-testid="new-menu-preview"><TemplatePreview t={focused} compact /></div>
        )}
      </div>
    </DropdownMenuContent>
  )
  const trigger = (
    <DropdownMenuTrigger asChild>
      <Button variant={variant === 'sidebar' ? 'ghost' : 'default'} size={variant === 'sidebar' ? 'icon-sm' : 'icon-sm'} disabled={disabled || spinning}
        aria-label={`More ways to create a ${unit}: templates`} data-testid={`${testId}-menu`}
        className={variant === 'sidebar' ? 'size-8 shrink-0 text-muted-foreground hover:text-foreground' : 'rounded-l-none border-l border-primary-foreground/20'}>
        <ChevronDown />
      </Button>
    </DropdownMenuTrigger>
  )
  return (
    <>
      <DropdownMenu open={menu} onOpenChange={(o) => { setMenu(o); if (!o) setFocused(null) }}>
        {variant === 'sidebar' ? (
          <div className={cn('flex items-center gap-0.5', className)}>
            <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground" onClick={primary} disabled={disabled || spinning} data-testid={testId}>
              {spinning ? <Loader2 className="animate-spin" /> : def ? <LayoutTemplate /> : <Plus />}<span className="truncate">{label}</span>
            </Button>
            {trigger}
          </div>
        ) : (
          <div className={cn('flex items-center', className)}>
            <Tooltip><TooltipTrigger asChild>
              <Button size="sm" className="rounded-r-none" onClick={primary} disabled={disabled || spinning} data-testid={testId}>{spinning ? <Loader2 className="animate-spin" /> : <Plus />}{labelClassName ? <span className={labelClassName}>{label}</span> : label}</Button>
            </TooltipTrigger><TooltipContent>{tip}</TooltipContent></Tooltip>
            {trigger}
          </div>
        )}
        {content}
      </DropdownMenu>
      {allowed && <TemplatesDialog typeDef={typeDef} open={dialog.open} select={dialog.select} onOpenChange={(open) => setDialog({ open })} hrefFor={hrefFor}
        onUse={async (t) => { await fromTemplate(t); setDialog({ open: false }) }} onCreated={(id) => { setDialog({ open: false }); onCreated(id) }} preferred={preferred} view={view} />}
    </>
  )
}
