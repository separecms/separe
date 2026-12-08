// TES-472: one place for the labels the Studio makes from schema names, where five copies used to live (lib/schema.ts,
// fields/pt/insert-items.ts, screens/query/builder.ts, screens/schema/model.ts, lib/presentation.ts). Their outputs
// are kept: test/humanize-labels.test.ts compares both functions with a snapshot of the old copies for every name in
// the demo schema and the built-in types. No imports, so Node's test runner loads it.
// Two other label helpers stay apart on purpose, because their outputs differ: detail-pages.ts keeps acronyms
// (`seoURL` → "Seo URL"), and the automation step forms split keys on dots.

/** A name as a label, keeping the case of each word: `publishedAt` → "Published At", `og_image` → "Og image". */
export const humanize = (s: string): string => String(s ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase())

/** A name as a label in sentence case: `publishedAt` → "Published at", `h1Title` → "H1 title". */
export const sentenceCase = (s: string): string => {
  const t = String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}
