## Craft in the Studio

Module: craft

Summary:
- Added: **Craft in the Studio.** A full screen for building with AI: your conversations, the plan step by step, every change with its state, and **Apply all** for the ones that wait.
- Added: **A microphone in the message box** of Craft and of the assistant's window. Your words land in the text for you to read and send.

### Added

- **Craft in the Studio** (`/p/<project>/<dataset>/craft`, and `/craft` outside projects; module `craft`): your conversations on the left, the chat in the middle, the plan and the changes on the right. Each conversation has its own address. Four starters fit the project and what you may do; they fill the message box and send nothing.
- **Plan and changes:** the steps of the work with their state, and every proposal and held call with its state, a way to its card and a link to the document or type.
- **Apply all** for the waiting changes of an answer: in order, one request each, and it stops at the first that fails. Changes that delete, publish, break the schema or come after text from outside keep their own click.
- **Voice** in Craft and the assistant's panel: a live level, the time, Cancel and Done. The words go to the caret in the message box. A failed transcription is sent again without speaking again. Without a transcription model on the server the browser's own speech recognition is used, after a notice.
- **Open in Craft** in the assistant's panel moves a conversation to Craft. **Continue in <project>** goes on in a project that was just created, with the same request as a draft.
- Guide [Craft](docs/guides/craft.md) and the manual page [Build with Craft](docs/manual/craft.md).
