// TES-542: credit and licence for a whole selection (a shoot) at once, through the bulk route's "update" action, which
// agents reach as update_assets. Empty fields leave the files as they are.
import { useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toastError } from '@/lib/toast'
import { mediaApi, useInvalidateMedia } from './api'

export function BulkCreditsDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [credit, setCredit] = useState('')
  const [license, setLicense] = useState('')
  const [busy, setBusy] = useState(false)
  const ready = !!(credit.trim() || license.trim())
  const apply = async () => {
    if (!ready) return
    setBusy(true)
    try {
      const r = await mediaApi(p.papi.base, p.ds).bulk({ action: 'update', ids, ...(credit.trim() ? { creditLine: credit.trim() } : {}), ...(license.trim() ? { license: license.trim() } : {}) })
      const n = r.updated?.length ?? 0
      toast.success(n ? `Updated ${n} file${n === 1 ? '' : 's'}` : 'Nothing to change: the files already have these values')
      invalidate(); onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const count = `${ids.length} file${ids.length === 1 ? '' : 's'}`
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md" data-testid="bulk-credits-dialog">
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); void apply() }}>
          <DialogHeader>
            <DialogTitle>Credits</DialogTitle>
            <DialogDescription>Sets the values on {count}. Fields you leave empty stay as they are.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2"><Label htmlFor="bulk-credit">Credit</Label><Input id="bulk-credit" autoFocus value={credit} onChange={(e) => setCredit(e.target.value)} placeholder="Photo: Jane Doe" maxLength={500} /></div>
            <div className="space-y-2"><Label htmlFor="bulk-license">Licence</Label><Input id="bulk-license" value={license} onChange={(e) => setLicense(e.target.value)} placeholder="CC BY 4.0" maxLength={300} /></div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || busy}>{busy && <Loader2 className="animate-spin" />}Apply to {count}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
