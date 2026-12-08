// Test migration: exercises document + node visitors through the public separe/migrate API (package self-reference).
import { defineMigration, at, setIfMissing, unset, inc } from 'separe/migrate'

export default defineMigration({
  title: 'Shout post titles, default subtitles, bump views, drop legacy field',
  documentTypes: ['post'],
  filter: 'defined(title)',
  migrate: {
    document(doc) {
      const ops = [at('subtitle', setIfMissing('(no subtitle)'))]
      if (typeof doc.views === 'number') ops.push(at('views', inc(10)))
      if ('legacy' in doc) ops.push(at('legacy', unset()))
      return ops
    },
    string(node, path) {
      if (path.length === 1 && path[0] === 'title') return node.toUpperCase()
      return undefined
    },
  },
})
