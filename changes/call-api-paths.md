Summary:
- Security: An AI agent could skip an approval in `call_api` with a percent-encoded path. Paths are read in one form for the approval and the call.

### Security

- **`call_api` paths.** A path with a needlessly encoded letter (`/data/mutat%65/…`) reached its route but not the agent policy, so a call that waits for a person (`content.publish` and other entries) ran at once. The path is decoded and encoded once, and the policy, the agent boundaries, the limits, the dry run and the call all use that form ([call_api](docs/reference/mcp-tools/call-api.md#limits)).
- **Ambiguous paths are refused** with `400 invalid_path` and a hint: an encoded slash, backslash or dot, an escape of an escape, a broken escape or a control character. Ids and names that need encoding work as before, encoded once.
