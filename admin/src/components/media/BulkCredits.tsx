// TES-542: credit and licence for a whole selection (a shoot) at once, through the bulk route's "update" action, which
// agents reach as update_assets. Empty fields leave the files as they are.
import { useState } from 'react'
import { toast } from 'sonner'
import { BadgeCheck, Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toastError } from '@/lib/toast'
import { mediaApi, useInvalidateMedia } from './api'

export function BulkCredits({ ids }: { ids: string[] }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [open, setOpen] = useState(false)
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
      setCredit(''); setLicense(''); setOpen(false); invalidate()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button size="sm" variant="ghost" data-testid="bulk-credits"><BadgeCheck /><span className="hidden sm:inline">Credits</span><span className="sr-only sm:hidden">Credit and licence</span></Button></PopoverTrigger>
      <PopoverContent className="w-80 space-y-3" align="center">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); apply() }}>
          <div className="space-y-2"><Label htmlFor="bulk-credit">Credit</Label><Input id="bulk-credit" value={credit} onChange={(e) => setCredit(e.target.value)} placeholder="Photo: Jane Doe" maxLength={500} /></div>
          <div className="space-y-2"><Label htmlFor="bulk-license">Licence</Label><Input id="bulk-license" value={license} onChange={(e) => setLicense(e.target.value)} placeholder="CC BY 4.0" maxLength={300} /></div>
          <p className="text-xs text-muted-foreground">Sets the values on {ids.length} file{ids.length === 1 ? '' : 's'}. Fields you leave empty stay as they are.</p>
          <Button type="submit" size="sm" className="w-full" disabled={!ready || busy}>{busy && <Loader2 className="animate-spin" />}Apply to {ids.length} file{ids.length === 1 ? '' : 's'}</Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
