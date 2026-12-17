// TES-694: "writes:<group>" holds the tools of a group that change something; its read-only tools run without approval.
// The "Ask before admin changes" preset uses it, so reading instance or organization settings does not wait for a person.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { covers, decide, normalizePolicy, describePolicy, POLICY_PRESETS } from '../src/mcp/policy.ts'

const read = (group: string, name = 'get_x') => ({ name, group, readOnly: true })
const write = (group: string, name = 'update_x') => ({ name, group, readOnly: false })

test('writes:<group> covers the writes of the group and its subgroups, never the reads', () => {
  assert.equal(covers('writes:admin', write('admin.members')), true)
  assert.equal(covers('writes:admin', read('admin.members')), false)
  assert.equal(covers('writes:instance', write('instance.firewall')), true)
  assert.equal(covers('writes:instance', read('instance')), false)
  assert.equal(covers('writes:admin', write('content.write')), false)
  // A write that also counts as another group is covered through it.
  assert.equal(covers('writes:content.publish', { name: 'update_assets', group: 'media', readOnly: false, also: ['content.publish'] }), true)
})

test('"Ask before admin changes": admin, instance and organization reads run, their writes wait', () => {
  const p = POLICY_PRESETS.admin.policy
  for (const g of ['admin.tokens', 'admin.audit', 'instance', 'instance.firewall', 'organizations']) {
    assert.equal(decide(p, read(g)).approval, false, `a read of ${g} runs`)
    assert.equal(decide(p, write(g)).approval, true, `a write of ${g} waits`)
  }
  // TES-856: promoting and copying to another server always wait for a person, so the preset does not name ops.copy.
  assert.deepEqual(p.requireApproval, ['writes:admin', 'writes:instance', 'writes:organizations'])
  assert.equal(decide(p, write('ops.copy')).approval, false)
  // TES-856: restoring a snapshot is Studio only for agents (src/auth/agent-boundaries.ts), so no policy entry names it.
  assert.ok(!p.requireApproval?.includes('restore_snapshot'))
  assert.equal(decide(p, write('content.write')).approval, false)
})

test('a policy accepts writes:<group> and refuses writes:<tool> and unknown groups', () => {
  assert.deepEqual(normalizePolicy({ requireApproval: ['writes:admin', 'writes:admin.members', 'writes'] }).requireApproval, ['writes:admin', 'writes:admin.members', 'writes'])
  assert.throws(() => normalizePolicy({ requireApproval: ['writes:get_settings'] }), /must name a tool group/)
  assert.throws(() => normalizePolicy({ requireApproval: ['writes:admin.nothing'] }), /unknown tool group|must name a tool group/)
  assert.throws(() => normalizePolicy({ requireApproval: ['writes:'] }), /not a tool or group name/)
  // TES-791: plain words, never group keys.
  assert.equal(describePolicy({ requireApproval: ['writes:admin', 'ops.copy'] }), 'Asks a person before copying to another server and changes to project administration')
  assert.equal(describePolicy({ requireApproval: ['writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations'] }),
    'Asks a person before changes to members, tokens, the server and organizations')
  assert.equal(describePolicy({ requireApproval: ['content.publish'] }), 'Asks a person before publishing')
  assert.equal(describePolicy({ requireApproval: ['writes'] }), 'Asks a person before every change')
  assert.equal(describePolicy({ requireApproval: ['analytics'] }), 'Asks a person before using analytics')
  assert.equal(describePolicy({ requireApproval: [] }), 'Runs every tool its role allows')
})
