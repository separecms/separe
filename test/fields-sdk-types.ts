// WS-L: compile-time checks of the typed defineField overloads (run by `npm run typecheck`, not by node --test).
// 0.17: Sanity's types (lists on strings and arrays, arrays of objects and references) plus the value types.
import { defineField, defineType, type FieldDefFor, type StringField } from '../sdk/schema.js'

export const ok = [
  defineField({ name: 'size', type: 'string', options: { list: ['s', { value: 'l', title: 'Large' }], layout: 'radio', direction: 'horizontal' } }),
  defineField({ name: 'tags', type: 'array', of: [{ type: 'string' }], validation: { max: 3 }, options: { list: ['a', 'b'] } }),
  defineField({ name: 'faq', type: 'array', of: [{ type: 'object', name: 'faqItem', fields: [{ name: 'q', type: 'string' }] }], validation: { min: 1 } }),
  defineField({ name: 'photos', type: 'array', of: [{ type: 'image' }], options: { layout: 'grid' } }),
  defineField({ name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }], options: { allowCreate: true } }] }),
  defineField({ name: 'cta', type: 'link', options: { kinds: ['internal', 'external'], text: 'required' }, to: [{ type: 'page' }], width: '1/2' }),
  defineField({ name: 'volume', type: 'range', options: { min: 0, max: 10, step: 1 } }),
  defineField({ name: 'when', type: 'time', options: { step: 15 }, hidden: { all: [{ field: 'on', op: '!=', value: true }] }, readOnly: { not: { field: 'on', op: 'empty' } }, validation: { required: { field: 'on', op: '==', value: true } } }),
  defineField({ name: 'note', type: 'message', description: 'Hi', options: { tone: 'warning' } }),
  defineField({ name: 'custom', type: 'myObjectType' }), // object or plugin types stay free-form
]

// @ts-expect-error unknown string list layout
defineField({ name: 'bad', type: 'string', options: { list: ['a'], layout: 'buttons' } })
// @ts-expect-error an array needs its member types
defineField({ name: 'bad', type: 'array' })
// @ts-expect-error unknown link kind
defineField({ name: 'bad', type: 'link', options: { kinds: ['ftp'] } })
// @ts-expect-error width is a fraction
defineField({ name: 'bad', type: 'string', width: '50%' })
// @ts-expect-error condition operators are fixed
defineField({ name: 'bad', type: 'string', hidden: { field: 'a', op: 'like', value: 1 } })

const str: FieldDefFor<'string'> = { name: 's', type: 'string', options: { list: ['a', 'b'] } }
export const typed: StringField = str
export const t = defineType({ name: 'page', type: 'document', fieldsets: [{ name: 'cta', title: 'CTA' }], fields: ok })
export const topic = defineType({ name: 'topic', type: 'document', taxonomy: { hierarchical: true, maxDepth: 3 }, fields: [] })
