// C14 (TES-517): rename a saved view (the view tab's menu). TES-527: its own module, loaded when the dialog opens.
import { useEffect, useState } from 'react'
import type { DocumentView } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export function RenameViewDialog({ view, onClose, onRename }: { view: DocumentView | null; onClose: () => void; onRename: (v: DocumentView, name: string) => void }) {
  const [name, setName] = useState('')
  useEffect(() => { if (view) setName(view.name) }, [view])
  return (
    <Dialog open={!!view} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Rename view</DialogTitle><DialogDescription>{view?.personal ? 'Only you see this view.' : 'Everyone who can read these documents sees the new name.'}</DialogDescription></DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); if (view) onRename(view, name) }} className="space-y-2">
          <Label htmlFor="view-name">Name</Label>
          <Input id="view-name" value={name} maxLength={100} autoFocus onChange={(e) => setName(e.target.value)} data-testid="view-rename-input" />
          <DialogFooter className="pt-2"><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!name.trim()}>Rename</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
