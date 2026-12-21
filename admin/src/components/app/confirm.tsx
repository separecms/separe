// Promise-based in-page confirmation built on AlertDialog (never window.confirm).
// One frame for every confirmation: `confirmDialog` for a question (with `run`, it stays open and busy until the action is
// done), `ConfirmDialog` for one whose body has its own state (a replacement to pick, a preview that loads).
import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { create } from './store'
import { Button } from '@/components/ui/button'
import { toastError } from '@/lib/toast'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

interface ConfirmText {
  title: ReactNode; description?: ReactNode; confirmLabel?: ReactNode; cancelLabel?: string; destructive?: boolean
  testId?: string; confirmTestId?: string
}
interface Req extends ConfirmText {
  /** The action itself: the dialog stays open and busy while it runs and closes when it is done. When it throws, the error shows as a toast and the dialog stays. */
  run?: () => Promise<unknown>
  resolve: (v: boolean) => void
}
const store = create<Req | null>(null)

/** TES-412: a choice between several actions (resolves with the chosen value, or null on Cancel). */
interface ChoiceReq { title: string; description?: ReactNode; choices: { value: string; label: string; primary?: boolean }[]; resolve: (v: string | null) => void }
const choices = create<ChoiceReq | null>(null)

export function choiceDialog(opts: Omit<ChoiceReq, 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => choices.set({ ...opts, resolve }))
}

export function confirmDialog(opts: Omit<Req, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => store.set({ ...opts, resolve }))
}

/** The confirmation itself, controlled. While `busy` it cannot be closed; Confirm never closes it, `onConfirm` decides. */
export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel = 'Confirm', cancelLabel = 'Cancel', destructive, busy = false, disabled = false, onConfirm, className, testId, confirmTestId, children }: ConfirmText & {
  open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => void
  busy?: boolean; /** Confirm is off (something is missing or loading); Cancel works. */ disabled?: boolean; className?: string; children?: ReactNode
}) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <AlertDialogContent className={className} data-testid={testId}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description && <AlertDialogDescription asChild><div>{description}</div></AlertDialogDescription>}
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
          {/* Not an AlertDialogAction: it must stay open while the action runs. */}
          <Button variant={destructive ? 'destructive' : 'default'} disabled={busy || disabled} onClick={onConfirm} data-testid={confirmTestId}>
            {busy && <Loader2 className="animate-spin" />}{confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ConfirmHost() {
  const req = store.use()
  const [busy, setBusy] = useState(false)
  const close = (v: boolean) => { req?.resolve(v); store.set(null) }
  const confirm = async () => {
    if (!req?.run) return close(true)
    setBusy(true)
    try { await req.run(); close(true) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const choice = choices.use()
  const choose = (v: string | null) => { choice?.resolve(v); choices.set(null) }
  return (<>
    <AlertDialog open={!!choice} onOpenChange={(o) => { if (!o) choose(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{choice?.title}</AlertDialogTitle>
          {choice?.description && <AlertDialogDescription asChild><div>{choice.description}</div></AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => choose(null)}>Cancel</AlertDialogCancel>
          {choice?.choices.map((c) => <AlertDialogAction key={c.value} variant={c.primary ? 'default' : 'outline'} onClick={() => choose(c.value)}>{c.label}</AlertDialogAction>)}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <ConfirmDialog open={!!req} onOpenChange={(o) => { if (!o) close(false) }} title={req?.title} description={req?.description} confirmLabel={req?.confirmLabel} cancelLabel={req?.cancelLabel}
      destructive={req?.destructive} testId={req?.testId} confirmTestId={req?.confirmTestId} busy={busy} onConfirm={() => void confirm()} />
  </>)
}
