### Changed
- `PUT /llms/config` without a JSON body is `400 bad_request`. It saved an empty change and a history entry.

### Security
- Over HTTP too, an agent's change of `llms.txt`, a restore from its history and the install of a Google font wait for a person's approval. Dry runs run at once.
- Anonymous callers have a time budget per network for answers that are built, and `llms.txt` is built once per website and language.
