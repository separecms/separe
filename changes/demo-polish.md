## Demo refresh and brand

Summary:
- Fixed: the logo of the demo organization is readable in the dark theme, and `separe-server demo --organization … --refresh` no longer prints failures although it succeeded.

### Fixed
- **Demo brand:** the Demo organization has a logo for dark backgrounds, so the use-case projects show a readable logo above their dashboard in dark mode. `separe-server demo --organization <name> --refresh` adds it to a demo that lacks it; an image set by hand stays.
- **Demo refresh:** `--refresh` and its dry run print only their report. The notifications of the demo's form submissions were reported as undelivered mail when the server has no email transport, and those of a use-case project the refresh created failed with *Project not found* and were missing in the project's email log. The refresh also no longer renders share cards for its temporary copy of the demo, so it finishes sooner.
- **Demo seed:** on a server with no email transport, the seed no longer prints a line for every email of the demo content. The project's email log lists them as `suppressed` with `email_demo_seed`, as with a real provider.
- **Demo analytics:** the **Slow** filter of the request log finds plenty of slow requests in the demo project at any time of the day the demo is seeded.
