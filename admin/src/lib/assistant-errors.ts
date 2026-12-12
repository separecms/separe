// TES-770: a turn of the assistant that failed, in words with the next step. The panel shows it on the shared
// ErrorState (compact): what went wrong, and Send again, a link to the settings that fix it, or who can help. Pure (no
// React): test/studio-assistant-errors.test.ts runs it under Node.

export interface TurnError { code: string; message: string; hint?: string }

/** What the person can do next about a failed turn. */
export interface TurnErrorNext {
  /** The HTTP status the error stands for (the shared error states pick their icon and tone from it). */
  status: number
  /** One sentence under the title: what to do. */
  description: string
  /** Send the same message again (a model or network failure that may pass). */
  retry: boolean
  /** A Studio place that fixes it, for someone who may change it there. */
  link?: { label: string; to: string }
}

/** Who reads the error and where: the links go only to settings the person may open. */
export interface TurnErrorWho { pid: string | null; ds: string | null; projectAdmin: boolean; instanceAdmin: boolean }

/** The codes of a stopped reply: not an error the person needs to act on. */
export const STOPPED_CODES = new Set(['client_closed', 'aborted'])
/** An aborted fetch (the Stop button) as a turn error code. */
export const isAbort = (e: unknown) => (e as { name?: string })?.name === 'AbortError'

const PROVIDER = new Set(['agent_provider_error', 'llm_provider_error', 'llm_error', 'llm_timeout', 'timeout', 'internal_error', 'error', 'network_error'])

export function turnErrorNext(e: TurnError, who: TurnErrorWho): TurnErrorNext {
  const aiSettings = who.pid && who.ds ? `/p/${who.pid}/${who.ds}/settings/ai` : null
  const fix = (label: string, to: string | null, can: boolean) => (to && can ? { link: { label, to } } : {})
  switch (e.code) {
    case 'ai_budget_exceeded':
      return who.projectAdmin
        ? { status: 402, retry: false, description: e.hint ?? 'The AI budget of this project is spent for now. Raise it, or wait for the next period.', ...fix('Open AI settings', aiSettings, true) }
        : { status: 402, retry: false, description: 'The AI budget of this project is spent for now. A project admin can raise it in Settings › AI.' }
    case 'rate_limited':
      return { status: 429, retry: true, description: e.hint ?? 'Too many messages in a minute. Wait a moment, then send it again.' }
    case 'llm_not_configured':
      return { status: 409, retry: false, description: who.instanceAdmin ? 'Add a model provider in Server admin › AI.' : 'This server has no language model yet. An admin of the server sets one up.', ...fix('Open Server admin › AI', '/instance/ai/providers', who.instanceAdmin) }
    case 'llm_chat_unavailable':
      return { status: 422, retry: false, description: e.hint ?? 'The models of this project cannot chat with tools.', ...fix('Open AI settings', aiSettings, who.projectAdmin) }
    case 'ai_disabled': case 'ai_forbidden': case 'ai_assistant_disabled': case 'forbidden':
      return { status: 403, retry: false, description: e.hint ?? 'You may not use the assistant here. A project admin can change that in Settings › AI.' }
    case 'invalid_location': case 'invalid_run': case 'bad_request': case 'ai_attachment_limit':
      return { status: 400, retry: false, description: e.hint ?? 'Change the message and send it again.' }
    default:
      if (PROVIDER.has(e.code) || /provider|upstream|timeout/i.test(e.code)) {
        return { status: 502, retry: true, description: `The model did not answer.${e.hint ? ` ${e.hint}` : ''} Send the message again; if it keeps failing, ${who.projectAdmin ? 'test the models in Settings › AI' : 'tell a project admin'}.`,
          ...fix('Test the models', aiSettings, who.projectAdmin) }
      }
      return { status: 500, retry: true, description: e.hint ?? 'Send the message again. If it keeps failing, start a new conversation.' }
  }
}
