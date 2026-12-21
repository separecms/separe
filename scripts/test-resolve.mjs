// Loads the server a third faster in tests. Preloaded by scripts/run-tests.mjs (NODE_OPTIONS=--import) into every process
// of the run. Node resolves a relative import with several file system calls and, for each module, looks up and parses the
// package.json its format comes from; a process that loads the server does that for about a thousand modules. In src/, sdk/
// and test/ the answer is always the file the import names, as a TypeScript ES module. Everything else (packages,
// plugins, files in temporary folders, a path that does not exist) goes through Node's own resolution.
//
// scripts/test-trace.mjs records the modules a test file loads with a hook of its own. Hooks run last registered first,
// and this one ends the chain: the tracer has to be preloaded after it (test/test-runner.test.ts).
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url).href
const ours = ['src/', 'sdk/', 'test/'].map((d) => root + d)
const exists = existsSync // Node's own: the tracer replaces the export later, and these checks are no reads of a test
const known = (url) => ours.some((d) => url.startsWith(d))

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.ts') && context.parentURL && known(context.parentURL)) {
      const url = new URL(specifier, context.parentURL).href
      if (known(url) && exists(fileURLToPath(url))) return { url, format: 'module-typescript', shortCircuit: true }
    }
    return next(specifier, context)
  },
})
