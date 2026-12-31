---
updated: 2026-12-31
---

# Server AI: providers and models

Choose the server's LLM provider, its main model and fallbacks, a model per purpose, vision and transcription, prices for cost reporting, and prompt caching; test the connection and set it all over the API.

Where the setting comes from, setting it up in the Studio and what AI stores are on [Server AI](../ai.md).

**On this page**

- [Providers](#providers)
- [Models and fallbacks](#models-and-fallbacks)
- [A model per purpose](#a-model-per-purpose)
- [Images (vision)](#images-vision)
- [Costs](#costs)
- [Test connection](#test-connection)
- [Model lists](#model-lists)
- [Examples over the API](#examples-over-the-api)
- [Prompt caching](#prompt-caching)

## Providers

Each provider has an `id` (lowercase, for example `openrouter` or `local`), which the model list refers to.

- **Anthropic** (`kind: "anthropic"`):
  - API key: required.
  - `baseUrl`: optional, a gateway for the Messages API. Default `https://api.anthropic.com`.
  - `effort`: `low`, `medium` (default), `high`, `xhigh` or `max`.
  - Model default: `claude-sonnet-5-5`.
  - Accepts images: every Claude model.
  - Cost: from your prices.
- **OpenAI** (`kind: "openai"`):
  - API key: required.
  - `baseUrl`: optional. Default `https://api.openai.com/v1`.
  - Model: required, no default.
  - Accepts images: set it per model.
  - Cost: from your prices.
- **OpenRouter** (`kind: "openrouter"`):
  - API key: required.
  - `baseUrl`: optional. Default `https://openrouter.ai/api/v1`.
  - Model: required, no default.
  - Accepts images: from OpenRouter's model list.
  - Reasoning effort: an assistant persona's effort, and the lower one after a cut-off answer, go to models that reason by default and take that level, also from the list.
  - Cost: reported in every answer.
- **Ollama** (`kind: "ollama"`), models on your own computer or server ([Ollama](ollama.md)):
  - API key: optional.
  - `baseUrl`: optional. Default `http://localhost:11434/v1`.
  - Model: required, no default.
  - Accepts images: from the model.
  - Cost: none, unless you set a price.
- **Ollama Cloud** (`kind: "ollama-cloud"`):
  - API key: required.
  - Model: required, no default.
  - Accepts images: from the model.
  - Cost: from your prices.
- **Custom (OpenAI-compatible)** (`kind: "openai-compatible"`):
  - API key: optional. Local servers often need none.
  - `baseUrl`: required, the URL that ends in `/v1`.
  - `headers`: optional extra headers. The names go here, and the values are sealed like keys.
  - Model: required, no default.
  - Accepts images: set it per model.
  - Cost: from your prices.

**Anthropic** calls the Messages API with structured outputs. Use `claude-opus-5-5` for harder work, and `claude-haiku-5-5` for cheaper runs. The server-side refusal fallback is on for the models that support it.

**OpenAI** calls the Chat Completions API, with JSON schema output and `max_completion_tokens`. Current OpenAI models refuse `max_tokens`.

**OpenRouter** is OpenAI-compatible, and routes to hundreds of models with one key. Model ids name the vendor: `anthropic/claude-sonnet-5-5`, `openai/gpt-5.5`, `google/gemini-3-pro`. Its model list says which models take images and what they cost, and every answer reports what the call cost.

**Custom (OpenAI-compatible)** is any `/chat/completions` endpoint that supports JSON schema output (`response_format: { type: "json_schema" }`), such as a local model server or a gateway.

- **Extra headers** are for gateways that expect their own header, such as a gateway key or a tenant id. Their values are encrypted like keys.
- The server sets `Host`, `Content-Length`, `Content-Type` and `Connection` itself, so they cannot be added.

Common custom endpoints:

- **LM Studio:** base URL `http://localhost:1234/v1`, the model id LM Studio shows, no key.
- **vLLM:** base URL `http://vllm.internal:8000/v1`, the served model, and the server's key if it has one.
- **A gateway** (LiteLLM, Cloudflare AI Gateway, your proxy): the gateway's `/v1` URL, the id the gateway routes, its key, and extra headers if it needs them.

The Studio has presets for LM Studio and vLLM. Ollama is [a provider of its own](ollama.md).

- A local model needs JSON schema support for structured output. If the test call answers but the output is not JSON, the endpoint does not support it (`agent_output_invalid` in the result).
- For Separe in Docker, `localhost` is the container itself. Use the host's address.

**A key belongs to its endpoint.** When a provider's kind or base URL changes, and the request does not send its key (and header values) again, the saved ones are removed. So a key is never sent to a host it was not saved for.

## Models and fallbacks

`models` is an ordered list of up to 10 models, from up to 8 providers.

- The first entry is the **main model**. It answers every request.
- The others are **fallbacks**. When a call fails with a provider error, the next model is tried, then the next.

The next model is tried when a call:

- cannot reach the provider, waits too long, or gets a 5xx or another error (`agent_provider_unreachable`, `agent_provider_timeout`, `agent_provider_error`);
- is rate limited after the provider's own retries (`agent_provider_rate_limited`);
- has its key rejected, no credit left, or a model the provider does not know (`agent_provider_auth`, `agent_provider_no_credit`, `agent_provider_model_unknown`);
- returns unusable JSON, or is cut off (`agent_output_invalid`, `agent_output_truncated`).

A refusal of the model (`agent_refused`) is the answer: no other model is tried.

- When a fallback answered, the result names the provider and model that did. The audit log of AI actions and `ctx.llm` records them.
- When every model fails, the last error is returned, with the attempts in `details.attempts`.
- A fallback can be another model of the same provider (a cheaper one when the main model is rate limited), or another provider (OpenRouter when Anthropic is down).

Every AI feature uses this default chain, unless a purpose has a chain of its own ([A model per purpose](#a-model-per-purpose)). Fallbacks only step in on errors.

## A model per purpose

A purpose can have its own model, next to the default chain. Use it for a cheaper model for translation, or a stronger one for the assistant.

There are three purposes:

- **`assistant`**: the [AI assistant](../ai-assistant.md) in the Studio (the chat), and the runs of [custom agents](../custom-agents.md) without models of their own.
- **`translation`**: [translation jobs](../localization.md#jobs) with the AI provider (`llm`).
- **`transcription`**: [transcripts](../images-and-media/video-and-audio.md#transcripts) of audio and video ([Transcription](#transcription)).

Everything else uses the default chain: AI actions, AI steps in automations, and plugins that call `ctx.llm`.

The Studio sets one model per purpose. When it fails, the call fails: the default chain does not step in.

`purposes` is stored next to `models`. Over the API, each purpose is a chain like `models`: the main model first, then fallbacks of its own. Each entry names an existing provider. The Studio shows a longer chain with all its models, to reorder or remove.

```json
{
  "purposes": {
    "translation": [
      { "provider": "openrouter", "model": "google/gemini-3-flash" },
      { "provider": "anthropic", "model": "claude-sonnet-5-5" }
    ]
  }
}
```

Which chain answers a call, in this order:

1. **The project's own models**, when the project has a set ([Project models](projects.md#project-models)). A project's set is used for every purpose.
2. **The purpose's chain**, when Server admin › AI sets one.
3. **The default chain** (`models`).

Set one purpose's chain. The other purposes and the default chain keep their value:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "purposes": { "translation": [{ "provider": "openrouter", "model": "google/gemini-3-flash" }] },
    "verify": true
  }'
```

Go back to the default chain with `null`:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "purposes": { "translation": null } }'
```

- A purpose's list replaces that purpose's chain. At most 10 models.
- An unknown purpose, or an entry that names no existing provider, answers `422 invalid_llm_settings`. The hint lists the purposes.
- Removing a provider removes its entries from every purpose. A purpose left without entries uses the default chain again.
- `GET /v1/instance/ai` shows what each purpose uses in `effective.purposes`: `source` is `purpose` or `default`, and `chain` has the models.
- The [AI log](projects.md#the-ai-log) records the feature of each call (`assistant`, `translate`, `transcribe`), and the model that answered.

### Transcription

[Transcripts](../images-and-media/video-and-audio.md#transcripts) and [speaking to the assistant](../ai-assistant.md#speak-instead-of-typing) need a speech-to-text endpoint: `/audio/transcriptions` of OpenAI, OpenRouter or an OpenAI-compatible server. Chat models cannot transcribe, so this purpose works differently from the others.

- **Its own chain** names a connection and a transcription model, for example OpenAI `whisper-1` or `gpt-4o-transcribe`, OpenRouter `openai/whisper-1`, or the model of a Whisper server on your network (a custom connection). The model is used as you type it.

  ```json
  { "purposes": { "transcription": [{ "provider": "openai", "model": "whisper-1" }] } }
  ```

- **Without one**, the default chain (or the project's own models) is used: an OpenAI connection transcribes with `whisper-1`, an OpenRouter connection with `openai/whisper-1`, and a custom connection only when its model's name says so (`whisper`, `transcribe`).
- **Anthropic cannot transcribe.** A project whose models are all on it gets `409 transcription_unavailable`, with a hint to add another connection here.
- **Test connection** sends one second of silence to each model of the Transcription chain.
- **Costs** (OpenAI's list prices):
  - `whisper-1`: 0.006 USD a minute, from the duration it reports.
  - `gpt-4o-transcribe` and `gpt-4o-mini-transcribe`: by the tokens they report (audio input 6 and 3 USD, text input 2.50 and 1.25 USD, output 10 and 5 USD per million). Without token usage, 0.006 and 0.003 USD a minute of the file's header duration.
  - OpenRouter: what it reports for the call.
  - Any other model: counted at 0.006 USD a minute, marked `costEstimated` in the log. A model without a price is never free for the budget; that is the safe side for a self-hosted server too.
- **Budget check before sending:** the estimated cost of the whole file must fit what is left of the budget, or the call is refused with `402 ai_budget_exceeded`, the estimate in `details.estimatedCostUsd`, and nothing is sent.
- **Response formats:** Whisper models and most compatible servers answer with timed segments (`verbose_json`). OpenAI's `gpt-4o` transcribe models, and the models on OpenRouter that are not Whisper, return text only; Separe makes timed lines from its sentences, spread over the duration.

## Images (vision)

Alt text, AI focal points and other image features need a model that can see images. Each model has **Accepts images** (`vision`):

- **`null`** (Auto): as the provider says.
  - Every Claude model (Anthropic) accepts images.
  - For OpenRouter and Ollama, the provider says. It is checked when you save, and shown as `visionDetected`.
  - For OpenAI and custom endpoints, it is unknown.
- **`true`:** the model accepts images.
- **`false`:** text only.

A request with images goes only to models that accept them, in the list's order. First those known to (`true` or detected), then those with an unknown answer, never those marked text-only.

- When none is left, the call fails with `422 llm_vision_unavailable` and a hint.
- The Studio warns when no model is known to accept images.
- `GET /v1/instance/ai` reports it as `effective.canSeeImages` (`true`, `false` or `null`).
- Plugins read it as [`ctx.llm.canSeeImages`](../../reference/plugin-api/context.md#ctxllm).

## Costs

Every call is in the [AI log](projects.md#the-ai-log) with its cost when it is known: AI actions, saved actions, the assistant, AI translation, automation steps and plugins. **Settings › AI › Usage** (`GET /v1/projects/:pid/ai/usage`, MCP `get_ai_usage`) is the one usage view: totals against the period before, cost and tokens over time, and the breakdowns by model, feature, person or agent. Plugins that call `ctx.llm` show as *Plugin · <name>*, for example *Plugin · AI assets*. A plugin that calls another AI service reports it with `ctx.llm.record`, so AI Assets' generated images are in the same view with their cost, and the project's budget counts them ([Plugin API: ctx.llm](../../reference/plugin-api/context.md#ctxllm)).

The cost of a call comes from, in this order:

1. **The provider's report.** OpenRouter returns what each call cost (`usage.cost`, in USD).
2. **The price set on the model** in Server admin › AI: `priceInput` and `priceOutput`, in USD per million tokens.

Without either, the cost is unknown (`costUsd: null`). `effective.chain[].cost` in `GET /v1/instance/ai` says which source applies to each model: `provider`, `price`, `free` (a model on your own Ollama) or `null`.

## Test connection

- `PATCH /v1/instance/ai` with `verify: true` makes one tiny structured call **per model** before saving. With `dryRun: true` too, it saves nothing.
- `POST /v1/instance/ai/test` tests every model in effect.
- Both also test the chain of each [purpose](#a-model-per-purpose) that has one. Those results are under `purposes`, for example `purposes.translation.results`.

Each model is asked for a short greeting, so you see that it really answers. The call allows 1,024 output tokens, so a reasoning model has room to think first. A reply that still runs past that limit counts as answered, because the key and the model work:

```json
{
  "ok": true,
  "provider": "openrouter",
  "model": "anthropic/claude-sonnet-5-5",
  "ms": 812,
  "usage": { "inputTokens": 41, "outputTokens": 12, "costUsd": 0.000303 },
  "summary": "anthropic/claude-sonnet-5-5 answered in 812 ms. 1 of 1 fallback answered.",
  "results": [
    {
      "index": 0, "role": "main",
      "providerId": "openrouter", "provider": "openrouter", "model": "anthropic/claude-sonnet-5-5",
      "ok": true, "ms": 812, "answer": "Hello! I am Claude Sonnet 5.5.",
      "usage": { "inputTokens": 41, "outputTokens": 12, "costUsd": 0.000303 }
    },
    {
      "index": 1, "role": "fallback",
      "providerId": "local", "provider": "openai-compatible", "model": "llama3.3:70b",
      "ok": true, "ms": 1430, "answer": "Hi, I'm Llama 3.3."
    }
  ]
}
```

An Ollama model gets a second call and has `checks` in its result: tools, structured output and context in plain words ([What the test says](ollama.md#what-the-test-says)).

The first fields describe the main model. A failing model has `ok: false` and `error: { code, message, hint, response }`.

- **On `PATCH … verify: true`**, any failing model fails the request with `422 llm_test_failed`, and nothing is saved. That includes the models of a purpose (`details.purpose` names it).
  - `message` and `hint` describe the first failure.
  - `details.code` and `details.response` are its provider error and answer.
  - `details.results` has every model.
- **On `POST /v1/instance/ai/test`**, a failing **main** model (of the default chain, or of a purpose's chain) answers `422 llm_test_failed` the same way. Failing fallbacks only show `ok: false` in their result (and `ok: false` overall), because the server still works.

`details.code` is `agent_output_invalid` or one of the provider errors in [When the provider fails](operations.md#when-the-provider-fails). `details.response` is the provider's answer in one line, without keys and addresses.

## Model lists

`POST /v1/instance/ai/models` lists a provider's models. It costs nothing, and proves the key and the base URL. In the Studio it is **Check key**, and for agents MCP `list_ai_models`.

Send a saved provider's id, or a provider that is not saved yet, with its key.

Request:

```bash
curl -X POST "$SEPARE/v1/instance/ai/models" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "provider": { "kind": "openrouter" }, "secrets": { "apiKey": "sk-or-v1-…" } }'
```

Response (the first of 342 models):

```json
{
  "provider": "openrouter",
  "providerId": "openrouter",
  "baseUrl": "https://openrouter.ai/api/v1",
  "keyChecked": true,
  "ms": 240,
  "count": 342,
  "models": [
    {
      "id": "anthropic/claude-sonnet-5-5",
      "name": "Anthropic: Claude Sonnet 5.5",
      "vision": true,
      "priceInput": 3,
      "priceOutput": 15,
      "contextLength": 1000000,
      "structuredOutputs": true
    }
  ]
}
```

What the list has:

- **Anthropic:** `GET /v1/models`. Ids and names, with `vision: true` for every model.
- **OpenAI:** `GET /models`. Ids only, so set images and prices yourself.
- **OpenRouter:** `GET /key` checks the key, and `GET /models` gives ids, names, image input, prices per million tokens, context length, JSON schema support and the reasoning efforts (`efforts`) of a model that reasons by default.
- **Ollama, Ollama Cloud:** the models that can chat, with `tools`, images and context length. `note` says what is left out, and when a cloud account has no credit left.
- **Custom:** `GET /models` with the key and extra headers. Ids. LM Studio and vLLM have one.

What to know:

- A provider that refuses the key, or an endpoint without a list, answers `422 llm_models_unavailable`, with the provider's status in `details.status`.
- Many gateways have no list. Type the model id, and **Test connection** still checks it.
- Secrets left out are taken from the saved provider with the same id, kind and base URL.
- Lists are cached for ten minutes, a local Ollama's for 15 seconds.

## Examples over the API

A change sends the two lists, and the secrets per provider id. `providers` and `models` each replace their list. Secrets left out keep their saved value.

**Anthropic**, the main model only:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "providers": [{ "id": "anthropic", "kind": "anthropic", "effort": "medium" }],
    "models": [{ "provider": "anthropic", "model": "claude-sonnet-5-5" }],
    "secrets": { "anthropic": { "apiKey": "sk-ant-…" } },
    "verify": true
  }'
```

**OpenAI**, with prices for cost reporting:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "providers": [{ "id": "openai", "kind": "openai" }],
    "models": [
      { "provider": "openai", "model": "gpt-5.5", "vision": true, "priceInput": 2.5, "priceOutput": 10 }
    ],
    "secrets": { "openai": { "apiKey": "sk-proj-…" } },
    "verify": true
  }'
```

**OpenRouter**, with a second OpenRouter model as fallback:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "providers": [
      { "id": "openrouter", "kind": "openrouter" }
    ],
    "models": [
      { "provider": "openrouter", "model": "anthropic/claude-sonnet-5-5" },
      { "provider": "openrouter", "model": "google/gemini-3-pro" }
    ],
    "secrets": { "openrouter": { "apiKey": "sk-or-v1-…" } },
    "verify": true
  }'
```

**Ollama** and **Ollama Cloud**: [Set it over the API](ollama.md#set-it-over-the-api).

**LM Studio**, with no key and the model id LM Studio shows. Mark whether the model can see images.

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "providers": [{ "id": "local", "kind": "openai-compatible", "baseUrl": "http://localhost:1234/v1" }],
    "models": [{ "provider": "local", "model": "qwen/qwen3-8b", "vision": false }],
    "verify": true
  }'
```

**A gateway** with its own header, and Anthropic as fallback when the gateway is down:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "providers": [
      { "id": "gateway", "kind": "openai-compatible",
        "baseUrl": "https://llm.example.com/v1", "headers": ["X-Gateway-Key"] },
      { "id": "anthropic", "kind": "anthropic" }
    ],
    "models": [
      { "provider": "gateway", "model": "claude-sonnet-5-5", "vision": true },
      { "provider": "anthropic", "model": "claude-sonnet-5-5" }
    ],
    "secrets": {
      "gateway": { "apiKey": "gw-…", "headers": { "X-Gateway-Key": "…" } },
      "anthropic": { "apiKey": "sk-ant-…" }
    },
    "verify": true
  }'
```

`null` removes a secret. Removing a header name from `headers` removes its value too.

```json
{ "secrets": { "gateway": { "headers": { "X-Gateway-Key": null } } } }
```

What to know:

- The body has `providers`, `models`, `purposes` and `secrets`, plus `dryRun` and `verify`.
- Any other key answers `422 invalid_llm_settings`. The hint shows the shape above.
- A key goes in `secrets` under its provider id, never at the top level.
- `{ "providers": [] }` removes every provider and model, so nothing answers. `DELETE /v1/instance/ai` removes the saved setting too.

## Prompt caching

Providers bill a cached prompt prefix at a fraction of the price and answer it faster. Separe's compiler puts the stable part of every prompt first: Separe's rules, the locked and inherited instructions, the agent's own, the on-request catalog, and the content model. What changes per message (the open document, auto instructions, the date) goes into the newest message. You set nothing.

What each provider gets:

- **Anthropic**: a `cache_control` breakpoint after the last stable part of the system prompt, which caches the tool definitions with it, and up to three more on the newest messages (the end of the history, the newest tool result). Below the model's minimum length nothing is cached.
- **OpenAI**: caches a stable prefix on its own from 1,024 tokens. Separe sends `prompt_cache_key` with the project id, so requests of one project share their cache.
- **OpenRouter and OpenAI-compatible endpoints** (vLLM, Ollama, LM Studio, gateways): they cache a stable prefix on their own, or reuse it locally. Separe sends no extra parameter, because strict servers refuse unknown ones.

Cached tokens show as `tokens.cached` in the [AI log](projects.md#the-ai-log), as `cachedTokens` in the assistant's totals, and per agent in Settings › AI › Usage › By agent ([Cost and cache per agent](../ai-evals.md#cost-and-cache-per-agent)). A person's own preferences come after the cached part, so they never break the cache of others. A run's `prefixVersion`, and the [prompt preview](../ai-instructions.md#preview-the-prompt), change when something that breaks the cache changes: an instruction, the content model or the tools.

**Is the cache working?** Every model call of the assistant and of agent runs records its prefix version in the AI log (`details.prefixVersion`): a hash of the stable system prompt and the tool definitions it sent. **Settings › AI › Usage** shows, per agent:

- the cache-hit ratio: cached input tokens ÷ input tokens;
- the prefix versions of the period, newest first, each with its own ratio.

A drop in the ratio with a new prefix version means the stable part changed: an always-on instruction, the content model or a tool description. Providers that do not report cached tokens show 0%. The same numbers are in `GET /v1/projects/<project>/ai/usage` (`cacheHitRatio`, `byAgent`) and the MCP tool `get_ai_usage`.
