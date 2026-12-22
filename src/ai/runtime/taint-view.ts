// TES-935: what a run read that makes its calls wait, in plain words for one reader: "the form submission "Eva"" on the
// run page, in the Inbox and on the assistant's card. The title is shown only to a reader who may read that document
// now; everyone else gets what kind of thing it was.
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import { documentTitle } from '../../schema/title.ts'
import { privacyOf } from '../../content/visibility.ts'
import { UNTRUSTED_DRAFT } from '../../lib/read-tracker.ts'
import { NOTEBOOK_TYPE, NOTE_TYPE } from '../../notes/model.ts'
import type { Run, RunStore } from './store.ts'
import type { TaintLevel, TaintSource } from './taint.ts'

export interface TaintView {
  /** `outside`: publishing and sending data out wait; `team`: only sending data out waits. */
  level: TaintLevel
  /** What it read, to follow "because it read …". */
  text: string
  /** The document, when it is one and this reader may read it. */
  document: { dataset: string; id: string; type: string; title: string } | null
}

/** What a tool marked untrustedOutput returns, in words. */
const TOOL_TEXT: [RegExp, string][] = [
  [/submission/, 'form submissions'], [/comment/, 'comments'], [/discussion/, 'a discussion'], [/profile/, 'a user profile'],
  [/note(s|book)?$/, 'notes'], [/activity/, 'the activity log'], [/email|digest/, 'emails'], [/analytics|widget|dashboard/, 'website analytics'],
  [/embed/, 'an embedded page from another website'], [/preview/, 'a page of the website'], [/geocode/, 'an address lookup'], [/import/, 'imported content'], [/export/, 'an export of the dataset'],
  [/feedback/, 'feedback on AI answers'], [/instruction|preference|prompt/, 'AI instructions people wrote'], [/ai_|eval/, 'the results of other AI runs'],
  [/task|approval|inbox/, 'tasks in the Inbox'], [/automation|hook/, 'the data of an automation run'], [/asset|file|media/, 'uploaded files'],
]

function sourceView(app: App, access: Access, t: TaintSource): Omit<TaintView, 'level'> {
  const plain = (text: string) => ({ text, document: null })
  if (t.reason === 'attachment') return plain('an attached file')
  if (t.reason === 'automation_trigger') return plain('the data of the automation that started it')
  if (t.reason === 'eval_case') return plain('a task taken from another run')
  if (t.reason === 'untrusted_output') return plain(TOOL_TEXT.find(([re]) => re.test(t.tool))?.[1] ?? 'text from another service')
  if (t.reason !== 'private_content') return plain(t.level === 'team' ? 'private content of your project' : 'text from outside your project')
  const type = t.type ?? ''
  const mark = /^untrusted output of (.*)$/.exec(type)
  if (mark) return plain(TOOL_TEXT.find(([re]) => re.test(mark[1]))?.[1] ?? 'text from outside your project')
  if (type.startsWith('a user profile')) return plain('a user profile')
  const schema = access.projectId ? app.schemas.get(access.projectId) : null
  const s = t.source
  const def = schema?.get(s?.type || type)
  const noun = def && schema && privacyOf(schema).forms.has(def.name) ? 'form submission' : s?.type === NOTE_TYPE || type === NOTE_TYPE ? 'note' : s?.type === NOTEBOOK_TYPE || type === NOTEBOOK_TYPE ? 'notebook' : def ? `${def.title ?? def.name} document` : null
  if (!noun) return plain('text from outside your project')
  const written = type === UNTRUSTED_DRAFT ? ' that an AI agent wrote after reading text from outside' : ''
  const title = s?.dataset ? titleFor(app, access, { dataset: s.dataset, id: s.id }) : null
  if (!title) return plain(`${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}${written}`)
  return { text: `the ${noun} “${title.title}”${written}`, document: { dataset: s!.dataset!, id: s!.id, ...title } }
}

/** The document's title and type, when the reader may read it now. */
function titleFor(app: App, access: Access, at: { dataset: string; id: string }): { type: string; title: string } | null {
  const ds = app.admin.dataset(access.projectId, at.dataset)
  if (!ds) return null
  const ctx = { project: app.project(access.projectId), ds, access }
  const raw = app.store.load(ds)
  const doc = [raw.get(`drafts.${at.id}`), raw.get(at.id)].find((d) => d && app.content.canRead(ctx, d))
  const title = doc ? documentTitle(app.schemas.get(access.projectId).get(String(doc._type)), doc, ctx.project.settings.i18n.defaultLanguage) : ''
  return doc && title ? { type: String(doc._type), title: title.length > 80 ? `${title.slice(0, 79)}…` : title } : null
}

/** What tainted a run, for this reader; null when it read nothing that makes a call wait. */
export function taintView(app: App, access: Access, runs: RunStore, run: Pick<Run, 'id' | 'taint' | 'threadId'>): TaintView | null {
  const level = run.taint ?? (run.threadId ? runs.threadTaint(run.threadId) : null)
  if (!level) return null
  const own = runs.taintSource({ runId: run.id }) ?? (run.threadId ? runs.taintSource({ threadId: run.threadId }) : null)
  const root = own?.from ?? own
  // A run tainted before its source was recorded, or whose earlier runs are pruned.
  if (!root || (root.level ?? 'outside') !== level) return { level, text: level === 'team' ? 'private content of your project' : 'text from outside your project', document: null }
  return { level, ...sourceView(app, access, root) }
}

/** The same for a held call: only when it waits because of what the run read. */
export function heldBecause(app: App, access: Access, runs: RunStore, held: { runId: string; reason: string }): TaintView | null {
  if (!held.reason.startsWith('egress_after_')) return null
  const run = runs.get(held.runId)
  return run ? taintView(app, access, runs, run) : null
}
