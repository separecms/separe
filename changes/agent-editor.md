Summary:
- The agent page in Settings › AI › Agents is one calm column: an existing agent's spend, state, owner and credential sit in a strip under the header, and the single tools and the limits per run fold away with a summary.
- The new agent form no longer shows "Give the agent a name" in red before you type; the error shows once you leave the field or press Create, which takes you to it.
- Detail pages (an agent, a run, an AI call, a conversation, an email, an activity event, a snapshot, a user) share one header style with the rest of the Studio: the title and its badges on one line, the description under them.

### Changed

- **Agent page** (Settings › AI › Agents › an agent, and New agent): one column instead of a form with a side column. An existing agent shows its spend, state, owner, the credential it acts as and its ids in a strip under the header. The on/off switch sits in the About card's header. **Single tools** (also allow, never allow) and **Limits per run** fold away with a one-line summary and open by themselves when they hold an error. Shorter section descriptions; examples in the fields start with "e.g." so they do not read as values. TES-820
- **Detail page headers**: the title, its badges and its symbol on one line, as on every other page; the symbol follows the look (hidden in Calm). Pages that show a person keep the avatar. TES-820

### Fixed

- **New agent**: the name's error showed in red on an empty form. It shows once the field was left or Create was pressed; Create on an incomplete form goes to the first field that needs a fix instead of being a disabled button. TES-820
