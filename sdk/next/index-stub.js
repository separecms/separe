// TES-496: `separe/next` outside the react-server condition (a client component, plain Node, webpack reading the
// metadata of an opengraph-image file). It loads; each export throws SepareServerOnlyError when it is called or
// rendered (server-only.js). test/sdk-server-only.test.ts keeps the names equal to sdk/next/index.js.
import { serverOnlyStub, warnServerOnlyImport } from './server-only.js'

const ENTRY = 'separe/next'
warnServerOnlyImport(ENTRY)

export const defineEnableDraftMode = serverOnlyStub(ENTRY, 'defineEnableDraftMode')
export const defineDisableDraftMode = serverOnlyStub(ENTRY, 'defineDisableDraftMode')
export const previewPerspective = serverOnlyStub(ENTRY, 'previewPerspective')
export const createMissingKeysHandler = serverOnlyStub(ENTRY, 'createMissingKeysHandler')
export const withSepareFirewall = serverOnlyStub(ENTRY, 'withSepareFirewall')
export const createSepareProxy = serverOnlyStub(ENTRY, 'createSepareProxy')
export const createRouteHelpers = serverOnlyStub(ENTRY, 'createRouteHelpers')
export const routeRequest = serverOnlyStub(ENTRY, 'routeRequest')
export const detectLanguage = serverOnlyStub(ENTRY, 'detectLanguage')
export const localePath = serverOnlyStub(ENTRY, 'localePath')
export const htmlLang = serverOnlyStub(ENTRY, 'htmlLang')
export const buildAlternates = serverOnlyStub(ENTRY, 'buildAlternates')
export const inferTypes = serverOnlyStub(ENTRY, 'inferTypes')
export const isTypedQuery = serverOnlyStub(ENTRY, 'isTypedQuery')
