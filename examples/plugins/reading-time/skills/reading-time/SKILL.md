---
name: reading-time
description: Check how long a document is with the Reading time plugin (words and minutes, per field). Use when a person asks how long a text takes to read, or to keep a draft inside a length brief such as "800 to 1,200 words".
metadata:
  plugin: reading-time
  audience: server
---

# Reading time

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

1. Call `reading_time_count` with the document id. It reads the draft when there is one and returns `words`, `minutes` and `fields` (words per counted field).
2. To meet a length brief, edit the draft with the core document tools (dry run first), then call `reading_time_count` again.
3. A schema can warn about length with the validator `{ "plugin": "reading-time.length", "options": { "min": 300, "max": 2000 }, "level": "warning" }` on a text or rich text field.
4. A type with a `readingMinutes` number field gets it filled on every save, so GROQ can sort by it.
