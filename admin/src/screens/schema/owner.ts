// Schema screen: change the schema owner (admins): a dry run says what changes hands, a confirm dialog, then the
// change. The owner banner and the Add document type wizard ("Edit in the Studio instead") share it.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { confirmDialog } from '@/components/app/confirm'
import { withCode } from '@/components/app/code-text' // TES-686: the server's note names commands in backticks
import { toastError } from '@/lib/toast'

export function useOwnerChange() {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  /** Whether this person may change the owner here (admins). */
  const allowed = p.can('admin')
  const change = async (owner: 'code' | 'live'): Promise<boolean> => {
    setBusy(true)
    try {
      const dry = await p.papi.setSchemaOwner(owner, true)
      const ok = await confirmDialog(owner === 'live'
        ? { title: 'Edit the schema in the Studio?', description: withCode(`${dry.note} Only do this for a project without a repository.`), confirmLabel: 'Edit in the Studio' }
        : { title: 'Hand the schema back to code?', description: withCode(dry.note), confirmLabel: 'Manage in code' })
      if (!ok) return false
      await p.papi.setSchemaOwner(owner)
      toast.success(owner === 'live' ? 'The schema is edited live now' : 'The schema is managed in code again')
      await Promise.all([qc.invalidateQueries({ queryKey: qk.schema(p.pid) }), qc.invalidateQueries({ queryKey: qk.project(p.pid) })])
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(false) }
  }
  return { busy, allowed, change }
}
