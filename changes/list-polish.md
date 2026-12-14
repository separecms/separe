Summary:
- Content: the wide table shows each document's open comment threads and, while searching, the matched words under the title, as the list rows do.
- Releases: when **Add documents** fails because the release changed meanwhile, the page refreshes at once and the dialog says why.

### Fixed
- Content: the wide document list's table rows show the open comment threads (the speech bubble with their number) and, while searching, where the words matched under the title. Both come from the same counts and rows request as the list beside a document.
- Releases: **Add documents** that fails (the release was scheduled, archived or deleted meanwhile, or a document went away) refreshes the release page behind the dialog right away. The dialog keeps the picks, shows the server's message, and says when the release can no longer take documents (Add is then off).
