Summary:
- One Studio behaviour for everyone: Classic and Calm are now only visual styles. Classic users see changes: Theme, Help and Server admin move from the top bar to the account menu, and the sidebar is the tools of your role, your pins and **More**.
- Content works the same in both looks: a type list opens wide until a document opens, one toolbar (Search, Filter, Display) with the view in the address, and one **Document panels** menu in the editor header.
- Settings has five task groups and **Find a setting** for everyone; Submissions has one **Assigned to me** view across every form.

### Changed
- Studio: the look (Account menu › Appearance) changes only the style: surfaces instead of borders, fewer icons, quiet counts and no unread dots in Calm. Everything else is the same in Classic and Calm.
- Top bar: search (an icon below 1440 px), Ask, the bell and the account menu. The theme, **Help** and **Server admin** are in the account menu; `?` opens the shortcuts sheet with a link to Help, and the command palette opens Help too. Pages outside a project use the same bar.
- Sidebar: Dashboard, the tools of your role, up to 7 pins, **More** (every other tool, grouped by section, with a search and a pin button) and Settings. The section headings and their open state are gone; the sidebar collapses to icons with the handle on its right edge. The welcome tour's last stop points at the account menu.
- Content: the content root shows **Recently edited**; a type list opens wide (the database view) until a document opens, and its crumb in the editor's breadcrumb opens it wide again; the Structure panes left of a list fold into the breadcrumb. The pane's **Open full width** and the wide list's **Back to the list pane** buttons are gone.
- Content lists: one toolbar in the pane and wide: Search, Filter (the filter bar's chips for language, visibility, date and the view's properties), Display (the sort, the view's layout, group, cards, properties and Sub-pages), the count, Copy link to this view and ⋯. The search, filters, sort and view are URL parameters (`q`, `language`, `visibility`, `date`, `sort`, `filter`, `view`), so a reload or a copied link shows the same list. Bulk **Publish** shows in every list.
- Editor: the header keeps the language, the AI menu, presence, comments and the **Document panels** menu (History, Referenced by, Validation, Release, plugin panels with their counts, the sites, Inspect, then the document's actions); Release and Validation return to the header while they have something to say. The **⋯** next to Publish holds the publishing actions only.
- Settings: the sections are in five groups by task (Project; Content and AI; People and access; Data and safety; Delivery and extensions) with **Find a setting** above them. Server admin has **Find a page** above its groups.
- Submissions: **Assigned to me** at the top of the left column lists your open submissions across every form, in place of a link under each form.
- Dashboard: a dashboard managed in code shows the **Managed in code** chip in its header, which opens the note and **Edit in the Studio**.
- Media: a tile's usage badge shows while the pointer or the focus is on the tile.

### Fixed
- Content: the wide list of a type with no documents says so, offers **Create the first one** and points to another dataset that has documents of the type; the wide list of a locked type shows its padlock.
- Content: the assistant knows the wide list (its type, search, filters, sort, view and selection) as it knows the list pane, so its suggestions name the type.
- Content: a narrow list pane shows Filter and Display as icons, keeps Copy link in ⋯ and hides the short count at its narrowest, so the search box keeps its room.
- Content: changing the field of the only property filter no longer closes its editor; a linked view's **Open** link goes to the type's wide list.
- Content: leaving a pages home or a wide list for another type folds the structure again, also after you brought it back by hand.
