// Small parts of the new-project screen (/new) and the first-run wizard: a form's error, the form footer and a busy
// state for one async action.
import { useState, type ReactNode } from 'react'
import { ActionError } from '@/components/app/StateScreen'

/** A form's failed submit (TES-809: the shared ActionError: the server's words, the code muted, Details with Copy). */
export function FormError({ error }: { error: unknown }) {
  if (!error) return null
  return <ActionError error={error} />
}

/** Primary actions on the right (stacked full width on phones); `leading` sits on the left. */
export function StepFooter({ leading, children }: { leading?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 border-t pt-5 sm:flex-row sm:items-center">
      <span className="flex flex-col sm:mr-auto">{leading}</span>
      {children}
    </div>
  )
}

export function useBusy() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn() } catch (e) { setError(e) } finally { setBusy(false) } }
  return { busy, error, setError, run }
}
