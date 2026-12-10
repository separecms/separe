Summary:
- Fixed: the OpenRouter model list loads fast (the public list, without the key), and a provider that stops answering mid-list is a clear error instead of a server error.

### Fixed

- **OpenRouter model list:** Server admin › AI and `separe-server doctor` load OpenRouter's public model list without the API key; `/key` alone proves the key. Asked with a key, OpenRouter filters the list for the account and can take half a minute, so the doctor's AI check failed with `aborted` while AI worked.
- **A model list cut off mid-answer** (a timeout or a dropped connection while the body is read) is `422 llm_models_unavailable` with a hint, like a provider that does not answer at all. It was `500 internal_error`.
