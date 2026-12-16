Summary:
- Escape right after a dialog opens over another dialog closes only the new one; the welcome no longer closes (and counts as skipped) when Escape closes Connect your agent.

### Fixed
- **Escape in nested dialogs.** An Escape pressed right after a dialog, sheet or menu opened over a dialog or sheet could reach the one below first: it closed, and the new one went with it. In the welcome, Esc in **Connect your agent** closed the welcome too and saved it as skipped, and the two-factor prompt opened in its place (TES-855). The Studio's dialogs and sheets now leave an Escape meant for a layer above them to that layer.
