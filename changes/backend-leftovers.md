## AI keys, email errors and derived tokens

Summary:
- Added: **Revoke derived tokens.** Revoking an organization or personal agent token names the project tokens it created and can revoke them too.
- Security: **AI provider keys** are pasted values only: an `env:` reference is refused, and no error or log shows a key.
- Security: **The email log** never shows a transport's password or key. If a failed email in yours shows one, replace it at the provider.

### Added
- **Project tokens a token created:** **Revoke** for an organization token and a personal agent token lists them, with a checkbox to revoke them too. Over the API: `dryRun=true` and `derived=true` on `DELETE` ([Project tokens a token created](docs/guides/access-control/tokens.md#project-tokens-a-token-created)).

### Changed
- **AI keys and header values** of the server and of organizations refuse environment references (`env:NAME`) with `422 invalid_llm_settings`. They were saved as the key itself, so every call failed ([Server AI › Security](docs/guides/ai/operations.md#security)).

### Fixed
- **Reasoning effort through OpenRouter:** an agent's or the assistant's second try after a cut-off answer, and a persona's effort, now reach models that reason by default and take that effort. Only Anthropic connections had it ([Providers](docs/guides/ai/models.md#providers)).
- An email through an SMTP host that resolves to a private address fails at once with `email_host_blocked`; it was retried as `email_send_failed` ([Private networks](docs/self-hosting/email.md#private-networks-and-ssrf)).
- `PATCH` on the AI settings of the server or an organization with a body that is not valid JSON answers `400` instead of `200` with nothing changed.

### Security
- **AI errors:** a provider that repeats the key or a header value it was sent, and a stored key that cannot be sent, no longer put it into the connection test, the model list or the AI log.
- **Email errors:** a refused `AUTH LOGIN` put the SMTP password (as base64) into the email log and the server log, and a provider key stored with a line break appeared there on every send. Errors, transcripts and connection checks now hold no credential, also when the server repeats it. A key with a line break is `email_not_configured` and is not retried.
