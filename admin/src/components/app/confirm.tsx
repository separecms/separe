// Promise-based in-page confirmation built on AlertDialog (never window.confirm).
import { useState, type ReactNode } from 'react'
import { create } from './store'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

interface Req { title: string; description?: ReactNode; confirmLabel?: string; destructive?: boolean; resolve: (v: boolean) => void }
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

export function ConfirmHost() {
  const req = store.use()
  const [busy] = useState(false)
  const close = (v: boolean) => { req?.resolve(v); store.set(null) }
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
    <AlertDialog open={!!req} onOpenChange={(o) => { if (!o) close(false) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{req?.title}</AlertDialogTitle>
          {req?.description && <AlertDialogDescription asChild><div>{req.description}</div></AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => close(false)}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={busy} variant={req?.destructive ? 'destructive' : 'default'} onClick={() => close(true)}>{req?.confirmLabel ?? 'Confirm'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>)
}
