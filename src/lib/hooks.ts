// TES-878: a named, ordered list of hooks: the seam a module attaches to instead of wrapping another module's method.
// Hooks run in the order they were added; `names` says which run, in that order.

export class HookList<F extends (...args: never[]) => unknown> {
  #list: { name: string; run: F }[] = []

  /** Add a hook at the end; returns the function that removes it. */
  add(name: string, run: F): () => void {
    const hook = { name, run }
    this.#list.push(hook)
    return () => { const i = this.#list.indexOf(hook); if (i >= 0) this.#list.splice(i, 1) }
  }

  get names(): string[] { return this.#list.map((h) => h.name) }

  /** Run every hook in order; a throw stops the rest and reaches the caller. */
  run(...args: Parameters<F>): void { for (const h of this.#list) h.run(...args) }

  /** Run every hook in order and collect what each returns. */
  map(...args: Parameters<F>): ReturnType<F>[] { return this.#list.map((h) => h.run(...args) as ReturnType<F>) }
}

/** Hooks of an operation (a deletion): each runs before `fn`, in order, and may return what runs after it, in the same order. */
export type AroundHook<A extends unknown[]> = (...args: A) => void | (() => void)

/** Run `fn` with its around-hooks: what they need before it (read what is about to go), then what they do after it. */
export function aroundHooks<A extends unknown[]>(list: HookList<AroundHook<A>>, args: A, fn: () => void): void {
  const after = list.map(...args).filter((f): f is () => void => typeof f === 'function')
  fn()
  for (const f of after) f()
}
