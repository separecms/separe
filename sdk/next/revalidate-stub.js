// TES-496: `separe/next/revalidate` outside the react-server condition (a client component, plain Node, webpack reading the
// metadata of an opengraph-image file). It loads; each export throws SepareServerOnlyError when it is called or
// rendered (server-only.js). test/sdk-server-only.test.ts keeps the names equal to sdk/next/revalidate.js.
import { serverOnlyStub, warnServerOnlyImport } from './server-only.js'

const ENTRY = 'separe/next/revalidate'
warnServerOnlyImport(ENTRY)

export const createRevalidateHandler = serverOnlyStub(ENTRY, 'createRevalidateHandler')
export const POST = serverOnlyStub(ENTRY, 'POST')
