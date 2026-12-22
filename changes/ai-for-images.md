## AI for images

Summary:
- Breaking: **AI for images is part of Separe.** Alt text, titles, descriptions, tags and focal points work without the AI Assets plugin, for one image, a selection or every new upload. AI Assets generates and edits images; its three other MCP tools are gone.

### Upgrade notes
The upgrade moves the tag suggestions that wait for a review, and the setting for tagging new uploads, from the AI Assets plugin to **Settings › Media**. A project that did not tag uploads stays off.

- **AI Assets set up in `separe.config.*`** with `uploadTags`, `maxTags` or `maxAutoTagsPerDay`: remove these options and check **Settings › Media › AI tags for new images** in each project. The upgrade sees the options of a config file only through the tags of the last 14 days.
- **Tagging uploads** needs the built-in Actions agent on, and the uploader's `ai:use`, like every AI action.
- **MCP tools.** `ai_assets_describe_image`, `ai_assets_suggest_tags` and `ai_assets_suggest_hotspot` are gone. Use `run_agent_action` with `altText`, or `describeImage` with `paths`, then `update_assets`. A token or agent limited to the former tools needs these two; the upgrade does not add them.
- **HTTP.** The routes `missing-alt`, `describe`, `describe/missing`, `hotspot` and `tags` of `/plugins/ai-assets/` are gone. Use `POST /p/<project>/v1/agent/action` and the media library.
- The focal point needs a model that accepts images. The local method is gone.

### Added
- **AI for a selection**: **AI** in the selection bar of Media fills empty alt text (every language), titles, descriptions, tags and focal points, with progress and Stop.
- **AI tags for new images** in **Settings › Media** (`settings.media.aiTags`): off, suggest or add at once, with a number per image and a limit per day.
- **Suggested tags** on an image's page, a filter in the library, `suggested` in `list_assets` and the asset list, and `DELETE …/assets/:dataset/:assetId/suggested-tags`.
- **`describeImage`** also proposes `tags` and `hotspot`, chosen with `paths`.

### Removed
- The **AI assets** page of the Studio. Generating is in Media and in the image picker; the usage is in **Settings › AI**.
