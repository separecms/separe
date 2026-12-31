## AI keys, email errors and derived tokens

Summary:
- Security: **AI provider keys** are pasted values only: an `env:` reference is refused, and no error or log shows a key.

### Changed
- **AI keys and header values** of the server and of organizations refuse environment references (`env:NAME`) with `422 invalid_llm_settings`. They were saved as the key itself, so every call failed ([Server AI › Security](docs/guides/ai/operations.md#security)).

### Fixed
- `PATCH` on the AI settings of the server or an organization with a body that is not valid JSON answers `400` instead of `200` with nothing changed.

### Security
- **AI errors:** a provider that repeats the key or a header value it was sent, and a stored key that cannot be sent, no longer put it into the connection test, the model list or the AI log.
