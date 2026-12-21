// 0.37 (A1, TES-373): chat with tool calling over streaming, against a local mock server (no network): the Anthropic
// Messages API (SSE events, tool_use blocks with partial JSON, thinking blocks replayed unchanged, cache usage) and an
// OpenAI-compatible /chat/completions (delta tool_calls by index, usage with OpenRouter's cost); the chain falls back
// before the first streamed token and never after it.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AnthropicProvider, ChainProvider, OpenAiCompatibleProvider, type ChatEvent, type ChatRequest, type LlmProvider } from '../src/ai/provider.ts'
import { providerFacts } from '../src/ai/provider-errors.ts'

const bodies: { path: string; body: any; headers: Record<string, unknown> }[] = []
let mode = 'ok'
const sse = (events: [string | null, unknown][]) => events.map(([e, d]) => `${e ? `event: ${e}\n` : ''}data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`).join('')
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null
    bodies.push({ path: String(req.url), body, headers: req.headers })
    if (req.url === '/down/v1/chat/completions') { res.statusCode = 503; res.end('{"error":{"message":"down"}}'); return }
    res.setHeader('content-type', 'text/event-stream')
    if (req.url === '/anthropic/v1/messages') {
      const tool = body.messages.some((m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result'))
      const events: [string, unknown][] = [['message_start', { type: 'message_start', message: { model: 'claude-test', usage: { input_tokens: 50, cache_read_input_tokens: 200, cache_creation_input_tokens: 10, output_tokens: 1 } } }]]
      if (mode === 'cut') {
        events.push(
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'query', input: {} } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query": "*[_ty' } }],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          ['message_delta', { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 100 } }],
        )
      } else if (!tool) {
        events.push(
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } }],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }],
          ['ping', { type: 'ping' }],
          ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Look' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ing.' } }],
          ['content_block_stop', { type: 'content_block_stop', index: 1 }],
          ['content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'query', input: {} } }],
          ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query": "*[_ty' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'pe == \\"post\\"]"}' } }],
          ['content_block_stop', { type: 'content_block_stop', index: 2 }],
          ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } }],
          ['message_stop', { type: 'message_stop' }],
        )
      } else if (mode === 'refuse') {
        events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } }, usage: { output_tokens: 0 } }])
      } else {
        events.push(
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Two posts.' } }],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }],
        )
      }
      res.end(sse(events))
      return
    }
    if (req.url?.endsWith('/chat/completions')) {
      const chunk = (delta: unknown, finish: string | null = null) => ({ model: 'openai/gpt-4o-mini', choices: [{ index: 0, delta, finish_reason: finish }] })
      if (mode === 'midstream') { res.end(sse([[null, chunk({ content: 'Hel' })], [null, { error: { message: 'upstream reset' } }]])); return }
      if (mode === 'cut') {
        res.end(sse([[null, chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'query', arguments: '{"query":"*[_ty' } }] })], [null, chunk({}, 'length')], [null, '[DONE]']]))
        return
      }
      const hasTool = body.messages.some((m: any) => m.role === 'tool')
      res.end(sse(hasTool ? [
        [null, chunk({ role: 'assistant', content: 'Found ' })],
        [null, chunk({ content: 'two.' }, 'stop')],
        [null, { model: 'openai/gpt-4o-mini', choices: [], usage: { prompt_tokens: 300, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 100 }, cost: 0.00042 } }],
        [null, '[DONE]'],
      ] : [
        [null, chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'get_documents', arguments: '' } }] })],
        [null, chunk({ tool_calls: [{ index: 0, function: { arguments: '{"ids":' } }] })],
        [null, chunk({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } }] })],
        [null, chunk({ tool_calls: [{ index: 0, function: { arguments: '["p1"]}' } }] }, 'tool_calls')],
        [null, { choices: [], usage: { prompt_tokens: 200, completion_tokens: 20, cost: 0.0002 } }],
        [null, '[DONE]'],
      ]))
      return
    }
    res.statusCode = 404
    res.end()
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
after(() => server.close())

async function run(p: LlmProvider, req: ChatRequest) {
  const events: ChatEvent[] = []
  for await (const e of p.chat!(req)) events.push(e)
  return { events, text: events.filter((e) => e.type === 'text').map((e: any) => e.text).join(''), calls: events.filter((e) => e.type === 'tool_call').map((e: any) => e.call), done: (events.at(-1) as any).result }
}
const tools = [{ name: 'query', description: 'Run a query', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }]

