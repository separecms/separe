// TES-770: "Write summary" on a release. Separe reads what the release does with the caller's access (the release
// service's summaryFacts: each readable version against the published document, its notable field changes, and how many
// versions the caller cannot read), and the project's model writes the summary from those facts. The draft is returned,
// never stored: the person (or agent) edits it and stores it on the release (sanity.action.release.edit with
// metadata.summary). A release with documents the caller cannot read says so in plain words, written by Separe
// itself, so the sentence is there whatever the model writes.
//
// Governed like the other AI actions: the AI module, ai:use, the project's budget and the actions agent's switch; the
// call is logged in the AI log as feature "action" with details.purpose "release_summary".
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { releases, type SummaryFacts } from '../releases/service.ts'
import { aiProvider } from './access.ts'
import { compile, singleShot } from './compiler.ts'
import { promptUser } from './memory.ts'
import { releaseSummaryPlatform } from './platform.ts'
import { assertAgentEnabled, builtinAgent } from './agents.ts'
import { wrapData } from './assistant/prompt.ts'

export interface SummaryDraft {
  releaseId: string
  /** The drafted summary: edit it, then store it on the release (metadata.summary). */
  text: string
  /** Versions Separe could not read for it (the caller's access, or a version that did not load); the text says so. */
  unreadable: number
  /** Documents it read, and readable ones left out (a very large release). */
  documents: number
  moreDocuments: number
  model: string | null
  draftedAt: string
}

/** The plain sentence about versions the summary could not read (null: it read them all). */
export function unreadableSentence(n: number): string | null {
  if (n <= 0) return null
  return n === 1
    ? 'Note: I could not read 1 document of this release (you may not have access to it), so this summary leaves it out.'
    : `Note: I could not read ${n} documents of this release (you may not have access to them), so this summary leaves them out.`
}

/** The facts as the model reads them: one block per document, values cut short, inside a data block. */
export function factsText(f: SummaryFacts): string {
  const lines = [`Release: ${f.release.title}`, ...(f.release.description ? [`Its description: ${f.release.description}`] : []),
    `State: ${f.release.state}${f.release.publishAt ? `, planned for ${f.release.publishAt}` : ''}`, '']
  for (const d of f.documents) {
    lines.push(`- ${d.change.toUpperCase()}: ${d.typeTitle} "${d.title || 'Untitled'}" (${d.id})`)
    for (const c of d.fields) {
      lines.push(`    ${c.op} ${c.label}${c.before !== undefined ? `: before "${c.before}"` : ''}${c.after !== undefined ? `${c.before !== undefined ? ',' : ':'} after "${c.after}"` : ''}`)
    }
    if (d.moreFields) lines.push(`    and ${d.moreFields} more changed field${d.moreFields === 1 ? '' : 's'}`)
  }
  if (f.moreDocuments) lines.push(`- and ${f.moreDocuments} more document${f.moreDocuments === 1 ? '' : 's'} not listed here`)
  if (f.unreadable) lines.push(`- ${f.unreadable} document${f.unreadable === 1 ? '' : 's'} could not be read (no access): say nothing about their content`)
  return lines.join('\n')
}

/** Draft a release's summary (not stored). 422 release_empty when the release has no documents. */
export async function draftReleaseSummary(app: App, ctx: Ctx, releaseId: string): Promise<SummaryDraft> {
  const facts = releases(app).summaryFacts(ctx, releaseId)
  if (!facts.documents.length && !facts.unreadable) {
    throw new SepareError(422, 'release_empty', `Release ${releaseId} has no documents to summarize`, { hint: 'Add documents first (add_to_release, or Add to release in the editor)' })
  }
  // The gates come first, also when nothing is readable: the AI module, ai:use, the budget, the actions agent's switch.
  const provider = aiProvider(app, ctx.access, 'action', { dataset: ctx.ds.name, details: { purpose: 'release_summary', releaseId, documents: facts.documents.length, unreadable: facts.unreadable } })
  assertAgentEnabled(app, ctx.project.id, 'actions')
  const draftedAt = nowIso()
  // Nothing readable: no model call, the summary is the plain sentence.
  if (!facts.documents.length) return { releaseId, text: unreadableSentence(facts.unreadable)!, unreadable: facts.unreadable, documents: 0, moreDocuments: 0, model: null, draftedAt }
  const locale = ctx.project.settings.i18n.defaultLanguage
  const { system, logDetails } = singleShot(compile({ app, project: ctx.project, surface: 'action', dataset: ctx.ds.name, agent: builtinAgent(app, ctx.project.id, 'actions'),
    platform: { text: releaseSummaryPlatform({ projectName: ctx.project.name, locale }) }, task: { locale }, user: promptUser(ctx.access) }))
  const r = await provider.complete({
    system, logDetails, maxTokens: 1200,
    input: `Write the summary of this release from the facts below.\n${wrapData(`release:${releaseId}`, factsText(facts))}`,
    jsonSchema: { type: 'object', additionalProperties: false, required: ['summary'], properties: { summary: { type: 'string', description: 'The summary, plain text' } } },
  })
  const out = isObj(r.output) && typeof r.output.summary === 'string' ? r.output.summary.trim() : ''
  if (!out) throw new SepareError(502, 'agent_output_invalid', 'The model did not return a summary', { hint: 'Try again, or write the summary by hand' })
  const note = unreadableSentence(facts.unreadable)
  return { releaseId, text: note ? `${out}\n\n${note}` : out, unreadable: facts.unreadable, documents: facts.documents.length, moreDocuments: facts.moreDocuments, model: r.model ?? provider.model, draftedAt }
}
