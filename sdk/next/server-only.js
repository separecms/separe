// TES-496: the guard behind the server-only Next.js entry points (`separe/next`, `separe/next/live`,
// `separe/next/revalidate`). Their helpers read tokens and secrets (the read token, the preview, webhook and live
// secrets), so the package exports the real modules under the `react-server` condition only: Next.js resolves it for
// Server Components, Route Handlers, Server Actions, the proxy and instrumentation. Every other import (a client
// component, its server-side render, plain Node) gets a stub (`*-stub.js`) whose exports throw when they are used, so
// the real code never reaches a browser bundle. No dependency: this is what the `server-only` package does, keyed on
// the entry point.
//
// The stubs load without an error on purpose: webpack (the default of Next 15, `next build --webpack` in 16) reads the
// `size`, `alt` and `contentType` of metadata image files (opengraph-image.tsx, icon.tsx) without the react-server
// condition, so a stub that threw at import broke those routes. A client import still shows early: in development the
// stub logs one console error in the browser.

/** The error a stub's export throws when it is called or rendered. */
export function serverOnlyError(entry, name) {
  return Object.assign(new Error(
    `${name} from ${entry} is server-only: it can read tokens and secrets, so it must not run in the browser. ` +
    `Import ${entry} in a Server Component, a Route Handler or a Server Action (or proxy.ts), not in a 'use client' module or in code that one imports. ` +
    `Next.js loads the real module with the react-server condition on the server; outside Next.js (scripts, tests) run node --conditions=react-server.`,
  ), { name: 'SepareServerOnlyError', code: 'server_only' })
}

/**
 * The stand-in for one export: a function (or component) with the export's name that throws `SepareServerOnlyError`
 * when it is called or rendered.
 * @param {string} entry
 * @param {string} name
 */
export function serverOnlyStub(entry, name) {
  return { [name]() { throw serverOnlyError(entry, name) } }[name]
}

/** In a browser in development: one console error when a client bundle imports a server-only entry point. */
export function warnServerOnlyImport(entry) {
  if (typeof window === 'undefined') return
  // `process.env.NODE_ENV` spelled out: bundlers replace exactly this expression.
  const env = typeof process !== 'undefined' && process.env ? process.env.NODE_ENV : undefined
  if (env === 'production') return
  console.error(`[separe] ${entry} was imported in the browser. It is server-only: its helpers throw SepareServerOnlyError when they are used there. Import it in a Server Component, a Route Handler or a Server Action instead.`)
}
