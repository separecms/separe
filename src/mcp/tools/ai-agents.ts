// TES-551: the project's AI agents and their runs over MCP (M1: the built-in agents and the assistant's runs; M2: custom
// agents, background runs, approvals in Tasks, revert and the kill switches, the agents module). Every tool maps onto a
// route of src/server/routes/ai-agents.ts (in-process, as the caller), so the route decides who may do what. The tools
// are in the toolset "ai" (not the core set), and on the fixed floor for
// agents' own runs: an agent never manages agents or starts, cancels or reverts runs without a person.
import { ANN, registerToolProvider, type Tool, type ToolContext } from '../registry.ts'
import { AUTONOMY_LEVELS } from '../../ai/autonomy.ts'
import { RUN_SORTS, RUN_STATUSES, RUN_TRIGGERS } from '../../ai/runtime/store.ts'
import { AGENT_ROLES, LIMIT_RANGES } from '../../ai/custom-agents.ts'
import { BUDGET_PERIODS } from '../../ai/budget.ts'
import { apiTool, enc, str, bool, strs, pagingProps, pagingQuery } from './_api.ts'
import { CONVERSATION_SORTS } from '../../ai/assistant/store.ts' // TES-539
import { assertCan } from '../../auth/permissions.ts'
import { callApi } from '../dispatch.ts'
import { instanceAs, organizationAs } from './_scope.ts'

/** TES-627: a conversation id (conv_…) in list_ai_runs { id }. */
const isConversation = (id: unknown) => typeof id === 'string' && id.startsWith('conv_')
/** The assistant's conversations are an audit view: project admins only over MCP (the routes also let owners read their own). */
const auditor = (tc: ToolContext) => { assertCan(tc.access, 'admin') }

const agentFields = {
  name: str('1 to 60 characters', { maxLength: 60 }), description: str('What the agent does, at most 500 characters', { maxLength: 500 }), enabled: bool('false turns it off (its runs stop before their next step)'),
  slug: str('Custom agents, new only: 2 to 40 lowercase letters, digits and dashes (default from the name)'),
  role: str('Custom agents: the role of its own credential (viewer reads; contributor drafts and uploads; editor also publishes). Never above your own access', { enum: [...AGENT_ROLES] }),
  instructions: str('Custom agents: its job and how to do it (an always-on agent-level instruction, at most 8,000 characters)', { maxLength: 8000 }),
  tools: { type: 'object', description: 'Custom agents: { toolsets: ["core", "<toolset>", "<plugin>"], allow?: [tool names], deny?: [tool names] } (get_project_context names the toolsets; an unknown one answers 422 unknown_toolset); its call_api reads every route and writes only in the policy groups of these tools', properties: { toolsets: strs('Toolsets'), allow: strs('Extra tools'), deny: strs('Tools it never gets') }, additionalProperties: false },
  scope: { type: 'object', description: 'Custom agents: { datasets?: [names] (null = all), types?: { read?: [types or "*"], write?: [types] } }: its credential\'s scope', properties: { datasets: { type: ['array', 'null'], items: { type: 'string' } }, types: { type: 'object' } }, additionalProperties: false },
  autonomy: str('Custom agents: suggest (proposals), approve (drafts; requireApproval waits in Tasks; the default) or auto (role editor only). The fixed floor always waits for a person', { enum: [...AUTONOMY_LEVELS] }),
  requireApproval: strs('Custom agents: tools or policy groups that wait for a person (default ["content.publish", "admin", "media"])'),
  budget: { type: ['object', 'null'], description: `Custom agents: its own budget inside the project's: { limitUsd, period: ${BUDGET_PERIODS.join(' | ')} } or null`, properties: { limitUsd: { type: 'number' }, period: { type: 'string', enum: [...BUDGET_PERIODS] } } },
  limits: { type: 'object', description: `Custom agents: per-run limits, on by default (${Object.entries(LIMIT_RANGES).map(([k, [a, b]]) => `${k} ${a}–${b}`).join(', ')})` },
  models: { type: ['array', 'null'], description: 'Custom agents, instance admins only: its own models ([{ provider, model }]); null = the project\'s', items: { type: 'object' } },
  // TES-773
  trust: { type: ['object', 'null'], description: 'Custom agents: how it acts per action: { "<tool or policy group>": "propose" | "notify" | "silent" } (propose: a proposal; notify: it acts and tells the starter; silent: it acts). The most specific entry wins; the fixed floor and requireApproval still hold first; null clears it', additionalProperties: { type: 'string', enum: ['propose', 'notify', 'silent'] } },
  quietHours: { type: ['object', 'null'], description: 'Custom agents: { from: "HH:MM", to: "HH:MM", timezone } (from after to spans midnight): runs started by automations, schedules and standing goals in these hours wait until "to"; runs a person starts run at once. null: none', properties: { from: { type: 'string' }, to: { type: 'string' }, timezone: { type: 'string' } } },
  dryRun: bool('Check and return the result without saving'),
}

