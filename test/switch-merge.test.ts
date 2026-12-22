// TES-889: the stored switches of modules that become one module (src/lib/switch-merge.ts, and the same rule as SQL from
// scripts/merge-modules.mjs), over every combination of the server, organization and project levels, on both engines:
//   - the SQL of a migration and the function agree on every stored map and every held part;
//   - whatever they store, a part runs after the merge exactly where it ran before, and the module is on exactly where
//     any part was. That is worked out here from the switches alone, not from the function;
//   - parts that keep a switch (TES-891: workspace) run exactly where they ran, and go on answering later switches as before.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeEngines, engines, migrationSql } from './engines.ts'
import { resolveSwitch, type SwitchLevels } from '../src/lib/switches.ts'
import { mergeSwitches, type MergedLevel, type SwitchMerge } from '../src/lib/switch-merge.ts'
import { mergeModulesSql } from '../scripts/merge-modules.mjs'
import { MERGED_MODULES, withoutFormerModules } from '../src/modules.ts'

after(closeEngines)
type Map3 = Record<string, boolean>
type Db = { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): any[] } }

/** Every way to store some of `names` with one of `values` (or not at all). */
function combos(names: string[], values: boolean[]): Map3[] {
  return names.reduce<Map3[]>((all, n) => all.flatMap((m) => [m, ...values.map((v) => ({ ...m, [n]: v }))]), [{}])
}
const CASES: { name: string; merge: SwitchMerge }[] = [
  { name: 'one of the parts keeps its name, all off by default', merge: MERGED_MODULES[0]! },
  { name: 'parts that keep a switch each', merge: MERGED_MODULES[1]! },
  { name: 'parts that keep a switch, all off by default like the module', merge: { into: 'joined', defaultOn: false, parts: { alpha: false, beta: false }, keepSwitches: true } },
  { name: 'a new name, on by default, with a part on by default', merge: { into: 'joined', defaultOn: true, parts: { alpha: true, beta: false, gamma: false } } },
]
const settingsOf = (modules: Map3 | null) => ({ title: 'kept', ...(modules && Object.keys(modules).length ? { modules } : {}) })

