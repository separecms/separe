## Studio controls

Summary:
- Changed: **One look for the Studio's controls.** Notes, unsaved changes, counts, back buttons and confirmation dialogs are the same on every screen.
- Fixed: the project switcher shows long project names in full.

### Changed
- **Confirmation dialogs** that run an action stay open and busy until it is done. If it fails, the dialog stays open and a message says why.
- **Notes and warnings** use one box: one colour per meaning, the same icon, spacing and place for buttons, in light and dark.
- **Unsaved changes** show as an amber dot with the words, also in the dashboard editor, automations, the firewall and the schema's JSON. Plugin settings and built-in agents use the shared save bar.
- **Counts** beside a name are one pill, in the navigation, Schema, Structure, Submissions and Server admin › Health.
- **Choices shown as small buttons** (roles that approve, quiet days of a digest, user agents in the firewall test, choices of an automation step) are one control. Tab enters the group and the arrow keys move in it.
- **Back buttons** in toolbars and pane headers say where they lead in a tooltip.
- **Help** shows code in the same block as the rest of the Studio.
- **Relative dates** such as "5 minutes ago" show the full date on hover in more places.
- **Server admin › Users › Invitations** names the person a new invite link is for.

### Fixed
- The project switcher and its menu cut names such as "Agent knowledge base" while there was room for them.
