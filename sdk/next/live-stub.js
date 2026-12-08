// TES-496: `separe/next/live` outside the react-server condition (a client component, plain Node, webpack reading the
// metadata of an opengraph-image file). It loads; each export throws SepareServerOnlyError when it is called or
// rendered (server-only.js). test/sdk-server-only.test.ts keeps the names equal to sdk/next/live.js.
import { serverOnlyStub, warnServerOnlyImport } from './server-only.js'

const ENTRY = 'separe/next/live'
warnServerOnlyImport(ENTRY)

export const defineLive = serverOnlyStub(ENTRY, 'defineLive')
export const SepareLiveClient = serverOnlyStub(ENTRY, 'SepareLiveClient')
export const revalidateSepareTags = serverOnlyStub(ENTRY, 'revalidateSepareTags')
export const verifiedLiveTags = serverOnlyStub(ENTRY, 'verifiedLiveTags')
