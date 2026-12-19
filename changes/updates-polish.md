Summary:
- Release highlights in Server admin › Updates, the Update dialog and `separe-server upgrade` read as plain text: no stray `**` or `*` around bold and italic words, and no half `code` span at a cut.
- The dry run of `sudo separe-server upgrade` looks the latest release up, so at the version that runs already it plans no backup and no image tag, as the real run does.

### Fixed
- **Release highlights.** A highlight is one line of the release notes, shown as plain text with `code` spans. Bold and italic words inside an entry kept their `**` and `*` marks, a first sentence could end at a `?` inside a `code` span, and a cut at 160 characters could leave an opening backtick. Emphasis marks are dropped, sentence ends inside `code` are skipped, and a cut drops the unmatched backtick.
- **Upgrade dry run.** `sudo separe-server upgrade --dry-run` (with or without `--with updater`) planned "the latest release" without looking it up, so at the version that ran already it promised a backup and a `:previous` image tag the real run skips. It looks the latest release up (read-only) and plans what the real run does; when GitHub cannot be reached, it says the backup and the tag are skipped if the latest release runs already.
- **Studio.** `SectionCard` passes `data-testid` to its section, for tests.