test('Anthropic: streamed text, tool_use with partial JSON, thinking kept and replayed, cache usage', async () => {
  mode = 'ok'
  const p = new AnthropicProvider({ apiKey: 'sk-ant-test', baseUrl: `${base}/anthropic`, model: 'claude-test', maxRetries: 0 })
  const first = await run(p, { system: [{ text: 'SYS' }], messages: [{ role: 'user', content: 'Which posts?' }], tools })
  assert.equal(first.text, 'Looking.')
  assert.deepEqual(first.calls, [{ id: 'toolu_1', name: 'query', arguments: { query: '*[_type == "post"]' } }])
  assert.equal(first.done.stopReason, 'tool_use')
  assert.deepEqual(first.done.usage, { inputTokens: 260, outputTokens: 30, cachedInputTokens: 200 })
  const req = bodies.at(-1)!
  assert.equal(req.body.stream, true)
  assert.deepEqual(req.body.tools, [{ name: 'query', description: 'Run a query', input_schema: tools[0].parameters }])
  assert.equal(req.body.system[0].cache_control.type, 'ephemeral')
  assert.equal(req.headers['x-api-key'], 'sk-ant-test')
  const thinking = first.done.message.native.blocks[0]
  assert.deepEqual(thinking, { type: 'thinking', thinking: 'plan', signature: 'sig-1' })
  // Next request: the assistant turn goes back with its blocks unchanged; tool results are one user message.
  const second = await run(p, { system: [{ text: 'SYS' }], tools, messages: [{ role: 'user', content: 'Which posts?' }, first.done.message, { role: 'tool', toolCallId: 'toolu_1', name: 'query', content: '[2 rows]' }] })
  assert.equal(second.text, 'Two posts.')
  assert.equal(second.done.stopReason, 'end')
  const sent = bodies.at(-1)!.body.messages
  assert.deepEqual(sent.map((m: any) => m.role), ['user', 'assistant', 'user'])
  assert.deepEqual(sent[1].content[0], { type: 'thinking', thinking: 'plan', signature: 'sig-1' })
  assert.deepEqual(sent[2].content, [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '[2 rows]' }])
  // Another model gets the text and tool calls without thinking blocks.
  const other = new AnthropicProvider({ apiKey: 'sk-ant-test', baseUrl: `${base}/anthropic`, model: 'claude-other', maxRetries: 0 })
  await run(other, { system: [{ text: 'S' }], tools, messages: [{ role: 'user', content: 'Q' }, first.done.message, { role: 'tool', toolCallId: 'toolu_1', name: 'query', content: 'r' }] })
  assert.ok(!bodies.at(-1)!.body.messages[1].content.some((b: any) => b.type === 'thinking'))
  // A refusal is a stop reason, with the raw stop details for the log.
  mode = 'refuse'
  const refused = await run(p, { system: [{ text: 'S' }], tools, messages: [{ role: 'user', content: 'Q' }, first.done.message, { role: 'tool', toolCallId: 'toolu_1', name: 'query', content: 'r' }] })
  assert.equal(refused.done.stopReason, 'refusal')
  assert.equal((refused.done.raw.usage as any).stop_details.category, 'cyber')
  mode = 'ok'
})