for (const c of CASES) {
  const parts = Object.keys(c.merge.parts)
  // An organization and a project store "off"; a stored true means nothing there, so one combination has it.
  const lower = [...combos(parts, [false]), { [parts[0]!]: true, [parts[1]!]: false, other: false }]

  if (c.merge.keepSwitches) test(`the rule: a part is on after the merge exactly where it was (${c.name})`, () => {
    const name = (part: string) => `${c.merge.into}.${part}`
    const was = (part: string, l: SwitchLevels) => resolveSwitch(part, l, { instance: c.merge.parts[part]! }).enabled
    const now = (part: string, l: SwitchLevels) => resolveSwitch(c.merge.into, l, { instance: c.merge.defaultOn }).enabled && resolveSwitch(name(part), l, { instance: c.merge.parts[part]! }).enabled
    let checked = 0
    for (const instance of combos(parts, [true, false])) {
      const i = mergeSwitches(c.merge, instance, null)
      for (const org of lower) {
        const o = mergeSwitches(c.merge, org, i.base)
        for (const project of lower) {
          const p = mergeSwitches(c.merge, project, o.base)
          const before: SwitchLevels[] = [{ instance }, { instance, organization: org }, { instance, organization: org, project }]
          const after: SwitchLevels[] = [{ instance: i.stored }, { instance: i.stored, organization: o.stored }, { instance: i.stored, organization: o.stored, project: p.stored }]
          for (const [n, l] of before.entries()) for (const part of parts) {
            assert.equal(now(part, after[n]!), was(part, l), `${part} at ${JSON.stringify(l)}`)
            checked++
          }
          for (const [m, stored] of [[i, instance], [o, org], [p, project]] as const) {
            assert.deepEqual(m.held, [], 'nothing is paused: the switches themselves stay')
            for (const part of parts) assert.equal(m.stored?.[name(part)], stored[part], `what a level decided about ${part} is kept`)
          }
          // The module is off only at a level that had every part off, so one part switched on later acts as it did.
          if (o.stored?.[c.merge.into] === false) assert.ok(parts.every((x) => org[x] === false))
          assert.equal(p.stored?.other, project.other, 'another module\'s switch stays')
        }
      }
    }
    assert.ok(checked > 1000, String(checked))
  })
  else test(`the rule: a part runs after the merge where it ran before (${c.name})`, () => {
    const on = (stored: Map3, name: string, dflt: boolean) => stored[name] ?? dflt
    let checked = 0
    for (const instance of combos(parts, [true, false])) {
      const i = mergeSwitches(c.merge, instance, null)
      for (const org of lower) {
        const o = mergeSwitches(c.merge, org, i.base)
        for (const project of lower) {
          const p = mergeSwitches(c.merge, project, o.base)
          const levels: [Map3, MergedLevel][] = [[instance, i], [org, o], [project, p]]
          for (let depth = 1; depth <= 3; depth++) {
            const seen = levels.slice(0, depth)
            const before = (part: string) => seen.every(([was], n) => (n ? was[part] !== false : on(was, part, c.merge.parts[part]!)))
            const moduleOn = seen.every(([, now], n) => (n ? now.stored?.[c.merge.into] !== false : on((now.stored ?? {}) as Map3, c.merge.into, c.merge.defaultOn)))
            const where = JSON.stringify([instance, org, project].slice(0, depth))
            assert.equal(moduleOn, parts.some(before), `the module at ${where}`)
            if (moduleOn) for (const part of parts) assert.equal(!seen.some(([, now]) => now.held.includes(part)), before(part), `${part} at ${where}`)
            checked++
          }
          // Off below, then on again: what a level itself had turned off is held there or still stored as off.
          assert.ok(!Object.keys(p.stored ?? {}).some((k) => parts.includes(k) && k !== c.merge.into), 'no former name is left')
          assert.equal(p.stored?.other, project.other, 'another module\'s switch stays')
        }
      }
    }
    assert.ok(checked > 5000, String(checked))
  })

  for (const e of engines()) {
    test(`${e.name}: the SQL of the migration and the function agree (${c.name})`, { skip: e.skip }, () => {
      const db = e.open() as unknown as Db
      const sql = mergeModulesSql(e.name, c.merge)
      const now = new Date().toISOString()
      const orgs = lower.map((modules, n) => ({ id: `org_${n}`, modules }))
      const projects = orgs.flatMap((o) => lower.map((modules, n) => ({ id: `p_${o.id}_${n}`, org: o, modules })))
      db.prepare('DELETE FROM projects').run(); db.prepare('DELETE FROM organizations').run()
      const addOrg = db.prepare('INSERT INTO organizations (id, name, slug, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      for (const o of orgs) addOrg.run(o.id, o.id, o.id.replace('_', '-'), '{}', now, now)
      const addProject = db.prepare('INSERT INTO projects (id, name, organization_id, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      for (const p of projects) addProject.run(p.id, p.id, p.org.id, '{}', now, now)
      const setOrg = db.prepare('UPDATE organizations SET settings = ? WHERE id = ?'), setProject = db.prepare('UPDATE projects SET settings = ? WHERE id = ?')
      for (const instance of [...combos(parts, [true, false]), null, { ...combos(parts, [true]).at(-1)!, other: true }]) {
        db.prepare("DELETE FROM meta WHERE key = 'instance.modules'").run()
        if (instance) db.prepare("INSERT INTO meta (key, value) VALUES ('instance.modules', ?)").run(JSON.stringify(instance))
        for (const o of orgs) setOrg.run(JSON.stringify(settingsOf(o.modules)), o.id)
        for (const p of projects) setProject.run(JSON.stringify(settingsOf(p.modules)), p.id)
        db.exec(sql)
        const held = new Map<string, string[]>()
        if (!c.merge.keepSwitches) for (const r of db.prepare('SELECT level, id, part FROM switch_merge WHERE held = 1').all()) held.set(`${r.level}:${r.id}`, [...(held.get(`${r.level}:${r.id}`) ?? []), r.part])
        if (!c.merge.keepSwitches) db.exec('DROP TABLE switch_merge')
        const heldAt = (k: string) => (held.get(k) ?? []).sort()
        const i = mergeSwitches(c.merge, instance as Map3 | null, null)
        const where = JSON.stringify(instance)
        const meta = db.prepare("SELECT value FROM meta WHERE key = 'instance.modules'").all()[0]
        assert.deepEqual(meta ? JSON.parse(meta.value) : null, i.stored, where)
        assert.deepEqual(heldAt('instance:'), [...i.held].sort(), where)
        const orgNow = new Map(db.prepare('SELECT id, settings FROM organizations').all().map((r) => [r.id, JSON.parse(r.settings)]))
        const projectNow = new Map(db.prepare('SELECT id, settings FROM projects').all().map((r) => [r.id, JSON.parse(r.settings)]))
        const bases = new Map<string, readonly string[]>()
        for (const o of orgs) {
          const m = mergeSwitches(c.merge, o.modules, i.base)
          bases.set(o.id, m.base)
          assert.deepEqual(orgNow.get(o.id), settingsOf(m.stored as Map3 | null), `${where} ${JSON.stringify(o.modules)}`)
          assert.deepEqual(heldAt(`organization:${o.id}`), [...m.held].sort(), `${where} ${JSON.stringify(o.modules)}`)
        }
        for (const p of projects) {
          const m = mergeSwitches(c.merge, p.modules, bases.get(p.org.id)!)
          const at = `${where} ${JSON.stringify(p.org.modules)} ${JSON.stringify(p.modules)}`
          assert.deepEqual(projectNow.get(p.id), settingsOf(m.stored as Map3 | null), at)
          assert.deepEqual(heldAt(`project:${p.id}`), [...m.held].sort(), at)
        }
      }
    })
  }
}

test('migrations 113 and 120 have the generated SQL of their merge, on both engines', () => {
  for (const [n, file] of ['113_one_notifications_module.sql', '120_one_workspace_module.sql'].entries()) for (const engine of ['sqlite', 'postgres'] as const) {
    assert.ok(migrationSql(engine, file).includes(mergeModulesSql(engine, MERGED_MODULES[n]!).trim()), `${engine} ${file}: run scripts/merge-modules.mjs again and paste its output`)
  }
})

test('a settings file from before: the former switches read as the merged one; a file of this version is untouched', () => {
  const read = (modules: Map3) => (withoutFormerModules({ modules }) as { modules?: Map3 | null }).modules
  assert.deepEqual(read({ digests: false, feeds: false }), { feeds: false }, 'one part off, the others on: on')
  assert.deepEqual(read({ notifications: false, digests: false, chat: false, feeds: false }), { notifications: false, feeds: false })
  assert.deepEqual(read({ notifications: false, feeds: false }), { notifications: false, feeds: false })
  // Parts that keep a switch: what the file says, under the new names.
  assert.deepEqual(read({ notes: false, feeds: false }), { 'workspace.notes': false, feeds: false })
  assert.deepEqual(read({ comments: false, discussions: false, notes: false }), { workspace: false, 'workspace.comments': false, 'workspace.discussions': false, 'workspace.notes': false })
  assert.deepEqual(read({ 'workspace.notes': false, workspace: false }), { 'workspace.notes': false, workspace: false })
})