registerToolProvider((tc: ToolContext): Tool[] => {
  const pid = tc.project.id
  /**
   * 0.121: an API tool whose instance and organization calls run as the credential's instance or organization principal
   * (those routes refuse the caller's project access).
   */
  const scopedTool = (d: Parameters<typeof apiTool>[1], level: (a: any) => 'instance' | 'organization' | null): Tool => {
    const t = apiTool(tc, d)
    const env = { app: tc.app, project: tc.project, access: tc.access, credential: tc.credential }
    return { ...t, run: async (a, ...rest) => {
      const lv = level(a)
      if (!lv) return t.run(a, ...rest)
      return callApi(tc.app, lv === 'instance' ? instanceAs(env) : organizationAs(env), d.call(a, pid))
    } }
  }
  // The agents module requires the AI module (src/modules.ts enforces `requires`): while AI is off, no tool of either is offered.
  return [
    apiTool(tc, {
      // 0.121: one read tool for the list and one agent.
      name: 'list_ai_agents', toolset: 'ai', title: 'List AI agents', group: 'ai', module: 'ai', perm: 'content:read', ann: 'read',
      description: 'The project\'s AI agents: the built-in assistant (the Studio assistant) and actions (AI actions and saved actions), and with the agents module its custom agents (their role, tools, autonomy, budget, limits, owner and whether they are on or paused). ' +
        'paused names a kill switch that stops every agent run (instance, organization or project). Their instructions are level agent (list_ai_instructions with agent). ' +
        'agent (an id or slug): that one agent; a custom agent comes with its instructions, spend (spentUsd, reservedUsd, remainingUsd, resetsAt of its budget period) and toolList (offered, max, leftOut: tools its toolsets add beyond the cap), and activity (7 days of runs, successRate, costUsd, recent runs with report.line).',
      props: { agent: str('One agent (id or slug)'), templates: bool('Instead: the agent templates (admins), with params') },
      call: (a) => ({ method: 'GET', path: a.templates ? `/v1/projects/${pid}/ai/agent-templates` : a.agent ? `/v1/projects/${pid}/ai/agents/${enc(a.agent)}` : `/v1/projects/${pid}/ai/agents` }),
    }),
    apiTool(tc, {
      name: 'upsert_ai_agent', toolset: 'ai', title: 'Create or change an AI agent', group: 'admin.agents', module: 'ai', perm: 'admin', ann: 'update',
      description: 'Create a custom agent (the agents module; leave agent out and send name, role, instructions, tools …) or change one (agent: its id or slug). Built-in agents change name, description and enabled. ' +
        'A custom agent acts with its own credential: its role (viewer, contributor, editor) and scope, which must stay within your own access (403 ai_agent_exceeds_owner); you become its owner when you set its role, scope or autonomy or turn it on, and it stops when you lose that access. ' +
        'autonomy auto needs role editor (422 ai_autonomy_not_allowed). New agents start off, with autonomy approve, a budget of 5 USD a day and per-run limits. An agent\'s own credential cannot call this (403 self_modification). Always dryRun first. ' +
        'enabled is the kill switch of one agent ({ agent, enabled: false }): the assistant off answers 403 ai_assistant_disabled in the Studio (instance admins keep it); the actions agent off makes AI actions and saved actions answer 403 ai_agent_disabled; ' +
        'a custom agent off ends its queued and waiting runs now and stops a working run before its next step. Turning a custom agent on makes you its owner. Every custom agent at once: set_ai_agents_paused. ' +
        'template (new; list_ai_agents { templates: true }) with params, slug, name, enabled: from a template.',
      props: { agent: str('The agent to change (id or slug); leave out to create a custom agent'), template: str('Template id'), params: { type: 'object', description: 'Its params' }, ...agentFields },
      call: (a) => {
        const { agent, template, params, ...body } = a
        if (template && !agent) {
          const pick = Object.fromEntries(['slug', 'name', 'enabled', 'dryRun'].filter((k) => body[k] !== undefined).map((k) => [k, body[k]]))
          return { method: 'POST', path: `/v1/projects/${pid}/ai/agents/from-template`, body: { template, ...(params ? { params } : {}), ...pick } }
        }
        return agent ? { method: 'PUT', path: `/v1/projects/${pid}/ai/agents/${enc(agent)}`, body } : { method: 'POST', path: `/v1/projects/${pid}/ai/agents`, body }
      },
    }),
    apiTool(tc, {
      name: 'delete_ai_agent', toolset: 'ai', title: 'Delete an AI agent', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'destructive', confirm: true,
      description: 'Delete a custom agent: its credential and instructions go with it, its active runs are cancelled, its finished runs stay readable. Built-in agents are turned off instead (409 ai_agent_builtin). dryRun: true shows what would go.',
      props: { agent: str('The agent id or slug'), dryRun: bool('Show what would be deleted') }, required: ['agent'],
      call: (a) => ({ method: 'DELETE', path: `/v1/projects/${pid}/ai/agents/${enc(a.agent)}`, query: { dryRun: a.dryRun ? 'true' : undefined } }),
    }),
    scopedTool({
      name: 'set_ai_agents_paused', toolset: 'ai', title: 'Pause or resume AI agents', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'update',
      description: 'A kill switch for every custom agent below a level: scope project (default; project admins), organization (its administrators) or instance (instance admins). Paused: queued and waiting runs end now, working runs stop before their next step, and no run starts (403 ai_agents_paused). ' +
        'The assistant and AI actions are not affected (they follow the AI switch). Recorded in the activity log.',
      props: { scope: str('project (default), organization or instance', { enum: ['project', 'organization', 'instance'] }), paused: bool('true pauses, false resumes') }, required: ['paused'],
      call: (a) => ({ method: 'PUT', path: a.scope === 'instance' ? '/v1/instance/ai/agents/pause' : a.scope === 'organization' ? `/v1/organizations/${enc(tc.project.organizationId ?? '-')}/ai/agents/pause` : `/v1/projects/${pid}/ai/agents/pause`, body: { paused: a.paused } }),
    }, (a) => (a.scope === 'instance' ? 'instance' : a.scope === 'organization' ? 'organization' : null)),
    scopedTool({
      // TES-627: an assistant conversation is a series of the assistant's runs, so the conversations are a kind of this list.
      // 0.121: id reads one run or conversation.
      name: 'list_ai_runs', toolset: 'ai', untrustedOutput: true, title: 'List AI runs', group: 'ai.runs', module: 'ai', perm: 'content:read', ann: 'read',
      description: 'AI runs, newest first: your own, or every run of the project for project admins. Each assistant turn is a run; custom agents run in the background (kind background). ' +
        'Filters: agent (id or slug), status, trigger (studio, mcp, api, automation, schedule), kind (background or assistant), thread (the runs of one conversation), parent (the runs a run delegated to), tree (a top-level run and every run below it), q (words), from/to (start); sort time (default) or cost, order asc or desc. Each run has its status, waiting (a held call, or child_run: a run it delegated to), parentRunId, rootRunId, depth, steps, tokens, cost, reserved budget and writes. ' +
        'kind "conversation": the Studio assistant\'s conversations instead (audit, project admins; paged, newest activity first); filters user, model, from/to (last active), q; instance: true for every project (instance admins); mine: true your own instead. ' +
        'id: one run in full: its report (outcome, line; changed, waiting, failed), its steps (model calls with their AI log callId and costUsd, tool calls with argument and result summaries, target (a document by its title, its id in targetId), read, childRunId; held calls of a background run are Tasks ids aicall:<id>; those of an assistant turn wait on their card in its conversation, as waiting items with conversationId), its result, the documents it wrote, the runs it delegated to (children) and its tree (rootRunId, depth, treeCostUsd); ' +
        'a conversation id (conv_…) returns that conversation read-only (project admins): messages, tool steps, proposals, citations, tokens, cost. Reading another person\'s run or conversation is recorded.',
      props: {
        id: str('One run (run_…) or conversation (conv_…)'),
        agent: str('An agent id or slug'), status: { type: 'string', enum: [...RUN_STATUSES] }, trigger: { type: 'string', enum: [...RUN_TRIGGERS] },
        kind: str('background or assistant (runs), or conversation (the assistant\'s conversations)', { enum: ['background', 'assistant', 'conversation'] }), thread: str('A conversation id: its runs'),
        parent: str('A run id: the runs it delegated to'), tree: str('A top-level run id: it and every run below it'),
        document: str('A document id: the runs handed it (start_ai_run documents)'), active: bool('Only queued, running or waiting runs'), report: bool('Add report lines'),
        instance: bool('Conversations of every project (instance admins)'), mine: bool('Only your own'), projectId: str('With instance: only this project'), user: str('A user id'),
        model: str('The last model'), from: str('From, ISO 8601'), to: str('Until, ISO 8601'),
        ...pagingProps(CONVERSATION_SORTS, 20, 200),
        q: str('Words (runs: id, task, error; conversations: title, messages)'),
        sort: str('Runs: time (default, newest first) or cost. Conversations: updated (default), created, messages, tokens or cost', { enum: [...new Set([...RUN_SORTS, ...CONVERSATION_SORTS])] }),
      },
      policyFor: (a) => (!a.mine && (a.kind === 'conversation' || isConversation(a.id)) ? { group: 'admin.audit', readOnly: true } : undefined),
      call: (a) => {
        if (a.id) {
          if (!isConversation(a.id)) return { method: 'GET', path: `/v1/projects/${pid}/ai/runs/${enc(a.id)}` }
          if (a.mine) return { method: 'GET', path: `/p/${pid}/v1/ai/assistant/conversations/${enc(a.id)}` } // TES-770: the route answers 404 for another person's
          auditor(tc)
          return { method: 'GET', path: a.instance ? `/v1/instance/ai/conversations/${enc(a.id)}` : `/p/${pid}/v1/ai/assistant/conversations/${enc(a.id)}` }
        }
        if (a.kind !== 'conversation') return { method: 'GET', path: `/v1/projects/${pid}/ai/runs`, query: { agent: a.agent, status: a.status, trigger: a.trigger, kind: a.kind, thread: a.thread, parent: a.parent, tree: a.tree, document: a.document, active: a.active ? '1' : undefined, report: a.report ? '1' : undefined, q: a.q, from: a.from, to: a.to, sort: a.sort, order: a.order } }
        const query = { user: a.user, model: a.model, from: a.from, to: a.to, q: a.q, ...pagingQuery(a), pageSize: a.pageSize ?? 20 }
        // TES-770: a person's own conversations (their personal or OAuth connection); a token without a person gets 403.
        if (a.mine) return { method: 'GET', path: `/p/${pid}/v1/ai/assistant/conversations`, query: { ...query, user: undefined } }
        auditor(tc)
        return a.instance ? { method: 'GET', path: '/v1/instance/ai/conversations', query: { ...query, project: a.projectId } }
          : { method: 'GET', path: `/p/${pid}/v1/ai/assistant/conversations`, query: { ...query, all: '1' } }
      },
    }, (a) => (a.instance && !a.mine && (a.id ? isConversation(a.id) : a.kind === 'conversation') ? 'instance' : null)),
    // TES-815: the Studio assistant over MCP, for a person's own connection: the same turn, one JSON answer.
    apiTool(tc, {
      name: 'ask_assistant', toolset: 'ai', title: 'Ask the project\'s AI assistant', group: 'ai.runs', module: 'ai', perm: 'content:read', ann: { ...ANN.write, openWorldHint: true },
      description: 'One chat turn with the Studio assistant, as yourself (a personal or OAuth connection; project tokens 403). It is in your conversations (list_ai_runs { kind: "conversation", mine: true }); conversationId continues one. ' +
        'run: a run to ask about. attachments: media asset ids (max 4) with the upload\'s checks; private files are never sent. ' +
        'Returns answer, citations, proposals, waiting (calls that wait for your click in the Studio), title, usage, error. Spends the AI budget.',
      props: { message: str('At most 8,000 characters', { maxLength: 8000 }), conversationId: str('conv_… of yours'), documentId: str('The open document'), dataset: str('Default: the project default'),
        run: { type: 'object', properties: { kind: { type: 'string', enum: ['agent', 'automation'] }, id: { type: 'string' } }, required: ['kind', 'id'] },
        attachments: strs('Media asset ids'), persona: str('Persona id') },
      required: ['message'],
      call: (a) => ({ method: 'POST', path: `/p/${pid}/v1/ai/assistant/${enc(a.dataset || tc.project.settings.defaultDataset)}`, query: { format: 'json' },
        body: { message: a.message, conversationId: a.conversationId, documentId: a.documentId, run: a.run, persona: a.persona, assets: a.attachments } }),
    }),
    apiTool(tc, {
      name: 'start_ai_run', toolset: 'ai', title: 'Start an AI agent run', group: 'ai.runs', module: 'agents', perm: 'content:read', ann: 'write',
      description: 'Start a background run of a custom agent: it works on task (and input, wrapped as data) in dataset with its own credential, its tools, autonomy and limits, and returns at once (status queued); follow it with list_ai_runs { id }. ' +
        'You need ai:use, and the agent must not be able to do more than you (403 ai_agent_exceeds_starter). The run reserves its budget (budgetUsd, at most the agent\'s limits.maxRunUsd) inside the agent\'s budget (402 ai_budget_exceeded, details.scope agent) and counts toward its runs per day (429 ai_run_limit). ' +
        'Calls that wait for a person show in Tasks (kind ai_call). dryRun: true runs the model but every change is only checked (it still costs model calls). An agent\'s own credential cannot start runs. ' +
        'documents hands it documents of the dataset as context (ids; you must be able to read each, 404 document_not_found otherwise): its task names them and it reads them with its own access; list_ai_runs { document, active: true } finds the runs working on one.',
      props: { agent: str('The custom agent (id or slug)'), task: str('What to do, 1 to 8,000 characters', { maxLength: 8000 }), input: { type: 'object', description: 'Data for the task (JSON, at most 64 KB; the model sees it as data)' },
        documents: { type: 'array', items: { type: 'string' }, maxItems: 50, description: 'Documents to work on (ids in the dataset, at most 50): the run gets them as context' },
        dataset: str('Dataset (default: the project default)'), budgetUsd: { type: 'number', description: 'At most this much for this run (USD)' }, dryRun: bool('Only check changes; nothing is saved') },
      required: ['agent', 'task'],
      call: (a) => ({ method: 'POST', path: `/v1/projects/${pid}/ai/runs`, body: a }),
    }),
    apiTool(tc, {
      name: 'cancel_ai_run', toolset: 'ai', title: 'Cancel an AI agent run', group: 'ai.runs', module: 'agents', perm: 'content:read', ann: 'update',
      description: 'Cancel a background run (yours, or any for project admins): a queued or waiting run ends now, a working run stops before its next step. Its held calls are cancelled. What it already wrote stays (revert_ai_run undoes it).',
      props: { id: str('The run id') }, required: ['id'],
      call: (a) => ({ method: 'POST', path: `/v1/projects/${pid}/ai/runs/${enc(a.id)}/cancel` }),
    }),
    // TES-844: pause, resume and take over a run (one tool: the three routes share the run and its rules).
    apiTool(tc, {
      name: 'update_ai_run', toolset: 'ai', title: 'Pause, resume or take over an AI agent run', group: 'ai.runs', module: 'agents', perm: 'content:read', ann: 'update',
      description: 'Yours, or any for project admins. pause: it waits (a working run after its current step) with its state and budget; approvals do not wake it. resume: it goes on. take_over (content:write): it ends (ai_run_taken_over); result.handover lists the drafts, proposals in Tasks and next calls (held, planned) now yours.',
      props: { id: str('The run id'), action: str('What to do', { enum: ['pause', 'resume', 'take_over'] }) }, required: ['id', 'action'],
      call: (a) => ({ method: 'POST', path: `/v1/projects/${pid}/ai/runs/${enc(a.id)}/${a.action === 'take_over' ? 'take-over' : a.action === 'resume' ? 'resume' : 'pause'}` }),
    }),
    apiTool(tc, {
      name: 'revert_ai_run', toolset: 'ai', title: 'Undo an AI agent run', group: 'ai.runs', module: 'agents', perm: 'content:write', ann: 'destructive', confirm: true,
      description: 'Undo what a finished background run wrote: each document goes back to its state before the run, through the write pipeline as you (your permissions; a revert is a revision of its own). ' +
        'Only documents the run wrote; one a person changed after the run is a conflict and stays; a published document only with published: true; files are not reverted. The run must have ended (409 ai_run_conflict: cancel it first). ' +
        'step: only that step (its seq in list_ai_runs { id }; steps that wrote have `wrote`): its documents go back to their state before it while still as it left them. ' +
        'ALWAYS call with dryRun: true first and show the plan (restore, delete, conflict, needs_confirm, skipped per document).',
      props: { id: str('The run id'), step: { type: 'integer', minimum: 1, description: 'Only this step (seq)' }, published: bool('Also put published documents back (they are live: the website changes)'), dryRun: bool('Show the plan; change nothing') }, required: ['id'],
      call: (a) => ({ method: 'POST', path: `/v1/projects/${pid}/ai/runs/${enc(a.id)}/revert`, body: { dryRun: a.dryRun === true, confirm: a.published === true, ...(a.step !== undefined ? { step: a.step } : {}) } }),
    }),
    apiTool(tc, {
      // TES-772
      name: 'replay_ai_run', toolset: 'ai', title: 'Replay an AI agent run', group: 'ai.runs', module: 'agents', perm: 'content:read', ann: 'write',
      description: 'Run a finished run again as a new run linked to it (same agent, task, input, documents): to compare another model or other instructions. ' +
        'mode dry_run (default: changes are only checked), proposals (every change waits in Tasks) or live. model: a key from options; instructions: the agent\'s instructions for this replay only. ' +
        'options: true returns the modes, models and current instructions instead. Spends the agent\'s budget like any run.',
      props: { id: str('The run id'), options: bool('Only list the choices'), mode: str('dry_run (default), proposals or live', { enum: ['dry_run', 'proposals', 'live'] }),
        model: str('"<connection>/<model>" from options'), instructions: str('At most 8,000 characters', { maxLength: 8000 }), budgetUsd: { type: 'number', description: 'At most this much (USD)' } },
      required: ['id'],
      call: (a) => {
        const { id, options, ...body } = a
        return options ? { method: 'GET', path: `/v1/projects/${pid}/ai/runs/${enc(id)}/replay` } : { method: 'POST', path: `/v1/projects/${pid}/ai/runs/${enc(id)}/replay`, body }
      },
    }),
  ]
})
