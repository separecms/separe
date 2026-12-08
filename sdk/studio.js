// separe/studio: helpers for Studio plugin modules. Inside the Studio, plugins import '@separecms/studio'
// (the import map serves the full API, see sdk/studio.d.ts); this file only provides what works without the Studio.
export const apiVersion = 1

export function defineStudioPlugin(def) {
  if (!def || typeof def.name !== 'string') throw new TypeError('defineStudioPlugin needs { name }')
  return { apiVersion: 1, ...def }
}
