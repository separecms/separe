Summary:
- A media file opens as its own page (`/media/<assetId>`) with the preview and tabs on the left and the editable details on the right, one Save, ← / → through the list you came from and Back that keeps the library's filters and scroll position; image fields and pickers keep a quick look with **Open the full page**.
- AI in a file's details: an **AI** menu with **Fill missing metadata** and a ✨ per field (alt text per language, tags, focal point), with results to review before saving.
- Plugins place asset panels as tabs or side sections (`placement`, `order`, `permission`) and add AI actions to a file's ✨ menus (`assetAiActions`).

### Added

- **AI in a file's details.** The **AI** menu next to **Details** has **Fill missing metadata** (one review for every empty field an action can fill) and each action on its own; the ✨ next to the alt text of each language, the tags and the focal point runs the actions for that field. Results come back as a diff per field with **Accept all**, a partial accept and **Reject**; accepted values go into the form and **Save changes** writes them. When AI cannot run, the menu says why and where to turn it on (the AI module, the model, or the files of a private dataset). The core action is **Generate alt text** (the agent action `altText` with an `assetId`, as a dry run). TES-837
- **Plugin API: asset AI actions** (`assetAiActions`, extension point `studio.assetAiActions`): `{ name, title, fills, icon?, kinds?, permission?, module?, order?, run }`, where `run(target)` resolves with proposed values and saves nothing. Core and plugin actions share one registry. TES-837
- **Plugin API: asset panels** take `placement` (`tab`, the default, or `side`), `order` and `permission`, and share one list with the core sections of a file's page. TES-837

### Changed

- **A media file is a page.** Clicking a file in Media opens `/media/<assetId>`: a header with Back to the library, the position in the list (← / →), **Edit**, **Download** and the **⋯** menu; the preview with the tabs **File**, **Usage**, **URLs and sizes**, **Versions**, **History** and **Similar** on the left; the details in foldable sections (alt text per language, title, description and tags, credit and licence, the default focal point and crop, optimization) with one **Save changes** on the right. Back and Esc return to the library with its search, filters, sort, folder and scroll position, and focus the file. Links with `?asset=<id>` open the page. TES-837
- **The quick look** (image fields and pickers) is built from the same sections, with a **Details** tab and **Open the full page**. TES-837
- **The default focal point and crop are saved with the other details** (**Save changes**), not at once. TES-837
- **AI review dialogs** say **Accept all** when several fields are proposed and all are ticked. TES-837
- **PDF previews** fit the preview area instead of overflowing it. TES-837
