// One email per address through the email pipeline (src/email/service.ts: the place's settings, suppressions, sandbox,
// rate limit and log), and what happened to each: the email kind of a channel, and the alerts of automations and
// analytics. An address that fails never stops the others.
import type { EmailService } from '../email/service.ts'
import { errorText } from './transport.ts'

type SendInput = Parameters<EmailService['send']>[0]
export interface EmailOutcome { to: string; ok: boolean; error?: string }
/** The pipeline keeps a suppressed address from getting mail: nothing was sent, and trying again sends nothing either. */
export const SUPPRESSED = 'suppressed'

/** Send `message(to)` to every address. `key`: the idempotency key of one address, so a retry mails nobody twice. */
export async function emailEach(email: EmailService, to: readonly string[], o: Omit<SendInput, 'message' | 'idempotencyKey'> & { message: (to: string) => SendInput['message']; key?: (to: string) => string }): Promise<EmailOutcome[]> {
  const { message, key, ...rest } = o
  const out: EmailOutcome[] = []
  for (const addr of to) {
    try {
      const r = await email.send({ ...rest, message: message(addr), ...(key ? { idempotencyKey: key(addr) } : {}) })
      const ok = r.status === 'sent' || r.status === 'captured' || r.status === 'queued' || r.status === 'delivered'
      out.push({ to: addr, ok, ...(ok ? {} : { error: r.status === 'suppressed' ? SUPPRESSED : r.error?.message ?? r.status }) })
    } catch (e) { out.push({ to: addr, ok: false, error: errorText(e) }) }
  }
  return out
}
