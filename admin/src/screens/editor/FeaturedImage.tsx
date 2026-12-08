// 0.43 (TES-413): the featured image of a document type, at the top of the editor form on every tab (like WordPress's
// featured image box), so it is never lost among the fields. It is the type's own image field (built-in `featuredImage`
// or the field `featuredImage: "<field>"` names), rendered by ImageInput in its wide layout (options.featured): upload,
// library, focal point, alt text, validation and issue jumps work as for any image field.
import { useMemo } from 'react'
import type { FieldDef } from '@/lib/types'
import { FieldGrid } from '@/fields/Field'

export function FeaturedImage({ field, doc, onField }: { field: FieldDef; doc: Record<string, unknown>; onField: (name: string, value: unknown) => void }) {
  const def = useMemo<FieldDef>(() => ({
    ...field, group: undefined, fieldset: undefined, width: undefined,
    description: field.description ?? 'Shown in lists and references, and used as the share image on social networks.',
    options: { ...field.options, featured: true },
  }), [field])
  return (
    <section aria-label={field.title ?? 'Featured image'} data-testid="featured-image-section">
      <FieldGrid fields={[def]} value={doc} path="" top onFieldChange={onField} />
    </section>
  )
}
