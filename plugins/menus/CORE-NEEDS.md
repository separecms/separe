# Menus plugin: core needs

What the Menus plugin needed from core, and the smallest general change made for it. Both are additive and useful beyond menus.

## 1. Weak links: `weak: true` on the `link` field (done, TES-727)

**Need.** A menu links to pages. With a strong reference, a page in a published menu could not be unpublished or deleted (409 `reference_integrity`), so an editor would have to edit the menu first. Menus need the opposite: the page goes, and the menu shows a notice.

**Change.** The `link` field takes `weak: true` (`src/schema/fields/types/link.ts`). Internal and file links then store `reference._weak: true`, like a `reference` field with `weak: true`: the integrity check never blocks deleting or unpublishing the target, and validation reports the missing target as a `reference_missing` warning (with "not published yet" for a draft-only target). `checkDef` accepts the key and the field reference lists it.

## 2. A sortable tree for Studio plugins: `SortableTree` (done, TES-727)

**Need.** The menu editor is a tree with drag between levels and keyboard moves. The Studio had that behaviour in the taxonomy manager and the page tree, built on `admin/src/components/tree/dnd.ts` (`projectDrop`, `dropNeighbours`), but no component a plugin can import.

**Change.** `admin/src/components/tree/SortableTree.tsx`: a generic tree over the same projection helpers and dnd-kit, exported from `@separecms/studio` (`sdk.ts`, `plugin-shims/studio.js`, `sdk/studio.d.ts`). It owns no data: it reports `{ id, parent, index }` moves, checks the depth limit with the moved row's own subtree, and handles ↑↓ ←→ Home End and Alt+arrows. The taxonomy manager and the page tree render their rows with it too (`variant`, a controlled `collapsed` set, `renderAfter` for the inline new-item and load-more rows), with `admin/src/components/tree/flat.ts` turning a move into the server's move body and the optimistic rows.

## Not needed

- **Storage.** Menus are documents, so history, releases, drafts, permissions, scheduled publishing and the MCP document tools apply as they are. The plugin keeps nothing in plugin storage.
- **A delete hook.** The notice for a deleted or unpublished page comes from the weak reference (validation), the resolved location (`issues`), the tree editor and the page's badge. No new hook was needed.
