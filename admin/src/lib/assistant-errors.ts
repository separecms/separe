// TES-770: a turn of the assistant that failed, in words with the next step. The panel shows it on the shared
// ErrorState (compact): what went wrong, and Send again, a link to the settings that fix it, or who can help. Pure (no
// React): test/studio-assistant-errors.test.ts runs it under Node.

export interface TurnError { code: string; message: string; hint?: string }

/** What the person can do next about a failed turn. */
export interface TurnErrorNext {
  /** The HTTP status the error stands for (the shared error states pick their icon and tone from it). */
  status: number
  /** Another title than the error's message (which may carry amounts or times). */
  title?: string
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

/** TES-934: causes only an administrator of the server can fix (the server names them to nobody else: agent_provider_setup). */
const SETUP = new Set(['agent_provider_auth', 'agent_provider_no_credit', 'agent_provider_model_unknown', 'agent_provider_setup'])
/** A hint of the server (without a full stop) as a sentence. */
export const sentence = (s: string | null | undefined) => (s ? s.replace(/[.\s]*$/, '.') : undefined)
const PROVIDERS = '/instance/ai/providers'
/** Server admin › AI › Projects › this project: where the budget is. */
const budgetPage = (pid: string) => `/instance/ai/projects/${encodeURIComponent(pid)}`

const ORGANIZATION_CAP = /^The organization reached the spending cap/
/** Organization settings › AI › Connections: where the cap is. */
const capPage = (oid: string) => `/organizations/${encodeURIComponent(oid)}/settings/ai/connections`

export function turnErrorNext(e: TurnError, who: TurnErrorWho): TurnErrorNext {
  const aiSettings = who.pid && who.ds ? `/p/${who.pid}/${who.ds}/settings/ai` : null
  const fix = (label: string, to: string | null, can: boolean) => (to && can ? { link: { label, to } } : {})
  switch (e.code) {
    case 'ai_budget_exceeded':
      // TES-864: the cap of the organization's connection; the server's sentence names no amounts.
      if (ORGANIZATION_CAP.test(e.message)) return { status: 402, retry: false, title: 'The organization’s AI spending cap is reached', description: 'Asking works again when the next period starts. An administrator of the organization can raise the cap sooner.' }
      return { status: 402, retry: false, title: 'The AI budget of this project is spent',
        description: who.instanceAdmin ? 'Raise it in Server admin, or wait for the next period.' : 'Asking works again when the next period starts. An administrator of this server can raise the budget sooner.',
        ...fix('Open the budget', who.pid ? budgetPage(who.pid) : null, who.instanceAdmin) }
    case 'rate_limited':
      return { status: 429, retry: true, description: e.hint ?? 'Too many messages in a minute. Wait a moment, then send it again.' }
    case 'llm_not_configured':
      return { status: 409, retry: false, description: who.instanceAdmin ? 'Add a model provider in Server admin › AI.' : 'This server has no language model yet. An admin of the server sets one up.', ...fix('Open Server admin › AI', PROVIDERS, who.instanceAdmin) }
    case 'llm_chat_unavailable':
      return { status: 422, retry: false, description: e.hint ?? 'The models of this project cannot chat with tools.', ...fix('Open AI settings', aiSettings, who.projectAdmin) }
    case 'ai_disabled': case 'ai_forbidden': case 'ai_assistant_disabled': case 'forbidden':
      return { status: 403, retry: false, description: e.hint ?? 'You may not use the assistant here. A project admin can change that in Settings › AI.' }
    case 'invalid_location': case 'invalid_run': case 'bad_request': case 'ai_attachment_limit':
      return { status: 400, retry: false, description: e.hint ?? 'Change the message and send it again.' }
    default:
      if (SETUP.has(e.code)) return { status: 502, retry: false, description: sentence(e.hint) ?? 'An administrator of this server has to fix it.', ...fix('Open Server admin › AI', PROVIDERS, who.instanceAdmin) }
      if (e.code.startsWith('agent_provider_')) return { status: 502, retry: true, description: sentence(e.hint) ?? 'Send the message again in a few minutes.', ...fix('Test the connection', PROVIDERS, who.instanceAdmin) }
      return { status: 500, retry: true, description: e.hint ?? 'Send the message again. If it keeps failing, start a new conversation.' }
  }
}

/** TES-934: why the assistant cannot answer now (the server's status route: src/ai/assistant/service.ts AssistantPause). */
export interface AssistantPause { reason: 'budget' | 'model'; until: string | null; period: 'day' | 'week' | 'month' | null; canChange: boolean; /** TES-864: the organization whose spending cap is reached (else the project's budget is spent). */ organizationId?: string }

/** What happened, until when and who can change it, with a link for those who may. `date` writes the moment in the person's own time. */
export function pauseWords(p: AssistantPause, o: { name: string; pid: string | null; date: (iso: string) => string }): { title: string; text: string; link?: { label: string; to: string } } {
  if (p.reason === 'budget') {
    const until = p.until ? o.date(p.until) : null
    const title = `${o.name} is paused${until ? ` until ${until}` : ''}`
    if (p.organizationId) {
      return {
        title,
        text: `The organization’s AI connection reached its spending cap for this ${p.period ?? 'period'}. ${p.canChange ? 'You can raise it now.' : 'An administrator of the organization can raise it sooner.'} Your conversations stay here to read.`,
        ...(p.canChange ? { link: { label: 'Raise the cap', to: capPage(p.organizationId) } } : {}),
      }
    }
    return {
      title,
      text: `The AI budget of this project for this ${p.period ?? 'period'} is spent. ${p.canChange ? 'You can raise it now.' : 'An administrator of this server can raise it sooner.'} Your conversations stay here to read.`,
      ...(p.canChange && o.pid ? { link: { label: 'Raise the budget', to: budgetPage(o.pid) } } : {}),
    }
  }
  return {
    title: `${o.name} has no AI model to answer with`,
    text: `${p.canChange ? 'Set one up in Server admin › AI.' : 'An administrator of this server can set one up.'} Your conversations stay here to read.`,
    ...(p.canChange ? { link: { label: 'Set up a model', to: PROVIDERS } } : {}),
  }
}
