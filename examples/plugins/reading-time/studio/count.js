// Word count and reading time. A plain ES module without imports, so the server and the Studio share it.

/** Plain text of a field value: a string, Portable Text, a localized value (`{ en, de }`) or a nested object. */
export function textOf(value, locale) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map((item) => (item?._type === 'block' ? (item.children ?? []).map((span) => span.text ?? '').join('') : textOf(item, locale))).join('\n')
  }
  if (value && typeof value === 'object') {
    if (locale && value[locale] !== undefined) return textOf(value[locale], locale)
    return Object.entries(value).filter(([key]) => !key.startsWith('_')).map(([, v]) => textOf(v, locale)).join('\n')
  }
  return ''
}

/** Words in a text: runs of letters or digits, so punctuation and Markdown marks do not count. */
export const countWords = (text) => (String(text).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length

const isText = (field) => field.type === 'string' || field.type === 'text' || (field.type === 'array' && (field.of ?? []).some((m) => m.type === 'block'))

/** The fields that count: the `fields` option, or every string, text and rich text field of the type. */
export function countedFields(typeDef, fields) {
  if (Array.isArray(fields) && fields.length) return fields
  return (typeDef?.fields ?? []).filter(isText).map((f) => f.name)
}

/** `{ words, minutes, fields: { body: 812, … } }` for a document. Anything with words reads in at least a minute. */
export function readingTime(doc, { typeDef, fields, wordsPerMinute = 200, locale } = {}) {
  const perField = {}
  for (const name of countedFields(typeDef, fields)) perField[name] = countWords(textOf(doc?.[name], locale))
  const words = Object.values(perField).reduce((a, b) => a + b, 0)
  const minutes = words ? Math.max(1, Math.round(words / (Number(wordsPerMinute) || 200))) : 0
  return { words, minutes, fields: perField }
}
