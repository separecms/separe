// The version of the separe package, sent in `X-Separe-Client: separe-js/<version>` (and separe-next/<version>).
// scripts/release.mjs rewrites this line on every release; test/sdk-request-tags.test.ts checks it matches package.json.
export const SDK_VERSION = '0.149.0'

/** `X-Separe-Client` of the Next.js helpers (separe/next, separe/next/live). */
export const NEXT_CLIENT_NAME = `separe-next/${SDK_VERSION}`
