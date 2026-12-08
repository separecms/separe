// TES-281: the incoming hook URL with its secret key. The engine returns the key once, in the enable() answer that
// created it, so whoever enables (builder or list) shows it here, with a copy button and a "not shown again" note.
// TES-589: a signed hook's signing secret comes back once too (on the first enable, or from New signing secret).
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, SecretOnce } from '@/components/app/common'

export interface OnceSecrets { url?: string; key?: string; signingSecret?: string; header?: string | null }

export function HookKeyDialog({ hook, onClose }: { hook: OnceSecrets | null; onClose: () => void }) {
  const urlOnly = !!hook?.url && !!hook.key
  return (
    <Dialog open={!!hook} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="hook-key-dialog">
        <DialogHeader>
          <DialogTitle>{urlOnly ? 'Incoming webhook URL' : 'Signing secret'}</DialogTitle>
          <DialogDescription>
            {urlOnly ? <>POST JSON to this URL to start a run; the body is <code className="text-xs">$trigger.input</code>.</> : <>The sender signs each request with this secret{hook?.header ? <> in <code className="text-xs">{hook.header}</code></> : null}; unsigned or wrongly signed requests are refused.</>}
          </DialogDescription>
        </DialogHeader>
        {hook?.url && hook.key && <CodeBlock code={hook.url} label="URL with its secret key" />}
        {hook?.signingSecret && <CodeBlock code={hook.signingSecret} label="Signing secret" />}
        <SecretOnce title={null} description={hook?.key && hook.signingSecret ? 'The key and the signing secret are shown only now. Copy both into the other tool before you close this.'
          : hook?.signingSecret ? 'The signing secret is shown only now. Copy it into the sender’s webhook settings before you close this.'
          : 'The key is shown only now and won’t be shown again. Copy the URL into the other tool before you close this.'} />
        <DialogFooter><Button onClick={onClose}>I copied it</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Takes the once-only key and signing secret out of an enable() answer (so they never land in the query cache). */
export function takeHookKey<T extends { incoming?: { url: string; key?: string; signingSecret?: string; signature?: { header?: string } } }>(a: T): OnceSecrets | null {
  const inc = a.incoming
  if (!inc?.key && !inc?.signingSecret) return null
  const once: OnceSecrets = { url: inc.url, ...(inc.key ? { key: inc.key } : {}), ...(inc.signingSecret ? { signingSecret: inc.signingSecret, header: inc.signature?.header ?? null } : {}) }
  const { key: _k, signingSecret: _s, ...rest } = inc
  a.incoming = { ...rest, url: inc.key ? inc.url.replace(inc.key, ':key') : inc.url }
  return once
}
