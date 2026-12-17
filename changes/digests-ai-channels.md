Module: digests

Summary:
- Digests can open with an AI summary (off by default): 2 to 4 sentences per copy, one model call per distinct copy, within the project's AI budget, with a plain line instead when it cannot be written.
- A project digest can also go to notification channels and Google Chat spaces, rendered as a role you choose without private types or form submissions; only the Studio sets them.

### Added
- **AI summary of a digest** (`aiSummary: { enabled }`, project digests). Guide: [Digests: AI summary](../docs/guides/digests.md#ai-summary).
  - The model reads only the copy's own rendered sections, wrapped as data. Copies with the same sections share one summary in a run.
  - Governed like the release summary: the AI module, the project's use of the server's models, the budget checked against each call's estimate, and the AI log (feature `digest`, **Digest summary** in the Studio).
  - The built-in agent `digest` (**Digest summaries**, listed while the digests module is on) is its switch. Turned off, over the budget or on a model error, the copy carries one plain line instead.
  - Previews never call the model; a test and a real send do. A run records `aiCalls` and `aiUsd`, and each delivery its `summary` (`written` or the line).
- **Channel targets** (`targets`, `audienceRole`, project digests). Guide: [Digests: Channels](../docs/guides/digests.md#channels).
  - `{ "channel": "<notification channel id>" }` (the notifications module) or `{ "chat": "<chat connection id>", "space": "spaces/<id>" }` (the chat module), up to 10.
  - Rendered as the audience role (`viewer` by default, `contributor`, `editor` or `developer`), never with private types, private datasets or form submissions.
  - Channels get the notification message with the digest's Markdown (Discord and signed JSON carry it as `markdown`); a channel's delivery goes through that channel's send path and retries.
  - Each target is a delivery of the run (`target`, its error in the history); its period runs from its last sent copy.
  - `GET …/digest-sources` lists the project's channels, chat connections and audience roles (`targets`) and whether a summary can be written now (`aiSummary`). The preview has the channels' copy under `audience`.
- **Studio.** The digest editor has **Channels** (pick a channel or a chat space, **Channels see it as**), **Open with an AI summary**, and the preview **Channels get** with the Markdown. The history names channels and shows the summary's line; a run shows its AI summaries.
- **Migration** `100_digest_targets` adds `digest_deliveries.target`, `digest_deliveries.summary`, `digest_runs.ai_calls` and `digest_runs.ai_usd`.
- **Demo.** *Weekly editorial digest* also goes to the email channel *Editorial team inbox* as a viewer; its AI summary is off.

### Security
- **A digest's channels are Studio only** (agent boundary area `digest-targets`). Adding, changing or removing `targets` or `audienceRole`, their dry runs included, and deleting a digest that has targets answer `403 studio_only` to every agent: tokens, OAuth connections, AI agents and `call_api`. Other changes to the digest stay agent work, and `upsert_digest` does not take targets.
- An organization digest has no AI summary and no targets.
