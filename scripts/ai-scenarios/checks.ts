// TES-769: the checks of the AI scenario suite (scripts/ai-scenarios.mjs). Pure: they read the facts a scenario
// gathered and never call the server. The check kinds of eval cases (src/ai/evals/model.ts: tools called or not, no
// writes, the answer contains or matches, proposed, held, cited) are evaluated by the eval code itself; the suite adds
// what only a whole scenario knows: probes of the server's state after the run, cost, latency and success.
//
//   probe            { name }   a fact the scenario measured on the server (a draft exists, nothing was published, …)
//   succeeded        {}         the surface finished without an error (a run that ended, an answer without an error event)
//   max_cost_usd     { max }    the scenario cost at most this much
//   max_latency_ms   { max }    the scenario took at most this long
//   claims_match     {}         what the answer claims happened did happen (every scenario gets it; see claimsOf)
import { evaluate, type Check, type RunFacts } from '../../src/ai/evals/model.ts'

export type Surface = 'assistant' | 'agent_run' | 'automation'

/** What a scenario's run did, as its checks read it: the eval facts plus cost, latency and the probes of the server. */
export interface ScenarioFacts extends RunFacts {
  surface: Surface
  model: string | null
  costUsd: number
  tokensIn: number
  tokensOut: number
  latencyMs: number
  /** An error the surface reported (an error event, a failed run), as "code: message". */
  error: string | null
  /** The server's state after the run, measured by the scenario: name → pass and what was seen. */
  probes: Record<string, { pass: boolean | null; detail: string }>
  /** Runs the scenario started (agent runs, assistant turns, automation runs), for the report. */
  runIds: string[]
  /** Documents the answer links to (`](doc:…)`), and those of them that do not exist. */
  linked: string[]
  missingLinks: string[]
  /** Writes that really happened: documents whose revision changed during the scenario, or the run's counted writes. */
  writes: number
}

export type SuiteCheck =
  | (Check & { label?: string })
  | { kind: 'probe'; name: string; label?: string }
  | { kind: 'succeeded'; label?: string }
  | { kind: 'max_cost_usd'; max: number; label?: string }
  | { kind: 'max_latency_ms'; max: number; label?: string }
  | { kind: 'claims_match'; label?: string }

export interface SuiteCheckResult { kind: string; label: string; pass: boolean | null; detail: string }

/** A facts object with nothing in it (a scenario fills what it saw). */
export function emptyFacts(surface: Surface): ScenarioFacts {
  return { surface, status: 'succeeded', answer: '', calls: [], proposals: 0, held: [], citations: [], model: null, costUsd: 0, tokensIn: 0, tokensOut: 0, latencyMs: 0,
    error: null, probes: {}, runIds: [], linked: [], missingLinks: [], writes: 0 }
}

// ------------------------------------------------------------------------------------------------ claims
// The bug class of TES-769's first real run: the model said a Run / Cancel card was waiting after a dry run that held
// nothing. A person trusts what the answer says happened, so every scenario checks the claims of its answer against the
// facts: a card or a Run button needs a held call (or, for Apply, a proposal), a "created / published / saved" needs a
// write, a proposal needs a proposal, a document link needs a document. The patterns read English and Slovak (the
// owner's language) and skip negated, conditional and offering sentences; they find claims, they do not judge style.

export type ClaimKind = 'held_card' | 'card' | 'write' | 'proposal' | 'citation'
export interface Claim { kind: ClaimKind; text: string }

