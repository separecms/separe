// SPDX-License-Identifier: MIT

// TES-467 (owner decision 2026-11-17): the one confirmation of destructive CLI commands. A command that deletes or
// overwrites data runs only with --yes, or after a person on a terminal says yes to a question that names what goes.
// Without a terminal (cron, CI, an agent) and without --yes it stops with exit code 1 and the hint to add --yes, so a
// scheduled job never deletes anything nobody confirmed. Dry runs never ask.
import { createInterface } from 'node:readline/promises'
import { CliError } from './tty.ts'

export interface ConfirmIo {
  /** A person can answer (stdin is a terminal). */
  tty: boolean
  ask(question: string): Promise<string>
}

const processIo = (): ConfirmIo => ({
  tty: !!process.stdin.isTTY,
  async ask(question) {
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    try { return await rl.question(question) } finally { rl.close() }
  },
})

let override: ConfirmIo | null = null
/** For tests: answer the confirmation question (null: the real terminal again). */
export function setConfirmIo(io: ConfirmIo | null): void { override = io }

/**
 * Confirm a destructive step. `what` names what is deleted or overwritten ("snapshot 2026-11-17-a1b2 on target local").
 * Resolves true to go ahead, false when the person said no (the caller prints "Cancelled" and exits 1). Throws
 * `confirmation_required` (exit 1) without --yes when nobody can answer, or with --json (machine output never asks).
 */
export async function confirmDestructive(what: string, opts: { yes?: boolean; dryRun?: boolean; json?: boolean; command: string; preview?: boolean }): Promise<boolean> {
  if (opts.yes || opts.dryRun) return true
  what = what.replace(/\.$/, '') // it stands inside a sentence
  const io = override ?? processIo()
  if (!io.tty || opts.json) {
    throw new CliError(`${opts.command} deletes or overwrites ${what}; it needs confirmation`, {
      code: 'confirmation_required',
      hint: `Add --yes to confirm (scripts, cron and CI pass it)${opts.preview ? '. --dry-run shows what would change' : ''}`,
    })
  }
  const answer = (await io.ask(`${opts.command} will delete or overwrite ${what}. Continue? [y/N] `)).trim().toLowerCase()
  return answer === 'y' || answer === 'yes'
}

/** What a command prints when the person said no. */
export const CANCELLED = 'Cancelled; nothing was changed.'
