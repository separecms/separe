// The version of the package this file ships in: the checkout's package.json, or the published package's
// (separe/package.json for the client CLI, @separecms/server/package.json for the server's copy of these modules).
import { readFileSync } from 'node:fs'

export const VERSION: string = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version
