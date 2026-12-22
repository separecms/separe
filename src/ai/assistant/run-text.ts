// TES-770: the run a message is about ("Continue in chat"), as the compiler puts it into the context block. The reading
// (who may see which run) is src/ai/assistant/run-context.ts; this file has no imports beyond the data wrapper, so the
// compiler does not load the run and automation services.
import { wrapData } from './prompt.ts'

export const RUN_KINDS = ['agent', 'automation'] as const
export type RunKind = (typeof RUN_KINDS)[number]
/** The run a message is about: an AI agent run or an automation run of the project. */
export interface RunRef { kind: RunKind; id: string }
/** The run as the model reads it, and its label for the chip and the transcript. */
export interface RunContext extends RunRef { label: string; status: string; text: string; taint: 'outside' | 'team' | null }

/** The context part's text: what the run is, and its data block. */
export function runContextText(r: RunContext): string {
  return [
    `The person opened this chat from ${r.kind === 'agent' ? 'an AI agent run' : 'an automation run'} to ask about it (follow-up questions, or what to correct). What it did, as they may read it:`,
    wrapData(`run:${r.id}`, r.text),
    'Answer about this run from the data above; read its documents with your tools when you need more. To correct what it wrote, propose edits as usual.',
  ].join('\n')
}
