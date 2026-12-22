// Loads the Studio's own modules (admin/src) in node's test runner: the `@/` alias, imports without an extension and
// JSX, as Vite resolves them. For rules and lists that need no browser (the navigation); nothing is rendered, and
// lazy screens stay unloaded (their import() never runs).
import { createRequire, registerHooks } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = join(import.meta.dirname, '../admin/src')
// The Studio's TypeScript (admin/node_modules): it has the JavaScript API, for the JSX.
const ts = createRequire(join(SRC, '../package.json'))('typescript')
const inStudio = (url: string | undefined) => !!url?.startsWith(pathToFileURL(SRC).href + '/')

const fileOf = (base: string) => [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find((f) => /\.\w+$/.test(f) && existsSync(f))

registerHooks({
  resolve(specifier, context, next) {
    if (inStudio(context.parentURL) || specifier.startsWith('@/')) {
      const base = specifier.startsWith('@/') ? join(SRC, specifier.slice(2)) : specifier.startsWith('.') ? join(dirname(fileURLToPath(context.parentURL!)), specifier) : null
      const file = base && fileOf(base)
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!inStudio(url) || !/\.tsx?$/.test(url)) return next(url, context)
    const source = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      fileName: fileURLToPath(url), compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, verbatimModuleSyntax: true },
    }).outputText
    return { format: 'module', source, shortCircuit: true }
  },
})

/** A module of the Studio by its path under admin/src ("lib/tools"). */
export const studioModule = <T = Record<string, any>>(path: string): Promise<T> => import(pathToFileURL(fileOf(join(SRC, path))!).href) as Promise<T>
