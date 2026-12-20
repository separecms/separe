Module: knowledge
Summary:
- Knowledge bases: a build with nothing to do reads no source's passages and one changed source reads only its topic's; approval rules cover knowledge conflicts and gaps.

### Changed
- **Knowledge builds read less.** A build reads each source's revision first and its passages only when it places the source or writes its topic. A build of an unchanged base reads no passages and calls no model; a build after one source changed reads that topic's sources only ([Build the entries](docs/guides/knowledge.md#build-the-entries)).
- **Approval rules cover knowledge conflicts and gaps**: the action `knowledge` (**Knowledge conflicts and gaps** in Settings › Members › Approval rules, while the knowledge module is on) and the kind `knowledge_issue`, risk medium, type `knowledgeEntry`. A rule that asks for two approvals keeps the issue open after the first one; the last approval resolves it ([Approval rules](docs/guides/inbox.md#approval-rules)).
- **`get_passages` says what `joinedKey` means** in its description: a block joined into an earlier passage answers that passage; cite the passage's key.
