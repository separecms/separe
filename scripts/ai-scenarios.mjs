#!/usr/bin/env node
// TES-769: the AI scenario suite, on demand (real models cost money; never part of the gates). The code is in
// scripts/ai-scenarios/ (main.ts has the options); docs: CONTRIBUTING.md § AI scenarios with real models.
//
//   node scripts/ai-scenarios.mjs --list
//   node scripts/ai-scenarios.mjs --mock [--only <id,…>]      the scripted stand-in model: free; check every change with it
//   node scripts/ai-scenarios.mjs --real --budget 5 [--model main|cheap|both] [--only <id,…>] [--repeat <n>] [--out <dir>]
//                                                              real models, paid: only on purpose, never in tests or the gates
//   node scripts/ai-scenarios.mjs --compare <before.json> <after.json>
import { main } from './ai-scenarios/main.ts'

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (e) {
  console.error(`ai-scenarios: ${e instanceof Error ? e.message : String(e)}`)
  process.exitCode = 1
}
