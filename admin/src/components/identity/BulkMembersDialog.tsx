// A bulk change of members with its preview, for every level (a project's members, the organization's people in its
// projects, the server's users into a project): the dry run runs again when the choice changes, Confirm sends the change
// once, and giving a role that administers asks "Confirm it's you". The level brings the requests and the fields.
import { useEffect, useState, type ReactNode } from 'react'
import type { MemberPlan } from '@/lib/identity'
import { toastError } from '@/lib/toast'
import { BulkPreviewDialog } from './roles'
import { useAdminRoleStepUp, type StepUpProof } from './StepUp'

export function BulkMembersDialog<R>({ choice, preview, apply, onApplied, onClose, ...text }: {
  /** What the dry run depends on, as one string; null: the dialog is closed. */
  choice: string | null
  /** The dry run, one plan per project; none while something is still to be picked. */
  preview: () => Promise<MemberPlan[]>
  apply: (proof: StepUpProof) => Promise<R>
  onApplied: (r: R) => void
  onClose: () => void
  title: string; description: ReactNode; confirmLabel: string; destructive?: boolean; children?: ReactNode
}) {
  const [plans, setPlans] = useState<MemberPlan[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const stepUp = useAdminRoleStepUp()
  useEffect(() => {
    setPlans(null); setError(null)
    if (choice === null) return
    let current = true // the answer of an earlier choice is dropped
    preview().then((p) => { if (current) setPlans(p) }, (e) => { if (current) setError(e) })
    return () => { current = false }
  }, [choice, attempt]) // eslint-disable-line react-hooks/exhaustive-deps
  const confirm = async () => {
    setBusy(true)
    try {
      const r = await stepUp.run(apply)
      if (r === undefined) return
      onApplied(r); onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
      {stepUp.dialog}
      <BulkPreviewDialog open={choice !== null} onOpenChange={(o) => { if (!o) onClose() }} plans={plans} loading={!plans && !error} error={error} onRetry={() => setAttempt((n) => n + 1)}
        busy={busy} onConfirm={confirm} {...text} />
    </>
  )
}
