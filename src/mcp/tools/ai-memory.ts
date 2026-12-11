// TES-551 (M4, M5): memory, feedback and evals over MCP (none of them in the core tool set: toolset "ai", the eval
// tools also need the agents module). The project tools map onto the routes of src/server/routes/ai-memory.ts and
// ai-evals.ts (in-process, as the agent), so the routes decide who may do what. propose_instruction also runs inside the
// Studio assistant and custom agent runs (it only stores a proposal: nothing applies until a person accepts it).
// There is deliberately no tool to accept a proposal: only a person does that, in the Studio.
import { registerGlobalToolProvider, registerToolProvider, ANN, toolHelpers, type GlobalTool, type Tool, type ToolContext } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import type { App } from '../../server/context.ts'
import type { McpCredential } from '../credential.ts'
import { ACTIVATIONS, SURFACES } from '../../ai/instructions/model.ts'
import { deleteInstruction, instructionStore } from '../../ai/instructions/service.ts'
import { listPreferences, proposeInstruction } from '../../ai/memory.ts'
import { CHECK_KINDS } from '../../ai/evals/model.ts'
import { ToolOutput } from '../../ai/runtime/output.ts'
import { enc, pageOf, pageProps, str } from './_api.ts'
import { moduleEnabled } from '../../modules.ts'

const { obj, dryRun } = toolHelpers
const CHECK = {
  type: 'object', required: ['kind'], additionalProperties: true,
  description: `One check: kind (${CHECK_KINDS.join(', ')}) and its fields: tool_called { tool, args?, min? }, tool_not_called { tool }, no_writes {}, max_tool_calls { max }, contains / not_contains { text, caseSensitive? }, regex { pattern, flags? }, json_schema { schema }, judge { rubric } (an LLM grades the answer; runs only with judge: true), proposed { min? } (changes proposed for a person), held { tool? } (a call waited for a person), cited { min?, id? } (the answer cites documents with doc: links)`,
  properties: { kind: { type: 'string', enum: [...CHECK_KINDS] } },
}

