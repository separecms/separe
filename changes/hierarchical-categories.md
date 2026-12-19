Summary:
- Demo: categories are a two-level taxonomy (News › Events, Guides › Writing and Development) with the tree manager, and the Next.js example's category pages list a parent's subcategories and their posts, with breadcrumbs on a subcategory.
- A taxonomy with tabs shows its built-in term fields (title, slug, description, parent) on its default tab.

### Changed
- **Demo: hierarchical categories.** The demo's `category` type is a taxonomy (`taxonomy: { hierarchical: true, maxDepth: 2 }`) with the subcategories News › Events, Guides › Writing and Guides › Development, each with a description and SEO texts in English and German. **Content › Categories** opens the tree manager, under the **Taxonomies** heading with Topics and Countries. Posts pick the most specific category: the Content Summit posts are in Events, the editors' guides in Writing, the developers' guides in Development (*Connect an AI agent* has Development as its primary category). Categories keep their Content and SEO tabs and their URL, `/categories/{slug}`, subcategories included, so they are in the sitemaps and the site audit.
- **Next.js example: category pages.** A category page lists the site's posts in the category and its subcategories (`separe::descendants`), and a parent links its subcategories with their post counts. A subcategory's page shows the breadcrumbs *Categories › Guides › Writing* and a `BreadcrumbList`. A subcategory takes its parent's colour on the post cards and the post page. The schema, the Structure and the generated types follow the seed.

### Fixed
- **Taxonomies with tabs.** In a taxonomy with `groups`, the built-in term fields (`title`, `slug`, `code`, `description`, `parent`) are on its default tab (the group with `default: true`, else the first). They were on **All fields** only.
- **Charts grouped by a taxonomy.** A saved chart grouped by a reference to a taxonomy (the demo's *By category*) no longer fails with "Missing parameter $lang" when it reads the terms' titles.
