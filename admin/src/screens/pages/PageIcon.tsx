// 0.54 (P, TES-447): a page's icon in the sidebar. With write access on a type that has page icons (`editor.icon`), it
// is a button that opens the page editor's emoji picker; the pick (or Remove) is an ordinary edit of the `icon` field.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { EmojiPicker } from '@/fields/properties'
import { invalidateRows, patchPage } from './api'
import { toastError } from '@/lib/toast'

export function PageIcon({ typeDef, id, title, icon, canWrite }: { typeDef: TypeDef; id: string; title: string; icon?: string; canWrite: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState<string | undefined | null>(null) // the pick, until the icons are read again
  const value = shown === null ? icon : shown
  const glyph = value
    ? <span className="flex size-5 shrink-0 items-center justify-center text-[15px] leading-none" aria-hidden data-testid="sidebar-page-icon">{value}</span>
    : <FileText className="mx-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
  if (!canWrite || !typeDef.editor?.icon) return glyph
  const set = async (emoji: string | undefined) => {
    setOpen(false)
    setShown(emoji)
    try {
      await patchPage(p, id, { icon: emoji })
      await qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeDef.name] })
      invalidateRows(qc, p.pid, p.ds, typeDef.name)
    } catch (e) { toastError(e) } finally { setShown(null) }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" tabIndex={-1} aria-label={`Change the icon of ${title || 'Untitled'}`} data-testid="page-icon-button"
          className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-accent pointer-coarse:size-8">{glyph}</button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <EmojiPicker value={value} onPick={(e) => set(e)} onRemove={() => set(undefined)} />
      </PopoverContent>
    </Popover>
  )
}
