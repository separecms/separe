// TES-589 (TES-566's step): submission.update triages a form submission the way a person does in Submissions:
// the status, the assignee (a member's user id or email address; null unassigns), the follow-up date (a date or a
// duration from today in the project's time zone; null removes it) and an internal note. It uses the Submissions screen's own
// operations (src/forms/submissions.ts), so the run-as credential needs what a person needs: content:publish in the dataset,
// read access to the private form type and write access to it (type scopes). A new assignee gets the assignment email.
// Dry runs check everything (the status, the assignee's membership, the date, the note) and write nothing.
import { createHash } from 'node:crypto'
import { SepareError } from '../../lib/errors.ts'
import { moduleEnabled, moduleDisabled } from '../../modules.ts'
import { updateSubmissions, addSubmissionNote, submissionType } from '../../forms/submissions.ts'
import { localToday } from '../../views/relative.ts'
import { parseDuration, addDuration } from '../time.ts'
import { assertNoSecrets } from '../expr.ts'
import { defineStepRunner } from './index.ts'

const DATE = /^\d{4}-\d{2}-\d{2}$/

defineStepRunner('submission.update', (ctx, input) => {
  assertNoSecrets(input, 'submission.update')
  const { app } = ctx
  const c = ctx.ctx
  if (!moduleEnabled(app, 'forms', c.project.id)) throw moduleDisabled('forms', c.project.id)
  if (typeof input.id !== 'string' || !input.id) throw new SepareError(422, 'invalid_input', 'submission.update needs id: the submission id (usually $trigger.documentId)')
  const id = input.id.replace(/^drafts\./, '')
  // TES-589 review: a missing document, one the credential may not read, one of another type and one that is not a
  // form submission all get the same answer, which names neither the document's type nor whether it exists.
  const notFound = () => new SepareError(404, 'not_found', `Submission ${id} not found`, { hint: 'Pass the id of a form submission in this dataset that the run-as credential may read ($trigger.documentId of a form.submitted trigger)' })
  const doc = app.store.load(c.ds).get(id)
  if (!doc || !app.content.canRead(c, doc)) throw notFound()
  const form = typeof input.form === 'string' && input.form ? input.form : String(doc._type)
  if (doc._type !== form) throw notFound()
  try { submissionType(app, c, form, true) } catch (e) { if (e instanceof SepareError && e.status === 404) throw notFound(); throw e }

  const u: { status?: unknown; assignee?: unknown; followUp?: unknown } = {}
  if (input.status !== undefined) u.status = input.status
  if (input.assignee !== undefined) u.assignee = input.assignee === '' ? null : input.assignee
  if (input.assignee === 'me') throw new SepareError(422, 'invalid_assignee', 'An automation is nobody: "me" cannot be assigned', { hint: 'Assign a member by user id or email address, e.g. the agent\'s email from a query step' })
  if (input.followUp !== undefined) {
    const f = input.followUp
    if (f === null || f === '') u.followUp = null
    else if (typeof f === 'string' && DATE.test(f)) u.followUp = f
    else if (typeof f === 'string' && /^-?P/.test(f)) {
      const tz = c.project.settings.timeZone || 'UTC'
      u.followUp = localToday(addDuration(ctx.now(), parseDuration(f, 'submission.update.followUp'), tz), tz)
    } else throw new SepareError(422, 'invalid_follow_up', 'followUp must be a date (YYYY-MM-DD), a duration from today ("P2D") or null', { hint: 'For example "P2D" for the day after tomorrow' })
  }
  const note = typeof input.note === 'string' && input.note.trim() ? input.note : null
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') throw new SepareError(422, 'invalid_input', 'note must be text')
  if (!Object.keys(u).length && !note) throw new SepareError(422, 'invalid_input', 'submission.update needs status, assignee, followUp or note')

  if (ctx.dryRun) ctx.mark('simulated')
  const changes = Object.keys(u).length ? updateSubmissions(app, c, form, [id], u, { dryRun: ctx.dryRun }) : null
  // The note's key comes from the step (and iteration): a resumed attempt that already added it does not add it again.
  const noteKey = `auto_${createHash('sha256').update(ctx.stableKey).digest('base64url').slice(0, 12)}`
  const added = note ? addSubmissionNote(app, c, form, id, note, { key: noteKey, dryRun: ctx.dryRun, automation: { id: ctx.def.id, title: ctx.def.title || ctx.def.id } }) : null
  const after = (app.store.load(c.ds).get(id)?._submission ?? {}) as { status?: string; assignee?: string | null; followUp?: string | null }
  return {
    id, form, updated: (changes?.updated ?? 0) > 0,
    status: ctx.dryRun ? (u.status as string | undefined) ?? after.status ?? null : after.status ?? null,
    assignee: ctx.dryRun ? ('assignee' in u ? (u.assignee as string | null) : after.assignee ?? null) : after.assignee ?? null,
    followUp: ctx.dryRun ? ('followUp' in u ? (u.followUp as string | null) : after.followUp ?? null) : after.followUp ?? null,
    note: added ? { key: added.note._key, ...(added.replayed ? { replayed: true } : {}) } : null,
    transactionId: changes?.transactionId ?? added?.transactionId ?? null,
    ...(ctx.dryRun ? { dryRun: true } : {}),
  }
})