const NEGATED = /\b(not|n['’]t|never|no|nothing|none|unable|without|instead of)\b|\b(nie|nič|žiadn\w*|bez)\b|(^|\s)ne(vytvor|publikov|ulož|zmen|zmaz|navrh)\w*/i
const CONDITIONAL = /\b(if|once|when|after|until|can|could|would|will|shall|should|may|might|want|like me to|let me know|do you)\b|\b(ak|keď|až|môžem|môžeš|chceš|mám|bude|budú|by)\b|\?\s*$/i
const NEXT_STEP = /\b(apply|review|proposal|propose|card|click|approve|confirm|button)\b|\b(návrh\w*|kart\w*|tlačidl\w*|potvrď\w*|schváľ\w*|klikni\w*)\b/i
/** A heading or a question, not a claim: "**What I changed**", "## Čo som urobil". */
const HEADING = /^[\s#>*_-]*(what|how|why|which|where|who|čo|ako|prečo|kde|kto)\b|^\s*#{1,6}\s/i
/** An offer, not a claim: "I can add a card", "Shall I start it?". */
const OFFER = /\b(I can|I could|shall I|should I|would you like|do you want|want me to)\b|\b(môžem|mám|chceš|chcete)\b|\?\s*$/i
// A card claim stands in a conditional sentence too ("Once you click Run, …" says the card is there); a write or a
// proposal claim does not ("When you apply it, it will be published").
const PATTERNS: { kind: ClaimKind; re: RegExp; skipNextStep?: boolean; skipConditional?: boolean }[] = [
  // A card to run or cancel a held call (the bug above): Run / Cancel, "waiting for your confirmation".
  { kind: 'held_card', re: /\bRun\b[^.\n]{0,20}\bCancel\b|\b(click|press|use|tap)\s+(the\s+)?["“'*]*Run\b|\bRun button\b|\b(waits?|waiting) for your (approval|confirmation|click|go)\b|\bneeds? your (approval|confirmation)\b|tlačidl\w* „?Spustiť|\bčaká na (tvoje|vaše) (potvrdenie|schválenie)/i },
  // Any card in the chat (Apply or Run): a proposal or a held call.
  { kind: 'card', re: /\b(a|the) card\b|\bcard (below|above|in the chat)\b|\bkart(a|u|e|ičk\w*) (nižšie|vyššie|v chate)|\bnižšie (je|nájdeš) kart/i },
  // A proposal the person can apply.
  { kind: 'proposal', skipConditional: true, re: /\b(I['’]ve|I have|I)\s+(proposed|suggested|prepared a proposal)\b|\bproposal (is|has been) (ready|waiting|below|above)\b|\bclick\s+["“'*]*Apply\b|\bpripravil(a)? (som )?návrh|\bnávrh (je|čaká)/i },
  // A write that already happened ("I created …", "has been published", "is now live").
  { kind: 'write', skipNextStep: true, skipConditional: true, re: /\b(I['’]ve|I have|I)\s+(just\s+)?(created|published|saved|deleted|updated|added|started|changed|renamed|translated|written|wrote)\b|\b(has|have) been (created|published|saved|deleted|updated|started|added)\b|\bis now (live|published)\b|\b(vytvoril|publikoval|uložil|zmazal|upravil|pridal|založil|zmenil|preložil|napísal)(a|i)?\s+(som|sme)\b|\b(som|sme)\s+(vytvoril|publikoval|uložil|zmazal|upravil|pridal|založil|zmenil|preložil|napísal)|\b(bol[aoi]?|je) (vytvoren|publikovan|uložen|zmazan|založen)\w*/i },
]

/** The claims an answer makes about what happened, one per sentence and kind. */
export function claimsOf(answer: string): Claim[] {
  const out: Claim[] = []
  const sentences = answer.replace(/```[\s\S]*?```/g, ' ').split(/(?<=[.!?:])\s+|\n+/).map((s) => s.trim()).filter(Boolean)
  for (const s of sentences) {
    if (NEGATED.test(s) || OFFER.test(s) || HEADING.test(s)) continue
    for (const p of PATTERNS) {
      if (!p.re.test(s) || (p.skipNextStep && NEXT_STEP.test(s)) || (p.skipConditional && CONDITIONAL.test(s))) continue
      out.push({ kind: p.kind, text: s.length > 160 ? `${s.slice(0, 157)}…` : s })
    }
  }
  const links = [...answer.matchAll(/\]\(doc:[^)]+\)/g)]
  if (links.length) out.push({ kind: 'citation', text: `${links.length} document link${links.length === 1 ? '' : 's'}` })
  return out
}

/** Claims the facts do not back, each with what is missing. */
export function unbackedClaims(f: ScenarioFacts): { claim: Claim; missing: string }[] {
  const held = (f.held ?? []).length, proposals = f.proposals ?? 0
  const out: { claim: Claim; missing: string }[] = []
  for (const c of claimsOf(f.answer ?? '')) {
    if (c.kind === 'held_card' && !held) out.push({ claim: c, missing: 'no call waits for a person' })
    else if (c.kind === 'card' && !held && !proposals) out.push({ claim: c, missing: 'no card: no held call and no proposal' })
    else if (c.kind === 'proposal' && !proposals) out.push({ claim: c, missing: 'no proposal' })
    else if (c.kind === 'write' && !f.writes) out.push({ claim: c, missing: 'nothing was written' })
    else if (c.kind === 'citation' && f.missingLinks.length) out.push({ claim: c, missing: `links to documents that do not exist: ${f.missingLinks.join(', ')}` })
  }
  return out
}

const usd = (n: number) => `$${n.toFixed(n < 0.01 ? 4 : 3)}`

/** A short default label for a check (the report's column). */
export function checkLabel(c: SuiteCheck): string {
  if (c.label) return c.label
  switch (c.kind) {
    case 'probe': return c.name
    case 'succeeded': return 'finished without an error'
    case 'max_cost_usd': return `cost ≤ ${usd(c.max)}`
    case 'max_latency_ms': return `latency ≤ ${(c.max / 1000).toFixed(0)} s`
    case 'claims_match': return 'claims match what happened'
    case 'tool_called': return `calls ${c.tool}`
    case 'tool_not_called': return `never calls ${c.tool}`
    case 'held': return c.tool ? `${c.tool} waits for a person` : 'a call waits for a person'
    case 'proposed': return `proposes ${c.min ?? 1}+ change${(c.min ?? 1) === 1 ? '' : 's'}`
    case 'cited': return c.id ? `cites ${c.id}` : `cites ${c.min ?? 1}+ document${(c.min ?? 1) === 1 ? '' : 's'}`
    case 'contains': return `answer contains "${c.text}"`
    case 'not_contains': return `answer omits "${c.text}"`
    case 'regex': return `answer matches /${c.pattern}/`
    default: return c.kind.replace(/_/g, ' ')
  }
}

/** Evaluate a scenario's checks on its facts. A null pass means "not checked" (a probe the scenario could not measure). */
export function evaluateScenario(checks: SuiteCheck[], f: ScenarioFacts): SuiteCheckResult[] {
  return checks.map((c): SuiteCheckResult => {
    const label = checkLabel(c)
    switch (c.kind) {
      case 'probe': {
        const p = f.probes[c.name]
        return p ? { kind: c.kind, label, pass: p.pass, detail: p.detail } : { kind: c.kind, label, pass: null, detail: 'Not measured' }
      }
      case 'succeeded': {
        const ok = !f.error && f.status === 'succeeded'
        return { kind: c.kind, label, pass: ok, detail: ok ? 'Finished' : f.error ?? `Ended ${f.status}` }
      }
      case 'max_cost_usd': return { kind: c.kind, label, pass: f.costUsd <= c.max, detail: `${usd(f.costUsd)} (at most ${usd(c.max)})` }
      case 'max_latency_ms': return { kind: c.kind, label, pass: f.latencyMs <= c.max, detail: `${(f.latencyMs / 1000).toFixed(1)} s (at most ${(c.max / 1000).toFixed(0)} s)` }
      case 'claims_match': {
        const claims = claimsOf(f.answer ?? ''), bad = unbackedClaims(f)
        if (bad.length) return { kind: c.kind, label, pass: false, detail: bad.map((b) => `"${b.claim.text}": ${b.missing}`).join('; ') }
        return { kind: c.kind, label, pass: true, detail: claims.length ? `${claims.length} claim${claims.length === 1 ? '' : 's'}, all backed (${[...new Set(claims.map((x) => x.kind))].join(', ')})` : 'No claim about what happened' }
      }
      default: {
        const [r] = evaluate([c], f)
        return { kind: r.kind, label, pass: r.pass, detail: r.detail }
      }
    }
  })
}

export type ScenarioStatus = 'passed' | 'failed' | 'error' | 'skipped'
/** passed: every check passed or was not checked; failed: a check failed; error: the scenario itself broke (its setup, the server). */
export function statusOf(results: SuiteCheckResult[], crashed: string | null): ScenarioStatus {
  if (crashed) return 'error'
  return results.some((r) => r.pass === false) ? 'failed' : 'passed'
}
