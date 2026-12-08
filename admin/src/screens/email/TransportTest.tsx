// The tests of the transport in use, in the Transport card of Server admin › Email, Organization settings › Email and a
// project's Settings › Email: "Send test email" (through the saved transport, or the one inherited) and "Check
// connection" (connects and logs in, sends nothing). Neither saves anything; the form below only edits and saves.
// TES-692: both answer named steps; the verdict agrees with them (CheckSteps.tsx).
import { useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, CircleX, Loader2, PlugZap, Send } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import type { TestResult, VerifyResult } from '@/lib/email'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { EmailStatusBadge } from './EmailLog'
import { Field } from './fields'
import { TransportError } from './TransportForm'
import { CheckSteps, Transcript, checkTitle, verdictOf } from './CheckSteps'

type Result = { type: 'sent'; test: TestResult } | { type: 'checked'; verify: VerifyResult } | { type: 'error'; error: unknown; what: 'send' | 'check' }

export function TransportTest({ prefix, send, check, note, onDone }: {
  /** The data-testid prefix ("instance", "org", "project"). */
  prefix: string
  /** Sends the test email through the transport in use. */
  send: (to: string) => Promise<TestResult>
  /** Checks the saved transport without sending; left out when there is nothing of this level to check. */
  check?: () => Promise<VerifyResult | null>
  /** One line under the controls: which transport these act on. */
  note: ReactNode
  /** After a test email (sent or failed): refresh the log. */
  onDone?: () => void
}) {
  const { me } = useAuth()
  const [to, setTo] = useState(me?.user.email ?? '')
  const [busy, setBusy] = useState<null | 'send' | 'check'>(null)
  const [result, setResult] = useState<Result | null>(null)
  const run = async (what: 'send' | 'check') => {
    setBusy(what); setResult(null)
    try {
      if (what === 'send') setResult({ type: 'sent', test: await send(to) })
      else { const v = await check!(); if (v) setResult({ type: 'checked', verify: v }) }
    } catch (e) {
      // A failed send answers 502 with the same result: show it as a result, with its message and hint.
      setResult({ type: 'error', error: e, what })
    } finally { setBusy(null); if (what === 'send') onDone?.() }
  }
  return (
    <div className="mt-5 space-y-3 border-t pt-5" data-testid={`${prefix}-email-test`}>
      <form className="flex flex-col gap-3 lg:flex-row lg:items-end" onSubmit={(e) => { e.preventDefault(); if (to) void run('send') }}>
        <Field label="Send a test email to" className="lg:w-80"><Input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@example.com" data-testid={`${prefix}-email-test-to`} /></Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!!busy || !to} data-testid={`${prefix}-email-send-test`}>{busy === 'send' ? <Loader2 className="animate-spin" /> : <Send />}Send test email</Button>
          {check && <Button type="button" variant="outline" onClick={() => run('check')} disabled={!!busy} data-testid={`${prefix}-email-verify`}>{busy === 'check' ? <Loader2 className="animate-spin" /> : <PlugZap />}Check connection</Button>}
        </div>
      </form>
      <p className="text-xs text-muted-foreground">{note}</p>
      {result?.type === 'error' && <TransportError error={result.error} prefix={prefix} title={result.what === 'send' ? 'The test email was not sent' : undefined} />}
      {result?.type === 'checked' && <Checked verify={result.verify} prefix={prefix} />}
      {result?.type === 'sent' && <Sent test={result.test} prefix={prefix} />}
    </div>
  )
}

/** A connection check that passed: "The connection works", or what is limited when a step warns; then the steps. */
function Checked({ verify: v, prefix }: { verify: VerifyResult; prefix: string }) {
  const steps = v.steps ?? []
  const warn = (v.status ?? verdictOf(steps)) === 'warn'
  return (
    <Alert className={warn ? 'border-amber-500/40 bg-amber-500/5' : 'border-emerald-500/30 bg-emerald-500/5'} data-testid={`${prefix}-email-result`} data-result="verify" data-verdict={warn ? 'warn' : 'ok'}>
      {warn ? <AlertTriangle className="text-amber-600" /> : <CheckCircle2 className="text-emerald-600" />}
      <AlertTitle>{checkTitle(steps)}</AlertTitle>
      <AlertDescription>
        {steps.length ? <CheckSteps steps={steps} prefix={prefix} /> : <p>{v.summary}</p>}
        <p className="mt-1 text-muted-foreground">Nothing was sent. Send a test email to check delivery and the sender address.</p>
        <Transcript lines={v.transcript} prefix={prefix} />
      </AlertDescription>
    </Alert>
  )
}

function Sent({ test: t, prefix }: { test: TestResult; prefix: string }) {
  const captured = t.message.status === 'captured'
  if (!t.ok) {
    return (
      <Alert variant="destructive" data-testid={`${prefix}-email-result`} data-result="test-failed">
        <CircleX />
        <AlertTitle>The test email was not sent</AlertTitle>
        <AlertDescription>
          {t.steps?.length ? <CheckSteps steps={t.steps} prefix={prefix} /> : <>
            <p className="text-foreground">{t.error?.message}</p>
            {t.error?.hint && <p>{t.error.hint}</p>}
          </>}
          <Transcript lines={t.transcript ?? []} prefix={prefix} />
        </AlertDescription>
      </Alert>
    )
  }
  return (
    <Alert className="border-emerald-500/30 bg-emerald-500/5" data-testid={`${prefix}-email-result`} data-result="test">
      <CheckCircle2 className="text-emerald-600" />
      <AlertTitle>{captured ? 'The test email is in the dev inbox' : 'The test email went out'}</AlertTitle>
      <AlertDescription>
        <p className="flex flex-wrap items-center gap-2">
          <EmailStatusBadge status={t.message.status} className="h-5 text-[10px]" />
          {captured ? <>Nothing was delivered: this transport keeps emails on the server (see the log below).</> : <>Sent to {t.message.to.join(', ')}{t.message.from ? <> from {t.message.from}</> : null}. Check the inbox, and the spam folder.</>}
        </p>
        <Transcript lines={t.transcript ?? []} prefix={prefix} />
      </AlertDescription>
    </Alert>
  )
}
