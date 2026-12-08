// TES-297: `separe typegen` reads SEPARE_URL, SEPARE_PROJECT_ID and SEPARE_READ_TOKEN itself (environment or
// ./.env), so package.json scripts need no shell expansion.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')

function run(args: string[], cwd: string, env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SEPARE_')))
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/cli.ts'), 'typegen', ...args], { cwd, env: { ...clean, ...env } })
    let out = '', err = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err += d })
    p.on('close', (code) => done({ code, out, err }))
  })
}

test('typegen takes the project, URL and token from ./.env or the environment', async () => {
  const seen: { method: string; url: string; auth?: string }[] = []
  const server = createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization })
    req.resume()
    req.on('end', () => {
      if (req.url!.endsWith('/queries')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ typescript: '// queries\n' })) } else res.end('// schema\n')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  const dir = mkdtempSync(join(tmpdir(), 'separe-typegen-env-'))
  try {
    writeFileSync(join(dir, '.env'), `SEPARE_URL=http://127.0.0.1:${port}\nSEPARE_PROJECT_ID=proj-from-env\nSEPARE_READ_TOKEN=tok-env\n`)
    const a = await run(['--out', 'types.ts'], dir, {})
    assert.equal(a.code, 0, a.err)
    assert.equal(readFileSync(join(dir, 'types.ts'), 'utf8'), '// schema\n')
    assert.deepEqual(seen.at(-1), { method: 'GET', url: '/v1/projects/proj-from-env/schema/typescript', auth: 'Bearer tok-env' })

    // `node --env-file=.env.local …`: the variables are in the environment, not in ./.env. Flags still win.
    writeFileSync(join(dir, 'q.ts'), "import { defineQuery } from 'separe'\nexport const Q = defineQuery('*[_type == \"post\"]')\n")
    const b = await run(['--queries', 'q.ts'], dir, { SEPARE_ENV_FILE: 'none', SEPARE_URL: `http://127.0.0.1:${port}`, SEPARE_PROJECT_ID: 'proj-shell' })
    assert.equal(b.code, 0, b.err)
    assert.equal(b.out, '// queries\n')
    assert.deepEqual(seen.at(-1), { method: 'POST', url: '/v1/projects/proj-shell/schema/typescript/queries', auth: undefined })
    const c = await run(['--project', 'proj-flag'], dir, {})
    assert.equal(c.code, 0, c.err)
    assert.equal(seen.at(-1)!.url, '/v1/projects/proj-flag/schema/typescript')
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
