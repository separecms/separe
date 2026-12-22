#!/usr/bin/env node
// Prints the SQL that merges the stored switches of several modules into one (src/lib/switch-merge.ts has the rule), for the
// twin migrations of both engines. Use (CONTRIBUTING › Merging modules):
//
//   node scripts/merge-modules.mjs sqlite   --into notifications --parts notifications,digests,chat
//   node scripts/merge-modules.mjs postgres --into notifications --parts notifications,digests,chat
//
//   --on <a,b>   the parts that were on by default      --default-on   the merged module is on by default
//   --keep       the parts keep a switch each, <module>.<part>: the output is complete, without a work table
//
// Paste the output at the top of the migration. It fills the work table switch_merge (one row per place and part) and
// rewrites the switches; the migration then turns its rows into pauses and ends with DROP TABLE switch_merge:
//   level, id   'instance' and '', 'organization' or 'project' and its id
//   part        the former module
//   was_on      1: it was on at this place before
//   held        1: this level had turned it off, and the merged module is on here
import { pathToFileURL } from 'node:url'

export function mergeModulesSql(engine, { into, parts, defaultOn = false, keepSwitches = false }) {
  for (const n of [into, ...Object.keys(parts)]) if (!/^[a-z][a-z_]*$/.test(n)) throw new Error(`Not a module name: ${n}`)
  if (keepSwitches) return keepSwitchesSql(engine, { into, parts, defaultOn })
  const pg = engine === 'postgres'
  const names = Object.keys(parts)
  const isObject = (table, col) => (pg ? `jsonb_typeof(${table}settings::jsonb -> '${col}') = 'object'` : `json_type(${table}settings, '$.${col}') = 'object'`)
  const instance = (p) => (pg
    ? `(SELECT CASE m.value::jsonb -> '${p}' WHEN 'true'::jsonb THEN 1 WHEN 'false'::jsonb THEN 0 END FROM meta m WHERE m.key = 'instance.modules')`
    : `(SELECT CASE json_type(m.value, '$.${p}') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value))`)
  const off = (t) => (pg
    ? `CASE WHEN ${t}.settings::jsonb -> 'modules' -> a.part = 'false'::jsonb THEN 1 ELSE 0 END`
    : `CASE WHEN json_type(${t}.settings, '$.modules.' || a.part) = 'false' THEN 1 ELSE 0 END`)
  const level = (name, table, alias, above) => `INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT '${name}', id, part, was_on, own, CASE WHEN any_own = 1 THEN off ELSE 0 END, CASE WHEN any_own = 1 THEN own ELSE base END FROM (
  SELECT x.*, MAX(own) OVER (PARTITION BY id) AS any_own FROM (
    SELECT y.*, CASE WHEN base = 1 AND off = 0 THEN 1 ELSE 0 END AS own, CASE WHEN above_on = 1 AND off = 0 THEN 1 ELSE 0 END AS was_on FROM (
      SELECT ${alias}.id, a.part, a.was_on AS above_on, a.base, ${off(alias)} AS off
      FROM ${table} ${alias} JOIN switch_merge a ON ${above}
    ) y
  ) x
) z;`
  const metaIsMap = pg ? "key = 'instance.modules' AND CASE WHEN key = 'instance.modules' THEN jsonb_typeof(value::jsonb) = 'object' ELSE false END"
    : "key = 'instance.modules' AND json_valid(value) AND json_type(value) = 'object'"
  const gone = [...new Set([...names, into])]
  const settings = (table, name) => [
    pg ? `UPDATE ${table} SET settings = jsonb_set(settings::jsonb, '{modules}', (settings::jsonb -> 'modules') - '${gone.join("' - '")}')::text WHERE ${isObject('', 'modules')};`
      : `UPDATE ${table} SET settings = json_remove(settings, ${gone.map((n) => `'$.modules.${n}'`).join(', ')}) WHERE ${isObject('', 'modules')};`,
    pg ? `UPDATE ${table} SET settings = jsonb_set(settings::jsonb, '{modules,${into}}', 'false'::jsonb)::text`
      : `UPDATE ${table} SET settings = json_set(settings, '$.modules.${into}', json('false'))`,
    `WHERE ${isObject('', 'modules')} AND id IN (SELECT id FROM switch_merge WHERE level = '${name}' GROUP BY id HAVING MAX(own) = 0);`,
    pg ? `UPDATE ${table} SET settings = (settings::jsonb - 'modules')::text WHERE settings::jsonb -> 'modules' = '{}'::jsonb;`
      : `UPDATE ${table} SET settings = json_remove(settings, '$.modules') WHERE json_extract(settings, '$.modules') = '{}';`,
  ].join('\n')
  const differs = `(SELECT MAX(own) FROM switch_merge WHERE level = 'instance') = ${defaultOn ? 0 : 1}`
  return `-- The switches of ${names.join(', ')} become the switch of ${into} (scripts/merge-modules.mjs; the rule: src/lib/switch-merge.ts).
CREATE TABLE switch_merge (level TEXT NOT NULL, id TEXT NOT NULL, part TEXT NOT NULL, was_on INTEGER NOT NULL, own INTEGER NOT NULL, held INTEGER NOT NULL, base INTEGER NOT NULL, PRIMARY KEY (level, id, part));
INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT 'instance', '', part, is_on, is_on, CASE WHEN any_on = 1 AND is_on = 0 THEN 1 ELSE 0 END, CASE WHEN any_on = 1 THEN is_on ELSE 1 END FROM (
  SELECT p.*, MAX(is_on) OVER () AS any_on FROM (
${names.map((p) => `    SELECT '${p}' AS part, COALESCE(${instance(p)}, ${parts[p] ? 1 : 0}) AS is_on`).join(' UNION ALL\n')}
  ) p
) x;
${level('organization', 'organizations', 'o', "a.level = 'instance'")}
${level('project', 'projects', 'p', "a.level = 'organization' AND a.id = p.organization_id")}

DELETE FROM meta WHERE key = 'instance.modules' AND value = 'null';
UPDATE meta SET value = ${pg ? `(value::jsonb - '${gone.join("' - '")}')::text` : `json_remove(value, ${gone.map((n) => `'$.${n}'`).join(', ')})`} WHERE ${metaIsMap};
INSERT INTO meta (key, value) SELECT 'instance.modules', '{}' WHERE ${differs} ON CONFLICT (key) DO NOTHING;
UPDATE meta SET value = ${pg ? `jsonb_set(value::jsonb, '{${into}}', '${!defaultOn}'::jsonb)::text` : `json_set(value, '$.${into}', json('${!defaultOn}'))`} WHERE ${metaIsMap} AND ${differs};
DELETE FROM meta WHERE key = 'instance.modules' AND value = '{}';
${settings('organizations', 'organization')}
${settings('projects', 'project')}
`
}