registerToolProvider((tc: ToolContext): Tool[] => {
  const P = `/v1/projects/${tc.project.id}/ai`
  // 0.121: the eval tools (agents module) need the AI module too: while AI is off, none of these is offered.
  if (!moduleEnabled(tc.app, 'ai', tc.project.id)) return []
  return [
    {
      name: 'propose_instruction', toolset: 'ai', title: 'Propose an instruction', group: 'ai', perm: 'content:read', module: 'ai', surfaces: ['mcp', 'assistant', 'agent_run'], proposes: true, maxResultChars: 4000,
      annotations: { title: 'Propose an instruction', ...ANN.write },
      description: 'Ask to remember something, as an instruction a person reviews: nothing applies until they accept it (memory in Separe is only what a person accepted). ' +
        'level user: a preference of the person you work for ("Answer in Slovak", "Short answers"); they accept it in Account › AI. level project (default), dataset or agent: a convention of this project you learned ("Product names are in bold"); needs content:write, and a project admin accepts it in Settings › AI › Instructions › Proposed. ' +
        'In the Studio assistant it stores nothing: the person sees a "Remember this?" card and saves it with a click; offer one when they state a lasting preference or convention. ' +
        'Propose only what the person said or confirmed, one rule per proposal, without personal data (email addresses, phone numbers are refused) and without links to outside sites (refused). reason: one sentence for the reviewer. A proposal expires after 30 days.',
      inputSchema: obj({
        level: { type: 'string', enum: ['user', 'project', 'dataset', 'agent'], description: 'user: for the person you act for; project (default), dataset, agent: for the project' },
        title: { type: 'string', maxLength: 80, description: 'A short name, e.g. "Answer in Slovak"' }, body: { type: 'string', maxLength: 2000, description: 'The instruction (Markdown), one or two sentences' },
        reason: { type: 'string', maxLength: 300, description: 'Why: what the person said or what you noticed' },
        dataset: str('level dataset: the dataset'), agent: str('level agent: the agent (custom agents propose for themselves only)'),
        activation: { type: 'string', enum: [...ACTIVATIONS], description: 'always (default), auto (with appliesTo types, fields or locales), on_request (with description); user preferences are always on' },
        description: { type: 'string', maxLength: 500, description: 'on_request: when the instruction helps' },
        appliesTo: { type: 'object', description: 'surfaces, and for auto: types, fields, locales', properties: { surfaces: { type: 'array', items: { type: 'string', enum: [...SURFACES] } }, types: { type: 'array', items: { type: 'string' } }, fields: { type: 'array', items: { type: 'string' } }, locales: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
        dryRun,
      }, ['title', 'body']),
      sensitiveArgs: ['body'],
      run: async (a, ctx, env) => {
        if (!env) return callApi(tc.app, tc.access.principal, { method: 'POST', path: `${P}/instructions/propose`, body: a })
        const { dryRun: dry, ...rest } = a
        // TES-770: in the Studio assistant nothing is stored: the person sees a "Remember this?" card and saves it with a
        // click (as their own preference, or as a project instruction when their role and the chat allow it).
        if (env.suggestMemory && dry !== true && env.dryRun !== true) {
          const card = env.suggestMemory({ title: String(rest.title ?? ''), body: String(rest.body ?? ''), reason: typeof rest.reason === 'string' ? rest.reason : undefined, level: rest.level === 'user' ? 'user' : 'project' })
          return new ToolOutput({ offered: true, saved: false, options: card.options, tainted: card.tainted },
            `Offered the person a "Remember this?" card for "${card.title}". Nothing is saved until they click it: do not say it is remembered. Mention the card in one short sentence.`)
        }
        // The assistant and custom agents: their run and agent go with the proposal.
        // A dry run of the agent (an eval case) only checks the proposal: it stores nothing (security review).
        const r = proposeInstruction(tc.app, ctx.access, rest, { surface: env.surface, runId: env.runId, agent: env.surface === 'agent_run' ? env.agent : null }, { dryRun: dry === true || env.dryRun === true })
        const i = r.instruction
        return new ToolOutput({ proposed: !r.dryRun, id: i.id, level: i.level, title: i.title, status: i.status, review: r.review, studioPath: i.level === 'user' ? '/admin/account/ai' : `/admin/p/${tc.project.id}/${ctx.ds.name}/settings/ai/instructions?status=pending` },
          `${r.dryRun ? 'Checked' : 'Proposed'} "${i.title}" (${i.level}): a person accepts it before it applies`)
      },
    },
    {
      name: 'add_ai_feedback', toolset: 'ai', title: 'Rate an AI answer', group: 'ai', perm: 'content:read', module: 'ai', annotations: { title: 'Rate an AI answer', ...ANN.update },
      description: 'Thumbs up or down, with an optional note, on an AI agent run (runId) or an assistant answer of your own conversation (messageId). One rating per answer and caller: a new one replaces it, rating null takes it back. Admins read the feedback (list_ai_feedback) and turn runs into eval cases.',
      inputSchema: obj({ runId: str('An agent run (ar_…) you may read'), messageId: str('An assistant answer of your own conversation'), rating: { type: ['string', 'null'], enum: ['up', 'down', null] }, comment: { type: 'string', maxLength: 1000, description: 'What was good or wrong' } }, ['rating']),
      run: (a) => callApi(tc.app, tc.access.principal, { method: 'POST', path: `${P}/feedback`, body: a }),
    },
    {
      name: 'list_ai_feedback', toolset: 'ai', untrustedOutput: true, title: 'AI feedback', group: 'ai', perm: 'admin', module: 'ai', annotations: { title: 'AI feedback', ...ANN.read },
      description: 'The ratings people and agents gave AI answers in this project, newest first: target (message:<id> or run:<id>), agent, rating, comment, who and when, with counts of up and down. One page of the newest 500: { feedback, counts, page, pageSize, total, pages }. Project admins.',
      inputSchema: obj({ rating: { type: 'string', enum: ['up', 'down'] }, agent: str('Only this agent (slug or id)'), ...pageProps('Ratings', 50, 500) }),
      run: async (a) => {
        // TES-715: page and pageSize over the route's newest 500.
        const r = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${P}/feedback`, query: Object.fromEntries(Object.entries({ rating: a.rating, agent: a.agent, limit: 500 }).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])) }) as { feedback: unknown[]; counts: unknown }
        const { items, ...pg } = pageOf(r.feedback, a, 50, 500)
        return { feedback: items, counts: r.counts, ...pg }
      },
    },
    {
      name: 'list_ai_eval_cases', toolset: 'ai', title: 'List eval cases', group: 'evals', perm: 'content:read', module: 'agents', annotations: { title: 'List eval cases', ...ANN.read },
      description: 'The eval cases of this project\'s custom agents and the assistant: each a task with checks of what the agent should (not) do. agent narrows them. Run them with run_ai_evals.',
      inputSchema: obj({ agent: str('A custom agent (slug or id), or assistant') }),
      run: (a) => callApi(tc.app, tc.access.principal, { method: 'GET', path: `${P}/evals/cases`, query: typeof a.agent === 'string' && a.agent ? { agent: a.agent } : undefined }),
    },
    {
      name: 'upsert_ai_eval_case', toolset: 'ai', title: 'Save an eval case', group: 'evals', perm: 'admin', module: 'agents', annotations: { title: 'Save an eval case', ...ANN.update },
      description: 'Create (no id) or change an eval case of a custom agent or of the assistant (agent: "assistant"; input.input.documentId opens a document for its turn): title, input { task, input?, dataset? } (the task as you would start a run) and checks. Prefer deterministic checks (tools called or not, no writes, the answer contains, matches or is JSON of a schema); judge { rubric } asks the model and runs only when run_ai_evals has judge: true. ' +
        'sourceRunId: the run it was made from. Project admins; dryRun: true checks it.',
      inputSchema: obj({ id: str('The case to change (omit to create)'), agent: str('The custom agent (slug or id) or assistant; required to create'), title: { type: 'string', maxLength: 120 },
        input: { type: 'object', additionalProperties: false, required: ['task'], properties: { task: { type: 'string', maxLength: 8000 }, input: { description: 'Structured input of the run' }, dataset: { type: 'string' } } },
        checks: { type: 'array', maxItems: 20, items: CHECK }, enabled: { type: 'boolean' }, sourceRunId: str('The run it was made from'), dryRun }),
      run: (a) => {
        const { id, ...body } = a
        return typeof id === 'string' && id ? callApi(tc.app, tc.access.principal, { method: 'PUT', path: `${P}/evals/cases/${enc(id)}`, body })
          : callApi(tc.app, tc.access.principal, { method: 'POST', path: `${P}/evals/cases`, body })
      },
    },
    {
      name: 'delete_ai_eval_case', toolset: 'ai', title: 'Delete an eval case', group: 'evals', perm: 'admin', module: 'agents', confirm: true, annotations: { title: 'Delete an eval case', ...ANN.destructive },
      description: 'Delete an eval case (the results of earlier eval runs keep its title). Needs confirm: true; dryRun: true shows it.',
      inputSchema: obj({ id: str('The case (aec_…)'), dryRun }, ['id']),
      run: (a) => callApi(tc.app, tc.access.principal, { method: 'DELETE', path: `${P}/evals/cases/${enc(String(a.id))}`, query: a.dryRun ? { dryRun: 'true' } : undefined }),
    },
    {
      name: 'run_ai_evals', toolset: 'ai', title: 'Run evals', group: 'evals', perm: 'admin', module: 'agents', confirm: true,
      annotations: { title: 'Run evals', ...ANN.write, openWorldHint: true },
      description: 'Run eval cases: a custom agent\'s case runs as a dry run on the real model (no content changes; it costs model calls, counted in the agent\'s runs per day and budget), an assistant case as a turn of the person starting it (proposals and held calls discarded); then its checks are evaluated. ' +
        'ALWAYS call it with dryRun: true first: that returns the estimate (runs, upToUsd from the agents\' per-run limits, typicalUsd from their recent runs, judge calls) and runs nothing. Then call it again with confirm: true; it answers at once with the eval run, which goes on in the background: get_ai_eval_run shows progress and results. ' +
        'cases: ids (default: every enabled case, or those of agent). judge: true also runs the judge checks (more model calls). compare { instructionId?, level?, dataset?, agent?, draft: { title, body, activation?, appliesTo?, … } } runs every case twice, with the saved instructions and with the edited one in place, and reports the pass rate of both (nothing is saved).',
      inputSchema: obj({ agent: str('Only the cases of this custom agent, or of assistant'), cases: { type: 'array', items: { type: 'string' }, maxItems: 25 }, judge: { type: 'boolean' },
        compare: { type: 'object', description: 'Compare the saved instructions with an edited one', properties: { instructionId: { type: 'string' }, level: { type: 'string', enum: ['project', 'dataset', 'agent'] }, dataset: { type: 'string' }, agent: { type: 'string' }, draft: { type: 'object' } }, additionalProperties: false },
        dryRun, confirm: { type: 'boolean', description: 'true after you checked the estimate' } }),
      run: (a) => callApi(tc.app, tc.access.principal, { method: 'POST', path: `${P}/evals/run`, body: a }),
    },
    {
      name: 'get_ai_eval_run', toolset: 'ai', untrustedOutput: true, title: 'Get an eval run', group: 'evals', perm: 'content:read', module: 'agents', annotations: { title: 'Get an eval run', ...ANN.read },
      description: 'One eval run, or (without id) the latest ones: status (running, succeeded, failed, cancelled), summary per variant (passed, failed, held, errors, passRate), and per case and variant the agent run (runId), status and every check with pass and detail, and the cost.',
      inputSchema: obj({ id: str('The eval run (aer_…); omit for the list') }),
      run: (a) => (typeof a.id === 'string' && a.id ? callApi(tc.app, tc.access.principal, { method: 'GET', path: `${P}/evals/runs/${enc(a.id)}` }) : callApi(tc.app, tc.access.principal, { method: 'GET', path: `${P}/evals/runs` })),
    },
  ]
})

// ------------------------------------------------------------------------------------------------ the person's own

/** The person a credential acts for (a personal agent token, an OAuth grant, an in-process call). */
function personOf(app: App, cred: McpCredential) {
  const forPerson = cred.kind === 'personal' || cred.kind === 'local' || (cred.kind === 'token' && !!cred.client)
  const user = forPerson && cred.user ? app.admin.userById(cred.user.id) : null
  if (!user || user.status !== 'active') {
    throw new SepareError(403, 'forbidden', 'This credential acts for no person, so it has no AI preferences', { hint: 'Use a personal agent token or an OAuth connection of the person, or open Account › AI in the Studio' })
  }
  return user
}

registerGlobalToolProvider(({ app, credential: cred }): GlobalTool[] => [
  {
    name: 'list_my_ai_preferences', toolset: 'ai', title: 'My AI preferences', group: 'ai', annotations: { title: 'My AI preferences', ...ANN.read },
    description: 'The AI preferences of the person this connection acts for (Account › AI in the Studio): instructions every AI they use follows ("Answer in Slovak"), and the proposals waiting for them. They are part of the instructions you get for this person. ' +
      'Only the person writes or accepts one; to suggest one, call propose_instruction with level user. Needs a personal agent token or an OAuth connection.',
    inputSchema: toolHelpers.obj({}),
    run: () => listPreferences(app, personOf(app, cred).id),
  },
  {
    name: 'delete_my_ai_preference', toolset: 'ai', title: 'Delete one of my AI preferences', group: 'ai', confirm: true, annotations: { title: 'Delete one of my AI preferences', ...ANN.destructive },
    description: 'Delete an AI preference (or reject a proposed one) of the person this connection acts for, when they ask. Needs confirm: true. Needs a personal agent token or an OAuth connection.',
    inputSchema: toolHelpers.obj({ id: { type: 'string', description: 'The preference (ins_…) from list_my_ai_preferences' } }, ['id']),
    policyFor: () => ({ group: 'settings', readOnly: false }),
    run: (a) => {
      const user = personOf(app, cred)
      const i = instructionStore(app).get(String(a.id))
      if (!i || i.level !== 'user' || i.scopeId !== user.id) throw new SepareError(404, 'ai_instruction_not_found', `Preference ${String(a.id)} not found`, { hint: 'list_my_ai_preferences lists them' })
      const principal = { kind: 'user' as const, user, agent: { kind: 'token' as const, via: 'mcp', label: cred.label, ...(cred.client ? { client: cred.client } : {}) } }
      return deleteInstruction(app, { actor: principal, principal }, { level: 'user', userId: user.id }, i.id)
    },
  },
])
