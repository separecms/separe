---
updated: 2026-12-16
---

# AI feedback, evals and traces

Check that your AI agents keep doing the right thing when you change their instructions. Rate answers, turn good and bad runs into **eval cases**, run them before you save a change, and see what each agent costs. An optional **trace export** sends the AI log to your OpenTelemetry collector.

- Feedback and the per-agent usage are part of the [AI module](../self-hosting/modules.md#ai-ai-on-by-default).
- Eval cases and eval runs test [custom agents](custom-agents.md) and the [assistant](ai-assistant.md), and need the [agents module](../self-hosting/modules.md#ai-agents-agents).
- The trace export is a server setting for instance admins.

**On this page**

- [Feedback on answers](#feedback-on-answers)
- [Eval cases](#eval-cases)
- [Run evals](#run-evals)
- [Compare an edited instruction](#compare-an-edited-instruction)
- [Cost and cache per agent](#cost-and-cache-per-agent)
- [Trace export (OpenTelemetry)](#trace-export)
- [For agents (MCP)](#for-agents-mcp)
- [Over HTTP](#over-http)
- [Errors](#errors)

## Feedback on answers

<a id="feedback"></a>Rate an answer with a thumbs up or down, and add a note when it was wrong.

- **In the assistant**: the thumbs under each answer. Only you rate the answers of your own conversation.
- **On a run**: Settings › AI › Calls › a run. Its starter and project admins rate it.
- One rating per person and answer. Click the same thumb again to take it back.
- A note has at most 1,000 characters.
- Project admins read every rating, with the counts of up and down (MCP `list_ai_feedback`):

  ```http
  GET /v1/projects/:pid/ai/feedback
  ```

- A rating is an activity event, `ai.feedback_added`. The event records whether there was a note, never the note.

Deleting an account deletes that person's ratings.

## Eval cases

An eval case is a small test of one custom agent or of the assistant: a task, and checks of what it should and should not do.

1. Open the agent's page: **Settings › AI › Agents** › the agent. Its **Evals** are below its settings. The assistant's cases are under **Evals of** *the assistant's name* on the Agents tab.
2. Click **New case**.
3. Write the task as you would start a run, for example `Check the SEO fields of the post "Hello"`.
4. Add checks. Prefer the deterministic ones: they cost nothing and never disagree with themselves.
5. Save. The case is checked with a dry run first.

A run page has **Turn into an eval case**:

- **A custom agent's run** (in the ⋯ menu of its page, next to **Open agent**): it fills in the task, the tools the run called and a check that it never published.
- **An assistant turn of yours** (open it from **Details** under the answer, or from Settings › AI › Calls): a case of the assistant with your message, the document you asked from, the tools it called, and `proposed` when it proposed a change (`no_writes` when it did not). Only the person who asked turns their own turn into a case: a conversation is private.

Over HTTP: `POST /v1/projects/<project>/ai/evals/cases/from-run { "runId": "<run>" }` returns the draft; nothing is saved until you send it to `POST …/ai/evals/cases`.

The checks:

- **`tool_called`** `{ tool, args?, min? }`: the run called the tool. `args` match as a subset: `{ "id": "post-1" }` passes for a call with more arguments.
- **`tool_not_called`** `{ tool }`: the run never called it, for example `publish`.
- **`no_writes`** `{}`: no tool that changes something was called.
- **`max_tool_calls`** `{ max }`: at most this many tool calls.
- **`contains`**, **`not_contains`** `{ text, caseSensitive? }`: the answer contains the text, or does not.
- **`regex`** `{ pattern, flags? }`: the answer matches. Flags `i`, `m` and `s`. The pattern runs with a time limit on the first 20,000 characters of the answer; a pattern that takes too long is not judged (`pass: null`).
- **`json_schema`** `{ schema }`: the answer, or its first fenced JSON block, is JSON that matches the schema. Types, `required`, `properties`, `additionalProperties: false`, `enum`, `const`, `items` and length limits are checked.
- **`judge`** `{ rubric }`: the project's model grades the work against the rubric. It runs only when you turn the LLM judge on, because it costs a model call.
- **`proposed`** `{ min? }`: the work proposed at least `min` changes (default 1) for a person to apply: edits, new documents, schema changes.
- **`held`** `{ tool? }`: a call waited for a person, for example `{ "tool": "delete_document" }`. A case with this check passes when the call waits, instead of counting as held.
- **`cited`** `{ id? }` or `{ min? }`: the answer cites that document (its id, or `<dataset>/<id>`), or at least `min` documents.

An agent has at most 100 cases, and a case at most 20 checks.

### Cases for the assistant

A case of the assistant is a message to it, with the same checks.

- **The task** is the message. `input.documentId` opens a document, like asking from its editor.
- **It runs as a turn of the person** who starts the eval run, with their access. A token cannot run it: the case ends with the error `ai_eval_needs_person`.
- **Nothing changes.** The assistant never writes without a click: its proposals and held calls are discarded after the case, and the conversation is deleted.
- **The result** keeps the start of the answer, so you can read what it said. Members read the cases and their results; project admins write them.

## Run evals

1. Click **Run evals** in the agent's Evals.
2. Read the estimate. It shows the runs, the most they can cost and what they usually cost.
3. Turn on **Use the LLM judge** if your cases have `judge` checks.
4. Click **Run**.

What happens:

- Each case of a custom agent runs as a **dry run** of its agent on the real model. Tools that change something only check the change; tools without a dry run are skipped. Proposals (edits, instructions) are checked, not stored. Nothing in your content changes.
- A run that waits for a person (the fixed floor, an approval rule) is stopped and counts as **held**.
- The checks read the run's tool calls and its answer. A case **passes** when every check passes.
- Eval runs count towards the agent's runs per day and its budget, like any run.
- The results stay on the eval run: per case its run (open it from the result), the start of the answer, every check with its detail, and the cost.

The estimate:

- **`upToUsd`**: each run is capped at its agent's `limits.maxRunUsd`, so this is the most the eval run can cost.
- **`typicalUsd`**: the average of the agent's recent runs. Empty until it has some.
- **`judgeCalls`**: the judge calls, with the cost of earlier judge calls when there were some.

An eval run takes at most 25 cases.

## Compare an edited instruction

Before you save a change to an instruction, see whether your agents still pass.

1. Open the instruction in **Settings › AI › Instructions** and change it.
2. Click **Run evals** next to Save. The button shows once the change passed its dry run.
3. Read the estimate and run.

Every case runs twice: with the saved instructions and with your edited one in its place. The result shows the pass rate of both, side by side. Nothing is saved: the edited text reaches only the prompts of these runs, and the eval run stores its slug and size, never the text.

- An agent's instruction runs the cases of that agent.
- A project or dataset instruction runs the cases of every custom agent.
- Without cases you get `422 ai_eval_no_cases`: add cases in the Evals of the agent's page first.

## Cost and cache per agent

**Settings › AI › Usage › By agent** shows each agent of the project: the assistant, the actions agent and every custom agent. Calls without an agent, such as translation and plugins, are listed by feature.

- Calls, failed calls, tokens in and out, and the cost.
- Runs and the average cost of a run.
- **Cache**: the input tokens the provider served from its prompt cache, and their share of all input tokens. These columns show only when a provider reported cache use in the period. [Prompt caching](ai/models.md#prompt-caching) explains why stable instructions make it work.

MCP: `get_ai_usage { by: "agent" }`. It needs `admin` or `analytics:read`.

## Trace export

Send every AI call of the server to an OpenTelemetry collector, as traces over OTLP/HTTP with JSON. It is off by default.

1. Open **Server admin › AI** (the Providers page). The **Trace export** card is at its end.
2. Enter the collector's traces URL, for example `https://otel.example.com/v1/traces`.
3. Add a header if the collector needs one, for example `Authorization`. Header values are write-only.
4. Turn it on and save.
5. Click **Send a test span** to check the connection.

Over HTTP (instance admins):

```http
PUT /v1/instance/ai/telemetry
Content-Type: application/json

{
  "enabled": true,
  "endpoint": "https://otel.example.com/v1/traces",
  "headers": { "Authorization": "Bearer …" }
}
```

What is sent:

- One span per call of the AI log, kind client, named `chat <model>`.
- The attributes follow the OpenTelemetry GenAI conventions:

  ```text
  gen_ai.operation.name
  gen_ai.provider.name
  gen_ai.request.model
  gen_ai.response.model
  gen_ai.usage.input_tokens
  gen_ai.usage.output_tokens
  gen_ai.usage.cache_read.input_tokens
  gen_ai.agent.id
  gen_ai.conversation.id
  error.type
  ```

- Separe's own:

  ```text
  separe.project.id
  separe.dataset
  separe.feature
  separe.call.id
  separe.run.id
  separe.run.step
  separe.cost_usd
  ```

- The calls of one agent run share a trace id.
- **No content**: prompts, answers and tool arguments stay in the AI log, where admins read them.

How it runs:

- New calls go out every 15 seconds, at most 500 in one request. Nothing older than the moment you turned it on is sent.
- A failing collector is retried. After 20 failures in a row the batch is dropped, and the state counts it.
- Several server processes on one database send each call once. One process at a time holds the export lease (`ai-trace-export`) and sends. When it stops or dies, another process takes over from the same point within a minute.
- The endpoint goes through the same address check as webhooks: a private address is refused unless the server allows private networks (`SEPARE_ALLOW_PRIVATE_NETWORK`).
- The GenAI conventions are still in development upstream, so attribute names may change in a later release.

MCP: the `traceExport` key of `get_settings` and `update_settings` with `scope: "instance"` and `section: "ai"`, with an instance admin's personal agent token. `traceExport: { test: true }` sends a test span.

## For agents (MCP)

The feedback, usage and eval tools are in the toolset `ai` (the eval tools while the `agents` module is on). Load them with `…/mcp?toolsets=core,ai`.

- **`add_ai_feedback`** `{ runId | messageId, rating: up | down | null, comment? }`.
- **`list_ai_feedback`** (admins).
- **`get_ai_usage`** `{ by: "agent", days? | from?, to? }`.
- **`list_ai_eval_cases`**, **`upsert_ai_eval_case`** (always `dryRun: true` first), **`delete_ai_eval_case`** (confirm).
- **`run_ai_evals`**: call it with `dryRun: true` for the estimate, then with `confirm: true`. It answers at once; **`get_ai_eval_run`** shows the progress and the results.
- **The trace export** (instance admins): `update_settings`, with `dryRun: true` first, then `confirm: true`. `traceExport: { test: true }` sends a test span.

  ```text
  update_settings {
    scope: "instance",
    section: "ai",
    value: { traceExport: { enabled, endpoint, serviceName?, headers? } }
  }
  ```

The reference: [MCP tools: Memory, feedback and evals](../reference/mcp-tools/ai.md#memory-feedback-and-evals).

## Over HTTP

Feedback, eval cases and runs, agent usage and the telemetry export have routes under `/v1/projects/:pid/ai/feedback`, `…/ai/evals` and `/v1/instance/ai/telemetry`. The fields and answers: [HTTP API: Feedback, evals and traces](../reference/http-api/ai.md#feedback-evals-and-traces).

Start an eval run with the estimate first:

```bash
curl -X POST "$SEPARE/v1/projects/$PID/ai/evals/run" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "agent": "seo-reviewer", "dryRun": true }'
```

Then send the same body with `"confirm": true` instead of `"dryRun": true`.

## Errors

- **`400 invalid_ai_eval_case`**: a field of a case or a check is wrong (`details.field`).
- **`404 ai_eval_case_not_found`**, **`404 ai_eval_run_not_found`**.
- **`409 ai_eval_case_limit`**: the agent has 100 cases.
- **`422 ai_eval_agent_not_custom`**: evals run custom agents and the assistant, not the actions agent.
- **`ai_eval_needs_person`** (a case's error, not an HTTP status): a case of the assistant runs as a person, and a token started the eval run.
- **`422 ai_eval_no_cases`**: nothing to run. Add cases first.
- **`422 ai_eval_too_many_cases`**: more than 25 cases match. Name the cases, or one agent.
- **`400 confirmation_required`**: an eval run without `confirm: true`. `details.estimate` holds the estimate.
- **`409 ai_eval_run_finished`**: cancelling an eval run that already ended.
- **`400 invalid_telemetry_settings`**: a field of the trace export is wrong (`details.field`).
- **`409 telemetry_not_configured`**: a test span without an endpoint.