/** The parts become `<into>.<part>` in the same stored maps; a level that had turned off every part has the module off. */
function keepSwitchesSql(engine, { into, parts, defaultOn }) {
  const pg = engine === 'postgres'
  const names = Object.keys(parts)
  if (names.includes(into)) throw new Error(`${into} cannot be a part of itself`)
  // `map` is the stored map (JSON): instance.modules itself, or the modules of a settings column.
  const isOff = (map, p, dflt) => (pg ? `COALESCE(${map} -> '${p}', '${dflt}'::jsonb) ${dflt ? '=' : '<>'} '${dflt ? 'false' : 'true'}'::jsonb`
    : `COALESCE(json_type(${map}, '$.${p}'), '${dflt}') ${dflt ? '=' : '<>'} '${dflt ? 'false' : 'true'}'`)
  const allOff = (map, dflt) => names.map((p) => isOff(map, p, dflt(p))).join(' AND ')
  const moved = (map) => (pg
    ? `(${map} - '${[...names, into].join("' - '")}') || jsonb_strip_nulls(jsonb_build_object(${names.map((p) => `'${into}.${p}', CASE WHEN jsonb_typeof(${map} -> '${p}') = 'boolean' THEN ${map} -> '${p}' END`).join(', ')}))`
    : `json_patch(json_remove(${map}, ${[...names, into].map((p) => `'$.${p}'`).join(', ')}), json_object(${names.map((p) => `'${into}.${p}', json(CASE json_type(${map}, '$.${p}') WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE 'null' END)`).join(', ')}))`)
  const withModule = (map, when, on) => (pg
    ? `${moved(map)} || CASE WHEN ${when} THEN '{"${into}": ${on}}'::jsonb ELSE '{}'::jsonb END`
    : `json_patch(${moved(map)}, CASE WHEN ${when} THEN '{"${into}": ${on}}' ELSE '{}' END)`)
  const instanceMap = pg ? 'value::jsonb' : 'value'
  // The server's map: the module is stored where it differs from its default.
  const off = `(${allOff(instanceMap, (p) => parts[p])})`
  const metaIsMap = pg ? "key = 'instance.modules' AND CASE WHEN key = 'instance.modules' THEN jsonb_typeof(value::jsonb) = 'object' ELSE false END"
    : "key = 'instance.modules' AND CASE WHEN json_valid(value) THEN json_type(value) = 'object' ELSE 0 END"
  // Without a stored map every part has its default: the module needs a row only when its own default says otherwise.
  const defaultSome = Object.values(parts).some(Boolean)
  const insert = defaultSome === defaultOn ? '' : `INSERT INTO meta (key, value) VALUES ('instance.modules', '{}') ON CONFLICT (key) DO NOTHING;\n`
  const settings = (table) => {
    const map = pg ? "(settings::jsonb -> 'modules')" : "json_extract(settings, '$.modules')"
    // Below the server a level stores "off": a missing value inherits.
    const next = withModule(map, allOff(map, () => true), false)
    return pg
      ? `UPDATE ${table} SET settings = jsonb_set(settings::jsonb, '{modules}', ${next})::text WHERE jsonb_typeof(settings::jsonb -> 'modules') = 'object' AND (${names.map((p) => `${map} -> '${p}' IS NOT NULL`).join(' OR ')});`
      : `UPDATE ${table} SET settings = json_set(settings, '$.modules', json(${next})) WHERE json_type(settings, '$.modules') = 'object' AND (${names.map((p) => `json_type(settings, '$.modules.${p}') IS NOT NULL`).join(' OR ')});`
  }
  return `-- The switches of ${names.join(', ')} become ${names.map((p) => `${into}.${p}`).join(', ')}, parts of ${into} (scripts/merge-modules.mjs --keep; the rule: src/lib/switch-merge.ts).
DELETE FROM meta WHERE key = 'instance.modules' AND value = 'null';
${insert}UPDATE meta SET value = ${pg ? `(${withModule(instanceMap, defaultOn ? off : `NOT ${off}`, !defaultOn)})::text` : withModule(instanceMap, defaultOn ? off : `NOT ${off}`, !defaultOn)} WHERE ${metaIsMap};
DELETE FROM meta WHERE key = 'instance.modules' AND value = '{}';
${settings('organizations')}
${settings('projects')}
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [engine, ...rest] = process.argv.slice(2)
  const arg = (n) => { const i = rest.indexOf(`--${n}`); return i < 0 ? null : rest[i + 1] }
  if (!['sqlite', 'postgres'].includes(engine) || !arg('into') || !arg('parts')) {
    console.error('Usage: node scripts/merge-modules.mjs sqlite|postgres --into <module> --parts <a,b,c> [--on <a,b>] [--default-on] [--keep]')
    process.exit(1)
  }
  const on = (arg('on') ?? '').split(',')
  process.stdout.write(mergeModulesSql(engine, { into: arg('into'), parts: Object.fromEntries(arg('parts').split(',').map((p) => [p, on.includes(p)])), defaultOn: rest.includes('--default-on'), keepSwitches: rest.includes('--keep') }))
}
