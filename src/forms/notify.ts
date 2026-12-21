// WS-I: email notification for new form submissions, behind a minimal interface.
//
// Wired to the email pipeline in src/forms/wire.ts (template: formSubmissionEmail in src/email/templates.ts). Other notifiers (Slack, CRM…) can replace it with
// setFormNotifier().

import type { App } from '../server/context.ts'

interface FormNotification {
  projectId: string
  projectName: string
  dataset: string
  type: string
  typeTitle: string
  formTitle: string | null
  documentId: string
  receivedAt: string
  to: string[]
  /** Deep link into the Studio's Submissions screen. */
  studioUrl: string
  /** Field label → display value. Empty when the form sets `notify.includeData: false`. */
  fields: { label: string; value: string }[]
}

/** One notifier per process; each call names the App the submission was stored in (two Apps can run in one process). */
export interface Notifier { notify(n: FormNotification, app: App): Promise<void> }

/** Default: log that a notification would be sent. Never logs submission data (logs are not a safe place for PII). */
export const logNotifier = {
  async notify(n: FormNotification) {
    console.log(`[separe] form submission ${n.type}/${n.documentId}${n.formTitle ? ` (${n.formTitle})` : ''}: would notify ${n.to.length} recipient(s); configure the email adapter to send. ${n.studioUrl}`)
  },
} satisfies Notifier

let current: Notifier = logNotifier
export function setFormNotifier(n: Notifier) { current = n }
export function formNotifier(): Notifier { return current }
