// TES-529: the Docker image starts as root with SEPARE_RUN_AS=1000:1000; src/setup/run-as.ts gives a root-owned
// volume to that user and switches to it (Railway and Easypanel mount volumes as root). chown and setuid need root, so
// the system calls are injected; the directory walk runs on a real tree.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { giveTree, parseRunAs, runAsUser, systemIo, unwritableDataDir, RunAsError, type RunAs, type RunAsIo } from '../src/setup/run-as.ts'

const ROOT = join(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'separe-run-as-'))
test.after(() => rmSync(tmp, { recursive: true, force: true }))
const me = statSync(tmp).uid
const NODE: RunAs = { uid: 4242, gid: 4242 } // not the test user, so every real entry "belongs to someone else"

/** The real file system for reading, recorded calls for everything that needs root. */
function io(over: Partial<RunAsIo> = {}) {
  const calls: string[] = []
  const fake: RunAsIo = {
    ...systemIo,
    getuid: () => 0,
    mkdir: (p) => { calls.push(`mkdir ${p}`) },
    chown: (p, u, g) => { calls.push(`chown ${p} ${u}:${g}`) },
    lchown: (p, u, g) => { calls.push(`lchown ${p} ${u}:${g}`) },
    chmod: (p, m) => { calls.push(`chmod ${p} ${m.toString(8)}`) },
    writable: () => true,
    switchTo: (u) => { calls.push(`switch ${u.uid}:${u.gid}`) },
    ...over,
  }
  return { io: fake, calls }
}

test('parseRunAs: uid:gid or uid; never root, never junk', () => {
  assert.deepEqual(parseRunAs('1000:1000'), { uid: 1000, gid: 1000 })
  assert.deepEqual(parseRunAs(' 1000 '), { uid: 1000, gid: 1000 })
  assert.deepEqual(parseRunAs('1000:2000'), { uid: 1000, gid: 2000 })
  for (const bad of [undefined, '', 'node', '0:0', '0', '1000:0', '-1', '1000:', '1000:1000:1']) assert.equal(parseRunAs(bad), null, String(bad))
})

test('giveTree: changes only what belongs to someone else, and never follows a symbolic link', () => {
  const data = join(tmp, 'tree')
  mkdirSync(join(data, 'blobs', 'ab'), { recursive: true })
  writeFileSync(join(data, 'separe.db'), '')
  writeFileSync(join(data, 'blobs', 'ab', 'x.png'), '')
  const outside = join(tmp, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret'), '')
  symlinkSync(outside, join(data, 'link'))
  const { io: fake, calls } = io()
  assert.equal(giveTree(data, NODE, fake), 6)
  assert.deepEqual(calls.sort(), [
    `chown ${data} 4242:4242`,
    `lchown ${join(data, 'blobs')} 4242:4242`, `lchown ${join(data, 'blobs', 'ab')} 4242:4242`, `lchown ${join(data, 'blobs', 'ab', 'x.png')} 4242:4242`,
    `lchown ${join(data, 'link')} 4242:4242`, `lchown ${join(data, 'separe.db')} 4242:4242`,
  ].sort())
  assert.ok(!calls.some((c) => c.includes('outside')), 'the link itself, not its target')
  // Everything already belongs to the user: nothing to do.
  const mine = io()
  assert.equal(giveTree(data, { uid: me, gid: statSync(tmp).gid }, mine.io), 0)
  assert.deepEqual(mine.calls, [])
})

test('runAsUser: a data directory of the user is not walked; a root-owned volume is given to the user first', () => {
  const data = join(tmp, 'volume')
  mkdirSync(data)
  writeFileSync(join(data, 'separe.db'), '')
  // Already the user's (the image's /data, a new named volume): one stat, then the switch.
  const own = io()
  assert.deepEqual(runAsUser(data, { uid: me, gid: statSync(tmp).gid }, own.io), { fixed: 0, switched: true })
  assert.deepEqual(own.calls, [`switch ${me}:${statSync(tmp).gid}`])
  // Someone else's (Railway, Easypanel: root): the tree, mode 0700, then the switch.
  const foreign = io()
  assert.deepEqual(runAsUser(data, NODE, foreign.io), { fixed: 2, switched: true })
  assert.deepEqual(foreign.calls, [`chown ${data} 4242:4242`, `lchown ${join(data, 'separe.db')} 4242:4242`, `chmod ${data} 700`, 'switch 4242:4242'])
  // Missing: created for the user.
  const missing = io()
  assert.deepEqual(runAsUser(join(tmp, 'nope'), NODE, missing.io), { fixed: 1, switched: true })
  assert.deepEqual(missing.calls, [`mkdir ${join(tmp, 'nope')}`, `chown ${join(tmp, 'nope')} 4242:4242`, 'switch 4242:4242'])
})

test('runAsUser: failures say what to do', () => {
  const data = join(tmp, 'volume2')
  mkdirSync(data)
  const eperm = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }) }
  // chown refused (a read-only mount, no CHOWN capability), but the user can write: a warning, and it runs.
  const r = runAsUser(data, NODE, io({ chown: eperm }).io)
  assert.equal(r.switched, true)
  assert.match(r.warning ?? '', /could not give .* to 4242:4242 \(EPERM\)/)
  // chown refused and the user cannot write: the error names the fix.
  assert.throws(() => runAsUser(data, NODE, io({ chown: eperm, writable: () => false }).io),
    (e: RunAsError) => e instanceof RunAsError && /not writable by uid 4242/.test(e.message) && /chown -R 4242:4242/.test(e.hint))
  // No SETUID capability (--cap-drop ALL without --user): never keeps running as root, even when root could write.
  assert.throws(() => runAsUser(data, NODE, io({ switchTo: eperm }).io),
    (e: RunAsError) => /cannot switch to 4242:4242/.test(e.message) && /--user 4242:4242/.test(e.hint))
  assert.throws(() => runAsUser(data, NODE, io({ switchTo: eperm, writable: () => false }).io),
    (e: RunAsError) => /cannot switch to 4242:4242/.test(e.message) && /--user 4242:4242/.test(e.hint))
})

test('unwritableDataDir: only an existing directory the process cannot write to', () => {
  assert.equal(unwritableDataDir(join(tmp, 'missing')), null, 'created on start')
  assert.equal(unwritableDataDir(tmp), null)
  assert.equal(unwritableDataDir(tmp, { ...systemIo, writable: () => false }), tmp)
})

test('the CLI: SEPARE_RUN_AS changes nothing for a process that is not root', { skip: process.getuid?.() === 0 }, () => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/cli.ts'), '--version'], {
    env: { ...process.env, SEPARE_RUN_AS: 'not-a-user', SEPARE_DATA_DIR: join(tmp, 'cli-data'), SEPARE_ENV_FILE: 'none' }, encoding: 'utf8',
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^\d+\.\d+\.\d+/)
})
