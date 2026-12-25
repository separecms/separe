Module: craft, ai

Summary:
- Fixed: a server admin can run the assistant's waiting calls in a project that is not allowed to use the server's models, where they could already talk to it.

### Fixed
- **Run on a waiting call** (delete, publish, …) answered `403 ai_disabled` to an instance admin in a project without permission to use the server's models. The conversation itself worked there.
- **Paragraphs of a live answer.** What the assistant writes after its tools starts a new paragraph while it streams, as it already did in the stored conversation.
