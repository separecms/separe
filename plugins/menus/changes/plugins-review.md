### Fixed
- **Items take the title of every kind of page.** An item without a label, linked to a page whose type names its documents by `headline` or a field of its own, was left out of the website with `no_label`. It now has that title, in the menu editor too.
- **A page you may not open is not called deleted.** The menu editor says **Page not found**, and `target_missing` says that the page was deleted or is not shared with you.
- **`isActive` skips links to a place on the page.** An item linked to `#contact` was marked as the current page on the homepage.
- `menus_location` says that `site` defaults to the first site; its description called it required.
