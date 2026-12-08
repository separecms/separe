// P (TES-013): synchronous calls into an async worker thread.
//
// The store and blob interfaces are synchronous because node:sqlite is. Postgres (`pg`) and S3 (`fetch`) are
// asynchronous, so their adapters run the async work in a worker thread and block the calling thread until it answers:
// the caller posts a request, waits on a SharedArrayBuffer with Atomics.wait, and reads the reply with
// receiveMessageOnPort. The event loop of the calling thread is blocked for the duration of the call, exactly as it is
// for a node:sqlite query.
import { Worker, MessageChannel, receiveMessageOnPort, workerData, type MessagePort } from 'node:worker_threads'

interface SyncWorkerError { message: string; code?: string; status?: number; hint?: string; detail?: string; name?: string }

/**
 * AA (0.21): a worker module next to the calling module (`base` is its import.meta.url): `./worker.ts` in a checkout,
 * where Node runs the TypeScript, and `./worker.js` in the @separecms/server package, which ships compiled JavaScript.
 */
export function workerUrl(name: string, base: string): URL {
  return new URL(base.endsWith('.ts') ? name : name.replace(/\.ts$/, '.js'), base)
}

/** A worker whose methods are called synchronously. One call at a time (calls are blocking, so they never overlap). */
export class SyncWorker {
  #worker: Worker
  #port: MessagePort
  #signal = new Int32Array(new SharedArrayBuffer(4))
  #closed = false
  #exit: string | null = null
  #seq = 0
  timeoutMs: number

  constructor(url: URL, data: Record<string, unknown>, opts: { timeoutMs?: number; name?: string } = {}) {
    const { port1, port2 } = new MessageChannel()
    this.timeoutMs = opts.timeoutMs ?? 120_000
    this.#worker = new Worker(url, {
      workerData: { ...data, port: port2, signal: this.#signal.buffer },
      transferList: [port2],
      name: opts.name,
    })
    this.#worker.unref()
    this.#worker.on('error', (e) => { this.#exit = (e as Error).message })
    this.#worker.on('exit', (code) => { this.#exit ??= `worker exited with code ${code}` })
    this.#port = port1
  }

  /** Call `method` in the worker and block until it answers. Errors thrown in the worker are rethrown here. */
  call<T = unknown>(method: string, args: unknown[] = [], timeoutMs = this.timeoutMs): T {
    if (this.#closed) throw new Error('SyncWorker is closed')
    // WS-Y (Y-06): every call carries an id. A call that timed out still answers later; without the id that late
    // reply was taken as the answer to the *next* call (rows of one statement returned for another).
    const id = ++this.#seq
    Atomics.store(this.#signal, 0, 0)
    this.#port.postMessage({ id, method, args })
    const deadline = Date.now() + timeoutMs
    for (;;) {
      // Short waits so that a worker that died (its 'exit' event cannot run while we block) is noticed.
      Atomics.wait(this.#signal, 0, 0, 250)
      Atomics.store(this.#signal, 0, 0) // before draining: a reply posted after the drain sets it again
      for (let msg = receiveMessageOnPort(this.#port); msg; msg = receiveMessageOnPort(this.#port)) {
        if ((msg.message as { id?: number }).id === id) return unwrap<T>(msg.message)
        // a stale reply of an earlier call that timed out: drop it
      }
      if (!this.#alive()) throw new Error(`SyncWorker: ${this.#exit ?? 'worker stopped'} during ${method}`)
      if (Date.now() > deadline) throw new Error(`SyncWorker: ${method} timed out after ${timeoutMs} ms`)
    }
  }

  /**
   * WS-X: send a call without waiting for it (write-behind). The worker runs calls in the order they were sent, so a
   * later `call()` sees its effect; it sends no reply, and logs a failure instead of throwing it to anyone.
   */
  post(method: string, args: unknown[] = []): void {
    if (this.#closed) throw new Error('SyncWorker is closed')
    if (!this.#alive()) throw new Error(`SyncWorker: ${this.#exit ?? 'worker stopped'} during ${method}`)
    this.#port.postMessage({ method, args, noReply: true })
  }

  /**
   * TES-434: messages the worker sends on its own (parentPort.postMessage), outside the calls: Postgres notifications.
   * They arrive on the event loop, never while a call blocks it.
   */
  onMessage(fn: (message: unknown) => void): () => void {
    this.#worker.on('message', fn)
    // A message listener refs the worker's port: unref again, so a listener never keeps a finished process alive.
    this.#worker.unref()
    return () => { this.#worker.off('message', fn) }
  }

  #alive() { return this.#exit === null && this.#worker.threadId !== -1 }

  close() {
    if (this.#closed) return
    try { this.call('close', [], 5000) } catch { /* already gone */ }
    this.#closed = true
    this.#port.close()
    void this.#worker.terminate()
  }
}

function unwrap<T>(m: { result?: T; error?: SyncWorkerError }): T {
  if (m.error) {
    const e = new Error(m.error.message) as Error & SyncWorkerError
    for (const k of ['code', 'status', 'hint', 'detail', 'name'] as const) if (m.error[k] !== undefined) (e as any)[k] = m.error[k]
    throw e
  }
  return m.result as T
}

/** Worker side: answer calls with the given async handlers. `close` is handled after the handler of that name runs. */
export function serveSync(handlers: Record<string, (...args: any[]) => unknown>) {
  const port = workerData.port as MessagePort
  const signal = new Int32Array(workerData.signal as SharedArrayBuffer)
  let current: number | undefined
  const reply = (m: { result?: unknown; error?: SyncWorkerError }, id = current) => {
    port.postMessage({ ...m, id })
    Atomics.store(signal, 0, 1)
    Atomics.notify(signal, 0)
  }
  // A crash must still wake the blocked caller instead of leaving it waiting for the timeout.
  process.on('uncaughtException', (e) => reply({ error: { message: `worker error: ${(e as Error)?.message ?? e}` } }))
  port.on('message', async ({ id, method, args, noReply }: { id?: number; method: string; args: unknown[]; noReply?: boolean }) => {
    if (noReply) {
      // WS-X: write-behind (SyncWorker.post): nobody waits for the result.
      try { await handlers[method]?.(...args) } catch (e) { console.error(`[separe] deferred ${method} failed: ${(e as Error)?.message ?? e}`) }
      return
    }
    current = id
    try {
      const fn = handlers[method]
      if (!fn && method !== 'close') throw new Error(`Unknown method ${method}`)
      const result = fn ? await fn(...args) : undefined
      reply({ result }, id)
      if (method === 'close') { port.close(); process.exit(0) }
    } catch (e) {
      const err = e as Error & SyncWorkerError
      reply({ error: { message: err?.message ?? String(e), code: err?.code, status: err?.status, hint: err?.hint, detail: err?.detail, name: err?.name } }, id)
    }
  })
}
