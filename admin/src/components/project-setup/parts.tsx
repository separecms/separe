// Small parts of the new-project screen (/new) and the first-run wizard: an error alert, the form footer and a busy
// state for one async action.
import { useState, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { describeError } from '@/lib/api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

export function FormError({ error }: { error: unknown }) {
  if (!error) return null
  const d = describeError(error)
  return <Alert variant="destructive"><AlertTriangle /><AlertTitle>{d.title}</AlertTitle>{d.description && <AlertDescription>{d.description}</AlertDescription>}</Alert>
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
