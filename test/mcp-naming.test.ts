// TES-517 (B16): one naming rule for built-in MCP tools, <verb>_<noun> with the verb from TOOL_VERBS (src/mcp/naming.ts,
// CONTRIBUTING § MCP tools). A new tool that breaks the rule fails here. Plugin tools carry their plugin's prefix
// instead (src/plugins/runtime.ts checks that).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOOL_NAME_EXCEPTIONS, TOOL_VERBS, TOOL_VERB_SYNONYMS, toolNameProblem } from '../src/mcp/naming.ts'
import { runtimeSurface } from '../scripts/check-docs-coverage.mjs'

test('toolNameProblem: verb_noun, listed verbs, synonyms named', () => {
  assert.equal(toolNameProblem('list_documents'), null)
  assert.equal(toolNameProblem('upsert_view'), null)
  assert.match(toolNameProblem('documents')!, /verb/)
  assert.match(toolNameProblem('listDocuments')!, /snake_case/)
  assert.match(toolNameProblem('save_view')!, /use upsert/)
  assert.match(toolNameProblem('erase_analytics')!, /use delete/)
  assert.match(toolNameProblem('frobnicate_document')!, /TOOL_VERBS/)
  assert.match(toolNameProblem('document_actions')!, /TOOL_VERBS/)
  for (const n of TOOL_NAME_EXCEPTIONS) assert.equal(toolNameProblem(n), null)
  assert.match(toolNameProblem('republish')!, /verb/, 'the exceptions are a closed list')
})

test('the verb lists do not overlap', () => {
  assert.equal(new Set(TOOL_VERBS).size, TOOL_VERBS.length)
  for (const v of Object.keys(TOOL_VERB_SYNONYMS)) assert.ok(!(TOOL_VERBS as readonly string[]).includes(v), `${v} is both a verb and a synonym`)
})

test('every built-in MCP tool follows the naming rule', async () => {
  const { tools } = await runtimeSurface() as { tools: { name: string; file: string }[] }
  assert.ok(tools.length > 150, 'the catalog is complete')
  const problems = tools.map((t) => [t, toolNameProblem(t.name)] as const).filter(([, p]) => p).map(([t, p]) => `${t.name} (${t.file}): ${p}`)
  assert.deepEqual(problems, [], 'Rename the tool (CONTRIBUTING § MCP tools)')
  for (const n of TOOL_NAME_EXCEPTIONS) assert.ok(tools.some((t) => t.name === n), `${n} is no longer a tool: remove it from TOOL_NAME_EXCEPTIONS`)
  const used = new Set(tools.map((t) => t.name.split('_')[0]))
  assert.deepEqual(TOOL_VERBS.filter((v) => !used.has(v)), [], 'verbs no tool uses: remove them from TOOL_VERBS')
})
