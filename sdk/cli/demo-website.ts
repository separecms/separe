// SPDX-License-Identifier: MIT

// TES-780: the demo project's website, the Next.js example of the Separe repository (examples/next-site), in one place:
// what `separe demo website` downloads and writes (./example.ts), the tokens the seed creates for it (src/cli/seed.ts), and
// the command the seed output and the Studio's Preview check (src/preview/check.ts) show. MIT and free of server code,
// so the client CLI, the seed and the server import the same values.

/** The public repository the example comes from: the source archive of a release tag. */
export const EXAMPLE_REPOSITORY = 'separecms/separe'
/** The example's folder in the repository. */
export const EXAMPLE_FOLDER = 'examples/next-site'
/** Where the example runs (`next dev`): the demo's sites, preview URLs, CORS origin and dashboard link point here. */
export const EXAMPLE_ORIGIN = 'http://localhost:3000'

/**
 * Files from elsewhere in the repository that the example imports, by a tsconfig alias (`paths`): the copy keeps them
 * in `to`, inside the example, and points the alias there. `from` is relative to the example's folder.
 */
export const EXAMPLE_EXTRAS: readonly { from: string; to: string; files: readonly string[]; alias: string }[] = [
  // TES-555: the Blocks kit plugin's website module (its pricing table and call to action).
  { from: '../plugins/blocks-kit', to: 'plugins/blocks-kit', files: ['next.js', 'next.d.ts', 'styles.css', 'LICENSE'], alias: 'separe-plugin-blocks-kit/*' },
]

/**
 * Document types the example's queries read (test/separe-example.test.ts checks them against its code and the seed). A
 * project with all of them has the demo's content model; any other project gets `example_not_demo`.
 */
export const EXAMPLE_TYPES: readonly string[] = ['siteSettings', 'page', 'post', 'topic', 'author', 'guide', 'policy', 'fieldShowcase']

/** The demo's preview secret (Settings › Websites › Draft preview); the example's SEPARE_PREVIEW_SECRET when it cannot be read. */
export const DEMO_PREVIEW_SECRET = 'change-me'
/** The signing secret of the demo's "Next.js revalidation" webhook (off until switched on); the example's SEPARE_WEBHOOK_SECRET. */
export const DEMO_WEBHOOK_SECRET = 'demo-webhook-secret'

export type WebsiteTokenKey = 'read' | 'browser' | 'forms'

export interface WebsiteToken {
  key: WebsiteTokenKey
  /** The example's variable in .env.local. */
  env: string
  label: string
  permissions: string[]
  /** The type scope (POST /v1/projects/:id/tokens `types`); absent: the default (every public type). */
  types?: { read: string[]; write: string[] }
  /** One line for people: what the website does with it. */
  about: string
}

/**
 * The three tokens of the example's .env.local, as the demo seed creates them and `separe demo website` does over the API.
 * `forms` are the project's form types: the forms token creates their submissions and reads nothing.
 */
export function websiteTokens(forms: readonly string[]): WebsiteToken[] {
  return [
    { key: 'read', env: 'SEPARE_READ_TOKEN', label: 'Next.js read token', permissions: ['content:read'], about: 'server-side reads: draft mode, the site search' },
    // TES-008: draft-mode live preview runs in the browser, so it gets its own read token (revocable on its own, never the server's).
    { key: 'browser', env: 'SEPARE_BROWSER_TOKEN', label: 'Live preview (browser)', permissions: ['content:read'], about: 'live preview in the browser while draft mode is on' },
    // WS-I: write-only, for the forms' server action.
    { key: 'forms', env: 'SEPARE_FORMS_TOKEN', label: 'Website forms (write-only)', permissions: ['content:create'], types: { read: ['*'], write: [...forms] }, about: 'creates form submissions, reads nothing' },
  ]
}

/** The form types of a schema (`form` set on a document type), in its order. */
export function formTypesOf(types: readonly { name: string; type?: string; form?: unknown }[]): string[] {
  return types.filter((t) => t.type === 'document' && t.form !== undefined && t.form !== null).map((t) => t.name)
}

/** Whether a project with these document types has the demo's content model, which the example renders. */
export function hasDemoContentModel(typeNames: Iterable<string>): boolean {
  const names = new Set(typeNames)
  return EXAMPLE_TYPES.every((t) => names.has(t))
}

/** The command that sets up and starts the demo's website for a project of a server (the seed output, Preview's check). */
export function exampleCommand(serverUrl: string, projectId: string): string {
  return `npx separe demo website --url ${serverUrl.replace(/\/+$/, '')} --project ${projectId}`
}
