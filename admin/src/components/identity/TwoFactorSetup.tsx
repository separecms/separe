// TES-835: the setup of two-factor authentication as one flow (confirm it's you, scan the QR code or enter the key, the
// code, the recovery codes), used by Account › Security (in a dialog) and by the required setup after a policy's
// deadline (in the sign-in frame, components/identity/TwoFactorPolicy.tsx). RecoveryCodes: the codes, shown once, with
// copy, download as .txt and print.
import { useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Download, Loader2, Printer, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { accountApi } from '@/lib/identity'
import { toastError } from '@/lib/toast'
import { saveBlob } from '@/lib/download'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CopyButton } from '@/components/app/common'
import { QrCode } from '@/components/identity/QrCode'
import { useStepUpFields } from '@/components/identity/StepUp'

const codesText = (codes: string[]) => `Separe recovery codes (each works once)\n\n${codes.join('\n')}\n`

/** Print the codes from a hidden frame (no pop-up window, nothing else of the Studio on the page). */
function printCodes(codes: string[]) {
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  frame.setAttribute('aria-hidden', 'true')
  document.body.appendChild(frame)
  const doc = frame.contentDocument!
  doc.open()
  doc.write(`<!doctype html><title>Separe recovery codes</title><style>body{font:14px system-ui,sans-serif;margin:2rem}ol{columns:2;font:16px ui-monospace,monospace;line-height:2}</style><h1 style="font-size:18px">Separe recovery codes</h1><p>${location.host}: each code signs you in once if you lose your authenticator. Keep this page somewhere safe.</p><ol>${codes.map((c) => `<li>${c.replace(/[<&]/g, '')}</li>`).join('')}</ol>`)
  doc.close()
  frame.contentWindow!.focus()
  frame.contentWindow!.print()
  setTimeout(() => frame.remove(), 1000)
}

export function RecoveryCodes({ codes }: { codes: string[] }) {
  return (
    <div className="space-y-3" data-testid="recovery-codes">
      <Alert className="border-amber-500/40 bg-amber-500/5"><ShieldCheck className="text-amber-600" /><AlertTitle>Save your recovery codes</AlertTitle><AlertDescription>Each code signs you in once if you lose your device. They are shown only now.</AlertDescription></Alert>
      <ol className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-lg border bg-muted/40 p-4 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ol>
      <div className="flex flex-wrap gap-2">
        <CopyButton text={codes.join('\n')} label="Copy codes" />
        <Button type="button" variant="outline" size="sm" onClick={() => saveBlob(codesText(codes), 'separe-recovery-codes.txt')}><Download />Download .txt</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => printCodes(codes)}><Printer />Print</Button>
      </div>
    </div>
  )
}

/** The headings and footer of a step, in a dialog or on a page. */
function Step({ framed, title, description, footer, children }: { framed: boolean; title: string; description?: string; footer: ReactNode; children?: ReactNode }) {
  return (
    <>
      {framed ? <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
        : <div className="space-y-1.5"><h1 className="text-lg font-semibold tracking-tight">{title}</h1>{description && <p className="text-sm text-muted-foreground">{description}</p>}</div>}
      {children}
      {framed ? <DialogFooter>{footer}</DialogFooter> : <div className="flex flex-wrap justify-end gap-2">{footer}</div>}
    </>
  )
}

/**
 * The flow. `open` starts it (the confirmation's state loads then); `onClose(done)` ends it: after "I saved my codes"
 * with done = true, or Cancel. `required`: the setup a policy requires (no Cancel; `aside` takes its place, e.g. Sign out).
 */
export function TwoFactorSetupFlow({ open, onClose, framed, required = false, aside, intro }: { open: boolean; onClose: (done: boolean) => void; framed: boolean; required?: boolean; aside?: ReactNode; intro?: ReactNode }) {
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const close = (done: boolean) => {
    if (done || codes) { void qc.invalidateQueries({ queryKey: ['account'] }); void refresh() }
    setSetup(null); setCodes(null)
    onClose(done || !!codes)
  }
  const begin = async () => {
    setBusy(true)
    try { setSetup(await accountApi.setup2fa(stepUp.proof)) } catch (err) { stepUp.reset(); toastError(err) } finally { setBusy(false) }
  }
  // TES-537: "Confirm it's you" before the secret is shown; a confirmation link continues by itself.
  const stepUp = useStepUpFields(open && !setup && !codes, 'two-factor', { disabled: busy, idPrefix: 'tf', onConfirmed: () => void begin(), noRecent: true })
  const verify = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true)
    try { const r = await accountApi.enable2fa(String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '')); setCodes(r.recoveryCodes); toast.success('Two-factor authentication is on') } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  const cancel = required ? aside : <Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button>
  const grouped = setup?.secret.match(/.{1,4}/g)?.join(' ') ?? ''
  if (codes) return (
    <div className="space-y-5">
      <Step framed={framed} title="Two-factor authentication is on" description="Your other sessions were signed out." footer={<Button onClick={() => close(true)} data-testid="two-factor-codes-saved">I saved my codes</Button>}>
        <RecoveryCodes codes={codes} />
      </Step>
    </div>
  )
  if (setup) return (
    <form className="space-y-5" onSubmit={verify}>
      <Step framed={framed} title="Scan with your authenticator" description="Scan the code, then enter the 6-digit code the app shows."
        footer={<>{cancel}<Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}Verify and turn on</Button></>}>
        <div className="flex justify-center"><QrCode value={setup.otpauthUrl} label="Authenticator setup QR code" /></div>
        <div className="space-y-1.5 text-center"><div className="text-xs text-muted-foreground">Can't scan? Enter this key manually</div><div className="flex items-center justify-center gap-2"><code className="rounded bg-muted px-2 py-1 font-mono text-sm tracking-wider" data-testid="two-factor-key">{grouped}</code><CopyButton text={setup.secret} size="icon-sm" variant="ghost" label="Copy key" /></div></div>
        <div className="space-y-2"><Label htmlFor="tf-code">Code from the app</Label><Input id="tf-code" name="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} placeholder="123 456" className="text-center font-mono text-lg tracking-[0.3em]" /></div>
      </Step>
    </form>
  )
  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void begin() }}>
      <Step framed={framed} title="Set up two-factor authentication" description={intro ? undefined : 'Confirm it\'s you to continue.'}
        footer={<>{cancel}<Button disabled={busy || !stepUp.ready} data-testid="two-factor-continue">{busy && <Loader2 className="animate-spin" />}Continue</Button></>}>
        {intro}
        {intro && <h2 className="border-t pt-4 text-sm font-medium">Confirm it's you to start</h2>}
        {stepUp.fields}
      </Step>
    </form>
  )
}

/** Account › Security: the flow in a dialog. */
export function TwoFactorSetupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const { refresh } = useAuth()
  // Closed in any way (Esc, outside, Cancel, done): the account and the session's answer are read again.
  const change = (o: boolean) => { if (!o) { void qc.invalidateQueries({ queryKey: ['account'] }); void refresh() } onOpenChange(o) }
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
        <TwoFactorSetupFlow open={open} framed onClose={() => change(false)} />
      </DialogContent>
    </Dialog>
  )
}
