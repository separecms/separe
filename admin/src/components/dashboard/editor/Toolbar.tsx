// The dashboard editor's bar, sticky while the dashboard scrolls: what state the changes are in, Undo and Redo, Add
// widget, the templates, More (Save as template, Reset to default), Cancel and Save.
import { BookmarkPlus, LayoutTemplate, Loader2, MoreHorizontal, Plus, Redo2, RotateCcw, Undo2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { modKey } from '@/components/app/common'
import { TONE_DOT } from '@/lib/tone'
import { Tip } from './tip'

export function EditorToolbar({ dirty, saving, canSave, canUndo, canRedo, canAdd, saveable, custom, top, onUndo, onRedo, onAdd, onTemplates, onSaveTemplate, onReset, onCancel, onSave }: {
  dirty: boolean; saving: boolean; canSave: boolean; canUndo: boolean; canRedo: boolean; canAdd: boolean
  /** Save as template is offered (organization administrators). */ saveable: boolean
  /** A stored dashboard (not the default): Reset to default and Save as template apply. */ custom: boolean
  /** The sticky offset (below the page's own top bar). */ top: string
  onUndo: () => void; onRedo: () => void; onAdd: () => void; onTemplates: () => void; onSaveTemplate: () => void; onReset: () => void; onCancel: () => void; onSave: () => void
}) {
  return (
    <div role="toolbar" aria-label="Edit dashboard" data-dirty={dirty || undefined}
      className={cn('sticky z-20 flex flex-wrap items-center gap-2 rounded-xl border bg-card/95 px-3 py-2 shadow-sm backdrop-blur supports-backdrop-filter:bg-card/85', top)}>
      <div className="mr-auto flex min-w-0 items-center gap-3 pl-1">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Editing the dashboard</p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status" data-testid="dashboard-editor-status">
            {dirty ? <><span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT.warn)} aria-hidden />Unsaved changes</> : 'No changes yet'}
          </p>
        </div>
      </div>
      <div className="flex items-center">
        <Tip label={`Undo (${modKey}Z)`}><Button variant="ghost" size="icon-sm" aria-label="Undo" disabled={!canUndo || saving} onClick={onUndo} data-testid="dashboard-editor-undo"><Undo2 /></Button></Tip>
        <Tip label={`Redo (${modKey}⇧Z)`}><Button variant="ghost" size="icon-sm" aria-label="Redo" disabled={!canRedo || saving} onClick={onRedo} data-testid="dashboard-editor-redo"><Redo2 /></Button></Tip>
      </div>
      <span className="mx-1 h-6 w-px bg-border" aria-hidden />
      <Tip label="Pick a widget and the section it goes to">
        <Button variant="outline" size="sm" onClick={onAdd} disabled={!canAdd || saving} data-testid="dashboard-editor-add-widget"><Plus />Add widget</Button>
      </Tip>
      <Tip label="Replace this tab with a ready-made layout, or add one below it. You see what changes before anything is saved.">
        <Button variant="outline" size="sm" onClick={onTemplates} disabled={saving} data-testid="dashboard-editor-templates"><LayoutTemplate />Templates</Button>
      </Tip>
      <DropdownMenu>
        <Tip label="More"><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More" data-testid="dashboard-editor-more"><MoreHorizontal /></Button></DropdownMenuTrigger></Tip>
        <DropdownMenuContent align="end">
          {saveable && (
            <DropdownMenuItem disabled={dirty || !custom} onSelect={onSaveTemplate} data-testid="dashboard-editor-save-template">
              <BookmarkPlus /><span className="flex flex-col"><span>Save as template…</span>{(dirty || !custom) && <span className="text-xs text-muted-foreground">{dirty ? 'Save your changes first' : 'Arrange the dashboard first'}</span>}</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={!custom} onSelect={onReset} data-testid="dashboard-editor-reset"><RotateCcw />Reset to default</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="mx-1 h-6 w-px bg-border" aria-hidden />
      <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving} data-testid="dashboard-editor-cancel">Cancel</Button>
      <Tip label={`Save for everyone (${modKey}S)`}>
        <Button size="sm" onClick={onSave} disabled={!canSave} data-testid="dashboard-editor-save">{saving && <Loader2 className="animate-spin" />}Save</Button>
      </Tip>
    </div>
  )
}
