# Agent plugin sources

The slash commands of the Separe plugin for Claude Code, Cursor and Codex. `scripts/publish-skills.mjs` copies
`commands/*.md` into the [separe-skills](https://github.com/separecms/separe-skills) mirror together with the client
skills, the plugin manifests (`.claude-plugin/`, `.cursor-plugin/`, `.codex-plugin/`) and `.mcp.json`, which it
generates. `test/publish-skills.test.ts` checks the commands like the skills: only real `separe` commands, flags and
MCP tools. `<!-- skills -->` in a command is replaced with the list of the client skills at publish time.

Contributing: [CONTRIBUTING.md](../CONTRIBUTING.md#agent-skills).
