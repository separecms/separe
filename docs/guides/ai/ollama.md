---
updated: 2026-12-22
---

# Server AI: Ollama

Run Separe's AI on open models with [Ollama](https://ollama.com): on your own computer or server, or in Ollama's cloud.

**On this page**

- [Ollama on your own computer or server](#ollama-on-your-own-computer-or-server)
- [Ollama Cloud](#ollama-cloud)
- [What the test says](#what-the-test-says)
- [For an organization](#for-an-organization)
- [Set it over the API](#set-it-over-the-api)

## Ollama on your own computer or server

No key, no cost per call, and content stays on your network.

1. Install [Ollama](https://ollama.com/download) and download a model that calls tools ([the list](https://ollama.com/search?c=tools)).

   ```bash
   ollama pull qwen3:8b
   ```

2. Give it enough context. Ollama starts with 4,096 tokens on a computer with less than 24 GiB of video memory. The assistant and agents need 64,000. In the Ollama app, set **Context length** to 64k in the settings. Without the app, start the server with it:

   ```bash
   OLLAMA_CONTEXT_LENGTH=64000 ollama serve
   ```

3. In the Studio, open **Server admin › AI** and choose **Ollama**. The address is filled in and the downloaded models load.
4. Pick the main model and click **Test connection**.
5. Click **Save**.

**A larger context for one model only.** Make a model of your own from it, and choose that one in the Studio:

```bash
printf 'FROM qwen3:8b\nPARAMETER num_ctx 64000\n' > Modelfile
ollama create qwen3-8b-64k -f Modelfile
```

A larger context needs more memory. `ollama ps` shows the context a loaded model runs with.

**The address** is `http://localhost:11434/v1`. When Separe runs in Docker, `localhost` is the container:

- Use `http://host.docker.internal:11434/v1`. On Linux, [add that name first](../../self-hosting/local.md#ai-features-with-a-local-model).
- Let Ollama listen on more than loopback with `OLLAMA_HOST=0.0.0.0`, and keep port 11434 closed in your firewall.

An Ollama on another computer works the same with its address. When a proxy in front of it asks for a bearer key, enter it as the API key.

**Cloud models through your own Ollama.** After `ollama signin`, a model with `:cloud` at the end of its name (`gemma4:cloud`) runs in Ollama's cloud. Content leaves your network then.

## Ollama Cloud

Large open models without hardware of your own. You need an Ollama account and an API key.

1. Create a key on [ollama.com/settings/keys](https://ollama.com/settings/keys).
2. In the Studio, open **Server admin › AI** and choose **Ollama Cloud**.
3. Enter the key. The models load, and the key is checked for free.
4. Pick the main model, click **Test connection**, then **Save**.

What to know:

- **Credit.** A key can be right and still not answer: a model that needs credit answers `402` on an account without it. The model list says when the account has no credit left. Add some on [ollama.com/settings](https://ollama.com/settings).
- **Names.** Cloud names have no `:cloud` at the end here: `gemma4:31b`.
- **Context.** Cloud models run with their largest context. There is nothing to set.
- **Structured output.** Ollama's cloud does not enforce a JSON schema. Separe puts the schema into the prompt and checks the answer, so choose a capable model.
- **Prices.** Ollama does not report what a call cost. Enter the model's prices, so that usage and budgets count it.

## What the test says

**Test connection** makes two small calls per Ollama model and says three things about it:

- **Structured output**: whether the model returns the JSON that AI actions and translation need. A model that answers in plain text fails the test.
- **Tools**: whether it calls tools. Without them, AI actions and translation work, but the assistant and agents do not.
- **Context**: how many tokens it runs with. Below 64,000, Ollama cuts a long prompt off without an error, so the assistant forgets its rules. The test names the setting to change.

A missing tool call or a small context is a warning. You can still save.

What failures mean:

- **`402`, no credit**: the key works, the account has no credit for this model.
- **`400`, the model refuses to chat**: it is a decision model (such as `clef` or `nimble`) or an embedding model. The model list leaves those out.
- **Model not known**: it is not downloaded. Run `ollama pull` with its name.
- **Not reachable**: Ollama is not running, or the address is wrong for Docker.
- **Timeout**: the first call loads the model into memory. Test again.

## For an organization

**Organization settings › AI › Connections** offers the same two choices. **Ollama Cloud** works as above. An organization's **Ollama** needs a public address, unless the server [allows its private network](operations.md#security).

## Set it over the API

The kinds are `ollama` and `ollama-cloud`. The address may be left out.

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "providers": [{ "id": "ollama", "kind": "ollama" }],
    "models": [{ "provider": "ollama", "model": "qwen3:8b" }],
    "verify": true
  }'
```

For the cloud:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "providers": [{ "id": "ollama-cloud", "kind": "ollama-cloud" }],
    "models": [{ "provider": "ollama-cloud", "model": "gemma4:31b", "priceInput": 0.2, "priceOutput": 0.6 }],
    "secrets": { "ollama-cloud": { "apiKey": "…" } },
    "verify": true
  }'
```

Each result of an Ollama model has `checks`: `[{ id, status, message, fix? }]`, with `id` `structured`, `tools` or `context`, and `status` `ok`, `warn` or `unknown`.

A **Custom (OpenAI-compatible)** connection that points at Ollama works too, without these checks and with images and prices set by hand.
