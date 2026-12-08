// WS-T (TES-246): who translates a job.
//
// Built-ins:
//  - llm: the server's LLM (Server admin › AI; the "translation" purpose chain when one is set), when the project has AI on.
//    Glossary terms are part of the prompt.
//  - agent: nothing is called; the job waits until an MCP agent submits the translations (get_translation_work,
//    submit_translations), so external AI agents can translate.
// TES-520: the two are the whole list (the DeepL provider and its per-project key are gone).
import { SepareError } from '../../lib/errors.ts'
import type { LlmProvider } from '../../ai/provider.ts'
import type { Access } from '../../auth/permissions.ts'
import type { GlossaryTerm } from './glossary.ts'

interface MtSegment { text: string; format: 'text' | 'markdown' }
export interface MtRequest {
  sourceLocale: string
  targetLocale: string
  segments: MtSegment[]
  /** Terms for this language pair: instructions for the translator (the result is checked against them). */
  glossary: GlossaryTerm[]
  project: { id: string; name: string }
  signal?: AbortSignal
  /** 0.37 (TES-372): who runs the job (the llm provider uses the project's AI under this access). */
  access?: Access
  /** TES-551: the dataset of the job (dataset instructions apply). */
  dataset?: string
}
export interface MtResult { translations: string[]; model?: string }

export interface TranslationProvider {
  name: string
  title: string
  description: string
  /** The job waits for translations submitted over MCP or the API (no call is made). */
  deferred?: boolean
  /** `true`, or a reason why it cannot run in this project (no LLM, AI off…); `access`: for this caller (0.37: the llm provider). */
  ready(projectId: string, access?: Access): true | string
  translate?(req: MtRequest): Promise<MtResult>
}

const providerError = (provider: string, status: number, message: string) =>
  new SepareError(502, 'mt_provider_error', `${provider}: ${message}`, { hint: 'Try again, or choose another model for translation in Server admin › AI › Use for', details: { provider, status } })

// ------------------------------------------------------------------------------------------------ LLM (agent actions provider)

/**
 * 0.37 (TES-372): the project's LLM under its AI governance. `ready` says whether the project (and, with an access,
 * this caller) may use it; `provider` returns the governed model for a request (ai_disabled, ai_forbidden,
 * ai_budget_exceeded, llm_not_configured otherwise), which logs every batch in the AI log.
 */
export function llmProvider(o: { ready: (projectId: string, access?: Access) => true | string; provider: (req: MtRequest) => LlmProvider; /** TES-551: the compiled system prompt (src/ai/compiler.ts) and its AI log details */ system: (req: MtRequest) => { system: string; logDetails?: Record<string, unknown> } }): TranslationProvider {
  return {
    name: 'llm', title: 'AI (server LLM)',
    description: 'The server\'s LLM: the model chosen for translation in Server admin › AI (else the default model), when the project has AI on. Glossary terms are part of the prompt.',
    ready: o.ready,
    async translate(req) {
      const p = o.provider(req)
      const out: string[] = []
      let model: string | undefined
      for (let i = 0; i < req.segments.length; i += 40) {
        const batch = req.segments.slice(i, i + 40)
        const r = await p.complete({
          ...o.system(req),
          input: JSON.stringify({ strings: batch.map((s) => s.text) }),
          jsonSchema: { type: 'object', properties: { translations: { type: 'array', items: { type: 'string' } } }, required: ['translations'], additionalProperties: false },
        })
        const list = (r.output as { translations?: unknown })?.translations
        if (!Array.isArray(list) || list.length !== batch.length) throw providerError('LLM', 502, `expected ${batch.length} translations, got ${Array.isArray(list) ? list.length : 'none'}`)
        out.push(...list.map((x) => String(x)))
        model = r.model ?? p.model
      }
      return { translations: out, model }
    },
  }
}

// ------------------------------------------------------------------------------------------------ agent (deferred)

export const agentProvider: TranslationProvider = {
  name: 'agent', title: 'Agent (MCP)', deferred: true,
  description: 'An AI agent connected over MCP translates: the job waits until it reads the work with get_translation_work and submits it with submit_translations.',
  ready: () => true,
}

