## Simpler AI settings

Summary:
- Breaking: the rules for agent suggestions are gone. Every edit a custom agent suggests waits for a person.
- Breaking: OpenRouter connections have no site URL and app name (`referer`, `title`).
- Breaking: how the assistant answers is set in personas only, and the names of AI actions and Digest summaries are fixed.

### Changed

- **Settings › AI › Agents**: the assistant's card links to its personas. Instructions it already has stay in its prompt and can be changed. AI actions and Digest summaries have no name field.
- **Knowledge sources** say which types they cover; the list of types opens on **Choose**.
- **Server admin › AI › Use for** sets one model per purpose. A longer list that is already stored keeps working and shows all its models. When a purpose's model fails, the main models do not step in; the screen says so.
- **Trace export** has no field for the service name. A name set over the API stays in use and is shown.
- The reason of a rejected proposal of the assistant is proposed as a project instruction.

### Removed

- **Settings › AI › Advanced › Agent suggestions** and the setting `suggestions`.
- The fields `referer` and `title` of an OpenRouter connection, and the headers they sent.
- The second **Test** button in **Model in use**. **Test connection** below the form tests every model.

### Upgrade notes

- **`suggestions`**: stored rules stop working with the upgrade. An edit that a rule wrote into the draft or hid now waits in **All tasks**. To let an agent edit drafts alone, raise its level or its trust for **Edit drafts** on its page. `PATCH /v1/projects/:pid/ai` with `suggestions` answers `400 invalid_ai_settings`.
- **Settings files**: a file pulled before this release has `"suggestions": []` in its `ai` section, and a deploy refuses it (`unknown_key`). Delete the key, or pull the file again.
- **`referer`, `title`**: remove them from scripts that send OpenRouter providers to `PATCH /v1/instance/ai`, `PATCH /v1/organizations/:oid/ai` or `POST …/ai/models`; they answer `422 invalid_llm_settings`. Stored values are not used, and the keys stay.
- **The assistant's instructions**: creating or proposing one at the level `agent` for `assistant` answers `422 ai_agent_setting_unavailable`. Use a persona, or a project instruction with `"appliesTo": { "surfaces": ["assistant"] }`. A settings file with such an instruction still deploys to a project that has it, not to a new one.
- **Agent names**: a name you gave AI actions or Digest summaries is not used. A settings file that names them otherwise is refused; delete `name` there.
