// Structure tree helpers of the desk (mirror src/structure/validate.ts itemId).
import type { StructureItem } from './api'
import { slugify } from '@/lib/slug'

/** URL segment of an item: explicit id, or a default from its kind. */
export function itemPathId(it: StructureItem): string {
  if (it.id) return it.id
  switch (it.kind) {
    case 'type': return it.type ?? ''
    case 'document': return it.documentId ?? it.type ?? ''
    case 'tool': return `${it.plugin}-${it.tool}`
    case 'divider': case 'documentTypes': return ''
    default: return slugify(it.title ?? '', 64)
  }
}
