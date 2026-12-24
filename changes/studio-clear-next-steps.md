Summary:
- Submissions no longer offers "Create a form" in a project whose content types are managed in code, and says where to add the form.

### Fixed
- **Submissions without a form.** In a project whose content types are managed in the website's code, the empty screen says to add the form with `defineForm` and deploy it. It offered **Create a form**, which such a project cannot save.
- **Transcripts.** When the server cannot transcribe, editors are asked to turn to a project admin. They saw a text about server settings and API routes, which only admins can use.
