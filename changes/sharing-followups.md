Summary:
- Restricted documents stay restricted in knowledge entries, snapshots, copies to another server, releases, templates, comment reactions, agent runs and run logs.
- Knowledge entries are private to anonymous readers of a public dataset, as the entry type says.
- The page tree, tables, boards and galleries mark restricted and locked documents, as the lists do.

### Added
- **Snapshots carry access** (TES-850). A snapshot holds the lists of its restricted and locked documents, inherited ones too, with each person's email. A restore into a new dataset and Copy to another server give the restored documents their lists before they are written; on another server people are found by email. A restore into the same dataset brings back the list of a document that is gone and leaves the others as they are. Each dataset's restore result and dry run answer `access { lists, dropped, skipped }`.
- **The Restricted and Locked marks** in the page tree, the table view (next to the title), and the cards of boards and galleries: one mark for every list of documents.
- New error codes `release_hidden_documents` and `restricted_document_template`.

### Changed
- A page tree copied as a whole (pages made from a template) restricts its copied root; the pages below it follow it instead of getting a list each. A page with a stricter list of its own keeps it.
- Search, the activity log and the Trash leave out any number of hidden documents in one query on both engines. The Trash no longer reads one row per deleted page to find hidden ones.

### Security
- **Knowledge entries** written from restricted documents are read only by the people who may open every restricted document they cite (`citations`, `builtFrom`, any dataset of the project); the people on those lists may also edit them. Citing a restricted document you may not open answers `404 not_found`.
- **Knowledge entries in a public dataset** were readable by anonymous readers: the private entry type of the knowledge module was not counted as private. It is now, everywhere private types are.
- **Comment reactions and resolving a thread** need the comment level, like writing a comment: Can view (on a restricted document, or a lock at Can view) reads the discussion only. `can.react` says so.
- **Releases** count only the documents you may open. Publishing, scheduling, archiving or reverting a release that holds documents you may not open is refused with `403 release_hidden_documents` (how many, never which), and its validation report says the same instead of validating them.
- **Agent runs** read and change no restricted or locked document the person who started them could not, whatever the agent's role.
- **Run logs** of automations show a restricted document's title as `[restricted document]` to people who may not open it; runs that a hidden document started show no id, scope or step data, and the runs of a hidden document list nothing.
- **Templates:** a restricted page, or a page with restricted pages below it, is not saved as a template (`409 restricted_document_template`); a template is for everyone who creates documents of the type.
