### Changed

- AI Assets generates and edits images. Alt text, tags and focal points are the core's: the **AI** menu of an image's details, **AI** for the selected images in Media, and tags for new uploads in **Settings › Media** (TES-892).

### Removed

- The MCP tools `ai_assets_describe_image`, `ai_assets_suggest_tags` and `ai_assets_suggest_hotspot`. Use `run_agent_action` (`altText`, or `describeImage` with `paths`) and `update_assets`.
- The routes `missing-alt`, `describe`, `describe/missing`, `hotspot` and `tags`, the options `perLocaleAltText`, `uploadTags`, `maxTags` and `maxAutoTagsPerDay`, the **AI assets** page, and the local focal-point method (`saliency`).
