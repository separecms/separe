Summary:
- The assistant no longer says a change waits for your click after only a dry run.

### Fixed

- **Assistant:** a dry run of a write tool (for example `start_discussion` with `dryRun: true`) creates no Run / Cancel card. The model now reads that nothing changed and nothing waits for the person, and that the real call brings up the card, so the answer no longer claims a card that is not there. The step is labelled "Dry run".
