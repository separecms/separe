// WS-I ↔ WS-B integration: form notifications go out through the project's email pipeline (WS-N: per-project settings,
// email log, retries, suppressions), and erasures (a delete in Submissions, the retention job) are written to the audit log.
import { setFormNotifier, type Notifier } from './notify.ts'
import { setFormsAuditSink } from './retention.ts'
import { formSubmissionEmail } from '../email/templates.ts'
import './structure.ts' // WS-J: Submissions group of the default desk structure

const emailNotifier: Notifier = {
  async notify(n, app) {
    if (!n.to.length) return
    // Submissions are personal data: without a delivering transport the pipeline logs only the envelope (the `log`
    // transport never prints project mail), and the dev inbox keeps it on this server for the Studio.
    const name = (n.formTitle ?? n.typeTitle).replace(/[\r\n\t]+/g, ' ').slice(0, 80)
    const msg = formSubmissionEmail({ to: n.to, subject: `New submission: ${name} · ${n.projectName}`.replace(/[\r\n]+/g, ' '), formName: name, project: n.projectName,
      receivedAt: n.receivedAt, fields: n.fields, url: n.studioUrl, brand: app.email.brand(n.projectId) })
    await app.email.send({ projectId: n.projectId, source: 'form', ref: { dataset: n.dataset, type: n.type, documentId: n.documentId },
      message: msg, idempotencyKey: `form:${n.dataset}:${n.documentId}` })
  },
}

/** Called by every App. The notifier and the sink are per process and keep no App: each call names the one it is for. */
export function installForms() {
  setFormNotifier(emailNotifier)
  setFormsAuditSink((e, app) => app.activity.record({
    action: e.action, projectId: e.projectId, dataset: e.dataset, target: { type: 'documentType', id: e.type },
    details: { count: e.count, reason: e.reason }, actor: e.access,
  }))
}
