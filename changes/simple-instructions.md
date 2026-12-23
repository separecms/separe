## Simple AI instructions, and AI that writes like a person

Summary:
- **AI writes like a person**: a built-in instruction, on in every project, keeps empty phrases and invented details out of what AI writes, in any language. Switch it off for the server, an organization or a project.
- **A new instruction asks for three things**: what AI should do, where, and always or only for some content. A gallery of eight ready-made instructions gives you a start.

### Added
- **Write like a person** ([guide](docs/guides/ai-instructions.md#write-like-a-person)): about 340 tokens in every call that writes for a site. Your instructions, personas and field descriptions come after it and win. `PATCH …/ai/instructions/built-in` switches it; the lists have `builtIn`. New error: `409 switched_off_above`.
- **Ready-made instructions**: tone of voice, plain language, SEO basics, product texts, news and press, translation, accessibility and alt texts, legal caution. `GET …/ai/instructions/templates`, and `list_ai_instructions { templates: true }` over MCP.

### Changed
- **The instruction editor** keeps AI features, personas, replacing, expiry, the lock and the short name under **Advanced**, which is open when an instruction uses one of them.
- **The instruction lists** show the title, the first sentence and where an instruction applies. The version and the last use are in its panel. The budget shows from 70% on.
- The **Effective prompt** page is called **Prompt preview**.
