Module: knowledge

Summary:
- Knowledge bases build themselves: an AI run writes one entry per topic from the sources into a release for review, and rewrites only the topics whose sources changed.
- Sources that disagree become tasks; the value a person keeps is saved as an instruction the next build follows.

### Added
- **Knowledge builds.** A build of a knowledge base is an AI run of the project's AI actions agent: it reads the sources and their passages, places new sources in topics with stable outline paths, and writes one entry per topic (title, summary, body, critical facts, citations of passages). The entries go into the base's build release (`Knowledge build: <base name>`), never straight to published content; later builds add to it while it is open. Each entry carries the run, the sources' revisions (`builtFrom`) and `builtAt`.
- **Incremental refresh.** A build rewrites only the topics whose sources changed or went, those with a conflict resolved since, and the new sources; `full` rewrites every built entry. Entries written by hand are never touched.
- **Budget, switch and dry run.** A build is governed like every AI call (the AI module, `ai:use`, the project budget, the AI log), plus `budgetUsd` for the build and the AI actions agent's switch, checked before each model call. A build that stops keeps what it wrote and says why (`stopped`). A dry run reads and compares, makes no model call and reports what would be written with an estimate.
- **Conflicts and gaps as tasks.** A build raises what the sources disagree on and what they do not answer as tasks of the new kind `knowledge_issue` (`kissue:<id>`) in **Tasks › AI proposals**. A person picks the value to keep (or types another) and resolves it; the resolution becomes a dataset instruction for knowledge entries, and the next build rewrites the topic. A resolution the sources made unnecessary expires and its instruction is switched off.
- **Studio.** **Knowledge** has a **Build** card: a preview of the build, start and cancel, the latest report with links to the release, the issues and the AI run, and the list of topics written.
- **Agents and HTTP.** MCP `start_knowledge_build` (with `dryRun`, `full`, `budgetUsd`, `wait`) and `get_knowledge_build`; `POST /v1/projects/:projectId/knowledge/:base/builds`, `GET …/builds`, `GET …/builds/:id` and `POST …/builds/:id/cancel`. New error codes `knowledge_build_not_found`, `knowledge_build_running`, `knowledge_build_finished`, `knowledge_base_invalid`, `knowledge_build_interrupted` and `knowledge_issue_value_required`.
- **Demo.** The demo's *Editorial knowledge* has a first build made with a stand-in model at no cost (27 entries in its release, 5 unchanged) and one conflict to resolve: the handbook says alt text is at most 125 characters on one page and 150 on another.

### Fixed
- **Citing a joined block.** A short paragraph joined into the passage before it is now found by its own block key: `get_passages` (and `…/passages/:dataset/:id?key=`) answers the passage that holds it, with `joinedKey`, instead of `404 passage_not_found`.