test('OpenAI-compatible: tool_calls by index across chunks, usage with cost and cached tokens, tool messages', async () => {
  const p = new OpenAiCompatibleProvider({ baseUrl: `${base}/openrouter/api/v1`, apiKey: 'sk-or-test', model: 'openai/gpt-4o-mini', name: 'openrouter', maxRetries: 0 })
  const first = await run(p, { system: [{ text: 'SYS' }], messages: [{ role: 'user', content: 'Find p1' }], tools })
  assert.deepEqual(first.calls, [{ id: 'call_a', name: 'get_documents', arguments: { ids: ['p1'] } }, { id: 'call_b', name: 'search', arguments: { query: 'x' } }])
  assert.equal(first.done.stopReason, 'tool_use')
  assert.deepEqual(first.done.usage, { inputTokens: 200, outputTokens: 20, costUsd: 0.0002 })
  const req = bodies.at(-1)!
  assert.equal(req.headers.authorization, 'Bearer sk-or-test')
  assert.equal(req.body.stream, true)
  assert.deepEqual(req.body.stream_options, { include_usage: true })
  assert.deepEqual(req.body.tools[0], { type: 'function', function: { name: 'query', description: 'Run a query', parameters: tools[0].parameters } })
  assert.deepEqual(req.body.messages[0], { role: 'system', content: 'SYS' })
  const second = await run(p, { system: [{ text: 'SYS' }], tools, messages: [{ role: 'user', content: 'Find p1' }, first.done.message,
    { role: 'tool', toolCallId: 'call_a', name: 'get_documents', content: '{}' }, { role: 'tool', toolCallId: 'call_b', name: 'search', content: '[]' }] })
  assert.equal(second.text, 'Found two.')
  assert.deepEqual(second.done.usage, { inputTokens: 300, outputTokens: 12, cachedInputTokens: 100, costUsd: 0.00042 })
  const msgs = bodies.at(-1)!.body.messages
  assert.deepEqual(msgs[2], { role: 'assistant', content: null, tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'get_documents', arguments: '{"ids":["p1"]}' } }, { id: 'call_b', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } }] })
  assert.deepEqual(msgs[3], { role: 'tool', tool_call_id: 'call_a', content: '{}' })
})

test('chain: falls back before the first token (cost priced per entry), never after streaming started', async () => {
  const down = new OpenAiCompatibleProvider({ baseUrl: `${base}/down/v1`, model: 'down-1', maxRetries: 0 })
  const up = new OpenAiCompatibleProvider({ baseUrl: `${base}/up/v1`, model: 'up-1', maxRetries: 0 })
  const chain = new ChainProvider([{ provider: down, vision: null, price: null }, { provider: up, vision: null, price: { input: 1, output: 2 } }])
  const r = await run(chain, { system: [{ text: 'S' }], messages: [{ role: 'user', content: 'Q' }], tools })
  assert.equal(r.done.fallbackFrom[0].code, 'agent_provider_error')
  assert.equal(r.done.usage.costUsd, 0.0002, 'a provider-reported cost wins over the price')
  mode = 'midstream'
  const chain2 = new ChainProvider([{ provider: up, vision: null, price: null }, { provider: down, vision: null, price: null }])
  await assert.rejects(run(chain2, { system: [{ text: 'S' }], messages: [{ role: 'user', content: 'Q' }] }), (e: any) => e.code === 'agent_provider_error' && providerFacts(e).answer === 'upstream reset' && !/upstream/.test(e.message))
  mode = 'ok'
  // A chain without chat-capable entries says so.
  const noChat: LlmProvider = { name: 'x', model: 'x', complete: async () => ({ output: {} }) }
  await assert.rejects(run(new ChainProvider([{ provider: noChat, vision: null, price: null }]), { system: [{ text: 'S' }], messages: [] }), (e: any) => e.code === 'llm_chat_unavailable')
})

test('TES-932: a message cut off inside a tool call says max_tokens and keeps the broken arguments apart, on both APIs', async () => {
  mode = 'cut'
  try {
    for (const p of [new AnthropicProvider({ apiKey: 'sk-ant-test', baseUrl: `${base}/anthropic`, model: 'claude-test', maxRetries: 0 }), new OpenAiCompatibleProvider({ baseUrl: `${base}/up/v1`, model: 'up-1', maxRetries: 0 })]) {
      const { done } = await run(p, { system: [{ id: 's', text: 's', cache: 'none' }], messages: [{ role: 'user', content: 'q' }], tools } as never)
      assert.equal(done.stopReason, 'max_tokens', p.name)
      assert.equal(done.message.toolCalls.length, 1)
      assert.deepEqual(done.message.toolCalls[0].arguments, {})
      assert.equal(done.message.toolCalls[0].invalidArguments, '{"query":"*[_ty'.replace(':"', p.name === 'anthropic' ? ': "' : ':"'))
    }
  } finally { mode = 'ok' }
})

test('cancel: an aborted request stops with client_closed', async () => {
  const p = new OpenAiCompatibleProvider({ baseUrl: `${base}/up/v1`, model: 'up-1', maxRetries: 0 })
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(run(p, { system: [{ text: 'S' }], messages: [{ role: 'user', content: 'Q' }], signal: ac.signal }), (e: any) => e.code === 'client_closed')
})
