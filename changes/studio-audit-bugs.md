Summary:
- Studio: **Clear all** in a Content list also removes field filters such as *Status: Draft*, and the delete dialog of a never-published draft no longer mentions a published version.
- Studio: a tool's link without a dataset opens the tool in the default dataset, every tool's route says "Your role cannot open …" the same way, and the organization's Notifications and Digests leave Server admin while their module is off.

### Fixed
- **Clear all in a Content list.** It removed the language, the visibility and the date, but not the open view's filter rows: a field chip such as *Status: Draft* stayed and the list stayed filtered. It now removes the field chips and the Advanced rows too, in the wide list and in the pane.
- **Delete dialog of a draft.** Deleting a document that was never published said "Both the draft and the published version are deleted". The dialog now names the versions the document has (the draft only, the published version only, or both), in the editor, the page lists, the page trees and the taxonomy manager.
- **Links without a dataset.** A link such as `/p/<project>/notes` opened the Dashboard instead of the tool in the default dataset. Every tool of the sidebar now opens from a link without the dataset, new tools included.
- **Tools reached by their address.** Activity, Inbox, Tasks and Translations have the same route guard as the other tools; Activity without `activity:read` shows the shared "Your role cannot open Activity" state, with the hint to a document's History.
- **Organization sections in Server admin.** On a server with one organization, the Organization group showed Notifications and Digests while their module was off for the server or the organization. They now follow the module, as the rest of Server admin does.
