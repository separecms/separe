// 0.31.1: the Studio stays reachable when the browser sends more than Node's default 16 KB of headers (on localhost,
// cookies of other local apps on other ports come along with every request).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { SERVER_OPTIONS } from '../src/main.ts'

function get(port: number, cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/', headers: { cookie } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
    req.on('error', reject)
    req.end()
  })
}

test('requests with up to about 64 KB of headers are accepted (431 only above the limit)', async () => {
  const server = serve({ fetch: () => new Response('ok'), port: 0, hostname: '127.0.0.1', serverOptions: SERVER_OPTIONS })
  await new Promise((r) => server.once('listening', r))
  try {
    const port = (server.address() as AddressInfo).port
    const cookies = (kb: number) => Array.from({ length: kb }, (_, i) => `sb-${i}-auth-token=${'a'.repeat(1000)}`).join('; ')
    assert.equal(await get(port, cookies(20)), 200) // above Node's default 16 KB
    assert.equal(await get(port, cookies(50)), 200)
    assert.equal(await get(port, cookies(80)), 431)
  } finally {
    server.close()
  }
})
