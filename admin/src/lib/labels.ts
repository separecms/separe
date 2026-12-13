// TES-472, TES-820: the one helper that makes a label from a schema or settings name, where nine copies used to live
// (lib/schema.ts, fields/pt/insert-items.ts, screens/query/builder.ts, screens/schema/model.ts, lib/presentation.ts,
// lib/detail-pages.ts, lib/assistant-location.ts, the automation step forms and the dashboard widgets). Labels are in
// sentence case, as the owner writes them ("Published at", never "Published At"); acronyms stay ("Seo URL", "H1 title").
// test/humanize-labels.test.ts checks it against a snapshot of the old copies. No imports, so Node's test runner loads it.

/** A name as a label in sentence case: `publishedAt` → "Published at", `og_image` → "Og image", `seoURL` → "Seo URL". */
export const sentenceCase = (s: string): string => String(s ?? '')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').trim().split(/\s+/)
  .map((w, i) => (/^[A-Z0-9]{2,}$/.test(w) ? w : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()))
  .join(' ')
