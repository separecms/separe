// WS-I ↔ WS-B integration: form notifications go out through the project's email pipeline (WS-N: per-project settings,
// email log, retries, suppressions), and erasures (a delete in Submissions, the retention job) are written to the audit log.
import { setFormNotifier, type Notifier } from './notify.ts'
import { setFormsAuditSink } from './retention.ts'
import { emailEach, SUPPRESSED } from '../channels/email.ts'
import { formSubmissionEmail } from '../email/templates.ts'
import './structure.ts' // WS-J: Submissions group of the default desk structure

const emailNotifier: Notifier = {
  async notify(n, app) {
    if (!n.to.length) return
    // Submissions are personal data: without a delivering transport the pipeline logs only the envelope (the `log`
    // transport never prints project mail), and the dev inbox keeps it on this server for the Studio.
    const name = (n.formTitle ?? n.typeTitle).replace(/[\r\n\t]+/g, ' ').slice(0, 80)
    const subject = `New submission: ${name} · ${n.projectName}`.replace(/[\r\n]+/g, ' ')
    const brand = app.email.brand(n.projectId)
    // TES-889: one email per address, so nobody sees who else gets it and one refused address stops no other.
    const sent = await emailEach(app.email, n.to, { projectId: n.projectId, source: 'form', ref: { dataset: n.dataset, type: n.type, documentId: n.documentId },
      key: (to) => `form:${n.dataset}:${n.documentId}:${to.toLowerCase()}`,
      message: (to) => formSubmissionEmail({ to, subject, formName: name, project: n.projectName, receivedAt: n.receivedAt, fields: n.fields, url: n.studioUrl, brand }) })
    const failed = sent.filter((r) => !r.ok && r.error !== SUPPRESSED)
    if (failed.length) throw new Error(`${failed.length} of ${sent.length} emails: ${failed[0]!.error}`)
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
