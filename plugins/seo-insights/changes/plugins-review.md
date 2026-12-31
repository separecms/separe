### Fixed
- **Link suggestions never show words of private fields.** They were computed with the rights of whoever opened them first and shared with everybody, so a word of a private field could appear under "Shared". Pages are now read as a visitor sees them.
- **Totals of a site under a domain property.** With several websites on one domain (`example.com` and `shop.example.com`), the clicks, the daily chart and the top queries of the first one included those of the other. Each site now has its own numbers from the next refresh.
- **Unlinked pages in a second website.** A link such as `/about` was looked up in the first website, so pages of the others were listed as unlinked. The homepages of all languages are left out of the list too.
- **Unlinked pages follow the site picker.** The tab listed the pages of every website while the picker showed the first one, and had no picker before Search Console was connected.
- **Pages in a menu are not unlinked.** With the Menus plugin on, a page that a published menu links to is left out of **Unlinked pages**, and the panel does not warn about it.
- **Sites with more than 20,000 pages.** The pages after that were shown as not published and their search data as "No document". **Unlinked pages** also says when a site has more pages than the check reads.
- **Titles.** Documents are called what the Studio calls them, also when their type is titled by `headline` or a field of its own.
- **One site's data** is no longer deleted when a site whose id starts the same (`shop` and `shop-de`) loses its property.
- The hints for agents say that a person pastes the Google key in the Studio.
