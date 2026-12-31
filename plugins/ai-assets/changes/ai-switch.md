### Changed
- **Generating follows the project's AI switch and the Use AI permission,** as editing does: `403 ai_disabled` while the project's AI module is off, `403 ai_forbidden` without `ai:use` on a server with an LLM. The status says so in `generate`, and the Studio shows the reason ([Who may use it](https://separe.dev/docs/extending/ai-assets#who-may-use-it)).
