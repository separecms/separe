#!/usr/bin/env bash
# Runs every gate and exits non-zero if any fails.
# Usage: scripts/gates.sh --auto [--since <ref>] [--plan] [--postgres] [spec ...]   (the usual way: the plan picks)
#        scripts/gates.sh [--postgres] [--e2e [spec ...]]
#   --auto            scripts/gates-plan.mjs reads what changed (since the last passing --auto run here, the branch's fork
#                     point or the latest tag; --since <ref> names it) and picks the e2e specs, whether the gates also run
#                     on Postgres (and with which specs) and whether `docker build .` runs. Specs named after it are
#                     added, --postgres forces the Postgres run, --plan only prints the plan. On success it notes HEAD
#                     as the next base. Everything else runs as below, cached.
#   --e2e             the whole Playwright suite (before merging to main and releasing)
#   --e2e media ui    only the specs whose file names match (a workstream checks its own area)
#   --postgres        the gates that depend on the database engine, on Postgres instead of SQLite: the unit tests
#                     (npm run test:pg) and, with --e2e, the chosen specs. Starts a throwaway Postgres 17 in Docker
#                     (scripts/throwaway-postgres.mjs) and removes it; SEPARE_TEST_PG_URL uses a scratch database you
#                     run yourself instead. Run it next to the normal gates for a change to stores, migrations or SQL.
# Use the exit code (not grep on the output) before committing, merging or releasing.
# The gates run at low CPU priority (nice 10) so the machine stays usable (SEPARE_GATES_PRIORITY=normal turns that off), and
# at most two checkouts run their gates at once per machine (one of them e2e); see the slots below.
set -uo pipefail
cd "$(dirname "$0")/.."
if [[ "${SEPARE_GATES_PRIORITY:-low}" != "normal" && -z "${SEPARE_GATES_NICED:-}" ]]; then
  export SEPARE_GATES_NICED=1
  # Not `taskpolicy -c utility` (2026-11-29): on Apple Silicon it keeps the run on the efficiency cores, which made the
  # unit tests slower and timing tests (event-loop stalls) fail. nice yields the CPU to interactive work just the same.
  exec nice -n 10 "$0" "$@"
fi
if [[ "${1:-}" == "--auto" ]]; then
  shift; plan_args=(); only_plan=0; force_pg=0; extra=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --since) plan_args+=(--since "${2:?--since needs a commit}"); shift 2 ;;
      --plan) only_plan=1; shift ;;
      --postgres) force_pg=1; shift ;;
      -*) echo "scripts/gates.sh --auto: unknown option $1" >&2; exit 2 ;;
      *) extra+=("$1"); shift ;;
    esac
  done
  plan_out=$(node scripts/gates-plan.mjs --shell "${plan_args[@]+"${plan_args[@]}"}") || exit 2
  eval "$plan_out"
  [[ $force_pg == 1 && $PLAN_PG == 0 ]] && echo "  postgres: yes (--postgres)"
  (( ${#extra[@]} )) && echo "  e2e, named: ${extra[*]}"
  [[ $only_plan == 1 ]] && exit 0
  # shellcheck disable=SC2206
  e2e_specs=($PLAN_E2E "${extra[@]+"${extra[@]}"}"); pg_specs=($PLAN_PG_E2E)
  status=0
  if (( ${#e2e_specs[@]} )); then "$0" --e2e "${e2e_specs[@]}" || status=1; else "$0" || status=1; fi
  if [[ $PLAN_PG == 1 || $force_pg == 1 ]]; then
    log="${SEPARE_GATES_LOG:-}"; [[ -n "$log" ]] && log="${log%.log}-postgres.log"
    if (( ${#pg_specs[@]} )); then SEPARE_GATES_LOG="$log" "$0" --postgres --e2e "${pg_specs[@]}" || status=1
    else SEPARE_GATES_LOG="$log" "$0" --postgres || status=1; fi
  fi
  # The image is built and removed again: only whether it builds counts (SEPARE_GATES_DOCKER=0 skips it).
  if [[ $PLAN_DOCKER == 1 && "${SEPARE_GATES_DOCKER:-1}" != "0" ]]; then
    t0=$(date +%s); img="separe-gates-check:$$"
    if docker build -q -t "$img" . >/dev/null 2>"${TMPDIR:-/tmp}/separe-gates-docker.$$.log"; then echo "ok   docker build ($(( $(date +%s) - t0 ))s)"; docker rmi -f "$img" >/dev/null 2>&1
    else echo "FAIL docker build (log: ${TMPDIR:-/tmp}/separe-gates-docker.$$.log)"; tail -15 "${TMPDIR:-/tmp}/separe-gates-docker.$$.log"; status=1; fi
  fi
  if [[ $status == 0 ]]; then mkdir -p "$(dirname "$PLAN_GREEN")" && git rev-parse HEAD >"$PLAN_GREEN"; fi
  exit $status
fi
e2e=0; pg=0; specs=()
if [[ "${1:-}" == "--postgres" ]]; then pg=1; shift; fi
if [[ "${1:-}" == "--e2e" ]]; then e2e=1; shift; specs=("$@"); elif [[ $# -gt 0 ]]; then echo "Usage: scripts/gates.sh [--postgres] [--e2e [spec ...]]" >&2; exit 2; fi
# At most SEPARE_GATES_SLOTS (default 2) gates runs per machine, and one e2e run: parallel worktrees wait for a free
# slot instead of all running unit tests, builds and browsers at once. A slot or lock whose owner is gone is taken
# over (mkdir is atomic; /tmp is shared by every worktree). SEPARE_GATES_LOCK=0 skips the waiting.
held=()
# Every gate (unit tests, builds, e2e servers) writes its temporary files under one directory per run, removed at the
# end: test data directories used to pile up in the system temp folder (tens of GB, 2026-11-15). Logs of failed gates
# are kept in separe-gates-logs/ next to it so the path printed with FAIL still works.
GATES_TMP_PARENT="${TMPDIR:-/tmp}"; GATES_TMP_PARENT="${GATES_TMP_PARENT%/}"
GATES_LOGS="$GATES_TMP_PARENT/separe-gates-logs"; mkdir -p "$GATES_LOGS"
# TES-836: the whole run is also written to one log per checkout (the folder name and a hash of its path), so parallel
# worktrees never share a log file and read each other's failures. SEPARE_GATES_LOG names another file.
GATES_LOG="${SEPARE_GATES_LOG:-$GATES_LOGS/gates-$(basename "$PWD")-$(printf '%s' "$PWD" | cksum | cut -d' ' -f1).log}"
exec > >(tee "$GATES_LOG") 2>&1
echo "log: $GATES_LOG"
GATES_TMP="$(mktemp -d "$GATES_TMP_PARENT/separe-gates-run.XXXXXX")"
export TMPDIR="$GATES_TMP" TMP="$GATES_TMP" TEMP="$GATES_TMP"
pg_container=""
release() { local d; for d in "${held[@]+"${held[@]}"}"; do rm -rf "$d"; done; rm -rf "$GATES_TMP"; if [[ -n "$pg_container" ]]; then node scripts/throwaway-postgres.mjs stop "$pg_container"; fi; }
trap release EXIT
claim() { # claim <name> <slots>: blocks until one of /tmp/separe-<name>.<1..slots> is ours
  local name="$1" slots="$2" i d owner waited=""
  while :; do
    for ((i = 1; i <= slots; i++)); do
      d="/tmp/separe-$name.$i"
      if mkdir "$d" 2>/dev/null; then echo $$ >"$d/pid"; pwd >"$d/dir"; held+=("$d"); return; fi
      owner=$(cat "$d/pid" 2>/dev/null || true)
      if [[ -n "$owner" ]] && ! kill -0 "$owner" 2>/dev/null; then rm -rf "$d"; i=$((i - 1)); fi
    done
    [[ -n "$waited" ]] || { echo "wait: $slots $name run(s) already going on this machine ($(cat /tmp/separe-"$name".*/dir 2>/dev/null | sed "s#^$PWD\$#this checkout#" | paste -sd, -))"; waited=1; }
    sleep 5
  done
}
locking=0; [[ "${SEPARE_GATES_LOCK:-1}" != "0" ]] && locking=1
[[ $locking == 1 ]] && claim gates "${SEPARE_GATES_SLOTS:-2}"
# Each run takes a share of the machine, not all of it: unit test files run 6 at a time (two slots fill a 12-core machine;
# node's default is cores - 1).
export SEPARE_TEST_CONCURRENCY="${SEPARE_TEST_CONCURRENCY:-6}"
# 0.44 (TES-414): the SEO plugin draws share images with its own dependency (plugins/seo/package.json: satori).
[[ -e plugins/seo/node_modules/satori ]] || npm --prefix plugins/seo ci --no-audit --no-fund >/dev/null 2>&1 || echo "warn: npm --prefix plugins/seo ci failed; the share image tests need satori"
fail=0
# Result cache: a gate that already passed on exactly the same inputs is not run again. The key of a
# gate is a hash of its input paths as they are on disk (tracked files with their staged and unstaged changes, plus
# untracked files), the lockfiles, the Node version and the gate's command. Only passes are cached, in a folder every
# worktree shares (same inputs, same result). SEPARE_GATES_CACHE=0 runs everything. The Studio build is also skipped
# only when this checkout's admin/dist was built from the same inputs, since the e2e servers serve it.
# The commit is not part of the key: a pass holds for every commit with the same inputs, so a
# docs-only commit does not re-run the typechecks or the build. No cached gate reads the repository's git history (the
# tests that use git make throwaway repositories); the three that do, docs dates, plugin versions and migrations, are
# never cached. One exception, on purpose: test/upgrade.test.ts reads the migration files of the latest release tag.
# A new tag comes with a release commit, which changes package.json and so the key of the unit tests.
# Inside the unit test gate, scripts/run-tests.mjs keeps a pass per test file: its key is the file's
# own inputs (import closure, named paths, traced reads; git HEAD and tags for files that run git), so an edit re-runs
# only the files it can affect. Same folder, same switch.
GATES_CACHE="${SEPARE_GATES_CACHE_DIR:-/tmp/separe-gates-cache}"; mkdir -p "$GATES_CACHE"
cache_on=1; [[ "${SEPARE_GATES_CACHE:-1}" == "0" ]] && cache_on=0
stamped=$(node scripts/gates-deps.mjs stamped) || stamped=""
unstamped=(); while IFS=$'\t' read -r f _; do [[ -n "$f" ]] && unstamped+=(":(exclude)$f"); done <<<"$stamped"
# The same with admin/package.json versionless too (key_src): the Studio typecheck and the e2e passes do not depend on
# the version the Studio build embeds, so a release's version bump re-runs neither of them.
stamped_all=$(node scripts/gates-deps.mjs stamped --all) || stamped_all=""
unstamped_all=(); while IFS=$'\t' read -r f _; do [[ -n "$f" ]] && unstamped_all+=(":(exclude)$f"); done <<<"$stamped_all"
key_of() { # key_of <gate command> <path ...>: a content hash of the paths (relative to the repo root)
  local cmd="$1"; shift
  {
    echo "$cmd"; node --version
    # The files a release stamps with the version count without it (2026-11-29, GATE_STAMPED in scripts/gates-deps.mjs):
    # a release's version bump re-runs only bench smoke, the Studio (it embeds the version) and the gates that read git.
    echo "$stamped"
    git ls-files -s -- "$@" "${unstamped[@]}" 2>/dev/null
    git diff HEAD --binary -- "$@" "${unstamped[@]}" 2>/dev/null
    git ls-files --others --exclude-standard -z -- "$@" "${unstamped[@]}" 2>/dev/null | xargs -0 shasum 2>/dev/null
  } | shasum -a 256 | cut -c1-40
}
key_src() { local stamped="$stamped_all"; local unstamped=("${unstamped_all[@]+"${unstamped_all[@]}"}"); key_of "$@"; }
dur() { local s=$(( $(date +%s) - $1 )); if (( s >= 60 )); then printf '%dm%02ds' $((s / 60)) $((s % 60)); else printf '%ds' "$s"; fi; }
# A gate may leave a note for its ok line in $GATES_TMP/info-<name> (the unit tests: how many files ran, how many were cached).
info_of() { local n="$1"; echo "$GATES_TMP/info-${n//[^a-z]/-}"; }
run() {
  local name="$1"; shift; local log t0 info; t0=$(date +%s); log=$(mktemp "$GATES_LOGS/gate.XXXXXX")
  if "$@" >"$log" 2>&1; then info=$(cat "$(info_of "$name")" 2>/dev/null || true); echo "ok   $name (${info:+$info, }$(dur "$t0"))"; rm -f "$log"; return 0
  else echo "FAIL $name ($(dur "$t0"), log: $log)"; tail -25 "$log"; fail=1; return 1; fi
}
gate() { # gate <name> <paths, space-separated> <command ...>: run, or skip when the same inputs already passed
  local name="$1" paths="$2"; shift 2; local key=""
  if [[ $cache_on == 1 ]]; then
    # shellcheck disable=SC2086
    if [[ "$name" == "studio typecheck" ]]; then key=$(key_src "$*" $paths); else key=$(key_of "$*" $paths); fi
    if [[ -f "$GATES_CACHE/$key" && ( "$name" != "studio build" || "$(cat admin/dist/.gates-key 2>/dev/null)" == "$key" ) ]]; then echo "ok   $name (cached)"; return; fi
  fi
  if run "$name" "$@" && [[ -n "$key" ]]; then
    touch "$GATES_CACHE/$key"
    # shellcheck disable=SC2086
    [[ "$name" == "studio build" ]] && { echo "$key" >admin/dist/.gates-key; key_src "$*" $paths >admin/dist/.gates-src-key; }
  fi
  return 0
}
# Gates in parallel: the unit tests run in the background while the gates that only read the tree run
# in the foreground. bg_start starts one; bg_wait prints the output of each, in the order they were started.
bg_pids=(); bg_outs=()
bg_start() { local out; out=$(mktemp "$GATES_TMP/bg.XXXXXX"); ( fail=0; "$@" >"$out" 2>&1; echo "$fail" >"$out.status" ) & bg_pids+=($!); bg_outs+=("$out"); }
bg_wait() {
  local i; for ((i = 0; i < ${#bg_pids[@]}; i++)); do
    wait "${bg_pids[$i]}"; cat "${bg_outs[$i]}"; [[ "$(cat "${bg_outs[$i]}.status" 2>/dev/null)" == "0" ]] || fail=1
  done
  bg_pids=(); bg_outs=()
}
ALL="."                                              # the whole tree: gates that read code, docs and skills together
# The unit tests read code, docs, skills, examples and e2e/ too, but never the open work list or the plans
# (test/docs.test.ts only asks for those paths and is refused): an edit of TODO.md or internal/ does not re-run them.
# This whole-tree key is the fast path (nothing changed: skip at once). Otherwise scripts/run-tests.mjs runs only the
# test files whose own inputs changed and keeps the passes of the others (SEPARE_TEST_CACHE=1, the per-file cache:
# CONTRIBUTING § When to run the gates).
UNIT=". :(exclude)TODO.md :(exclude)internal"
[[ $cache_on == 1 ]] && export SEPARE_TEST_CACHE=1
# bench smoke: the bench itself and the layers it drives. Every release runs it: its command carries
# the version, the one key that still changes with the version bump.
BENCH="bench src/store src/query src/content package.json"
SERVER="src sdk plugins packages scripts bench test tsconfig.json tsconfig.build.json package.json"
# The Studio: admin/, the src/ and sdk/ files its aliases name (admin/vite.config.ts,
# admin/tsconfig.app.json) with their import closures, package.json and the lockfile (scripts/gates-deps.mjs studio). A
# server change outside them does not rebuild the Studio. If the analysis fails, the old broad list.
STUDIO=$(node scripts/gates-deps.mjs studio 2>/dev/null | tr '\n' ' ') || STUDIO=""
[[ -n "$STUDIO" ]] || STUDIO="admin sdk src plugins package.json"
# e2e: a pass of the same specs on the same engine and tree (without test/, TODO.md and internal/,
# which no server reads) is not run again, provided admin/dist was built from this tree's Studio inputs.
E2E=". :(exclude)TODO.md :(exclude)internal :(exclude)test"
if [[ $pg == 1 ]]; then
  # The database for the unit tests and the e2e servers. The URL is exported, not part of the gate's command, so the
  # result cache works (the port and password of a throwaway server differ every run).
  if [[ -z "${SEPARE_TEST_PG_URL:-}" ]]; then
    started=$(node scripts/throwaway-postgres.mjs start gates $$) || { echo "FAIL postgres (could not start a throwaway server)"; exit 1; }
    pg_container="${started%% *}"; export SEPARE_TEST_PG_URL="${started#* }"
  fi
  SEPARE_TEST_CACHE_STATS="$(info_of "unit tests (postgres)")"; export SEPARE_TEST_CACHE_STATS
  gate "unit tests (postgres)" "$UNIT" npm run -s test:pg
  if [[ $e2e == 1 ]]; then gate "studio build" "$STUDIO" npm run -s build:admin; fi
else
SEPARE_TEST_CACHE_STATS="$(info_of "unit tests")"; export SEPARE_TEST_CACHE_STATS
bg_start gate "unit tests" "$UNIT" npm test
# These only read the tree and run next to the unit tests. The Studio build (it replaces admin/dist, which tests serve)
# and the Next example check (it writes a tsconfig into examples/next-site, which tests list) wait for them.
gate "server typecheck"  "$SERVER" npm run -s typecheck
gate "studio typecheck"  "$STUDIO" bash -c 'cd admin && npx tsc -p tsconfig.app.json --noEmit'
gate "docs links"        "$ALL"    bash -c 'node scripts/check-docs-links.mjs && node scripts/check-docs-manual.mjs'
gate "docs coverage"     "$ALL"    node scripts/check-docs-coverage.mjs
run  "docs dates"                  node scripts/docs-updated.mjs --check   # reads git history: never cached
gate "docker context"    "Dockerfile .dockerignore docker-compose.yml admin src sdk plugins packages scripts package.json" node scripts/check-docker-context.mjs
gate "bench smoke"       "$BENCH"  env SEPARE_BENCH_RELEASE="$(node -p 'require("./package.json").version')" npm run -s bench:smoke
run  "plugin versions"             node scripts/check-plugin-versions.mjs   # reads tags and history: never cached
run  "migrations"                  node scripts/check-migrations.mjs        # released migration files are append-only (reads tags): never cached
bg_wait
gate "studio build"      "$STUDIO" npm run -s build:admin
gate "next example"      "examples/next-site sdk plugins packages scripts/check-next-example.mjs package.json" node scripts/check-next-example.mjs   # examples/next-site typechecks against sdk/ (the build: e2e next-example)
fi
# TES-474: the e2e specs drive a browser against 10 s action timeouts. With the load several times the cores (unit
# tests and builds of other checkouts that run outside this script), a screen takes 10-20 s to render and specs fail at
# random. Before e2e, wait until the 1-minute load average per core is below SEPARE_GATES_MAX_LOAD (default 1.5), at
# most SEPARE_GATES_LOAD_WAIT seconds (default 900); then run anyway and say so.
load_per_core() { node -e 'const os = require("node:os"); console.log((os.loadavg()[0] / os.cpus().length).toFixed(2))'; }
wait_for_load() {
  local max="${SEPARE_GATES_MAX_LOAD:-1.5}" limit="${SEPARE_GATES_LOAD_WAIT:-900}" waited=0 l
  while l=$(load_per_core) && awk -v l="$l" -v m="$max" 'BEGIN { exit !(l > m) }'; do
    if (( waited >= limit )); then echo "warn: load per core still $l after ${limit}s; e2e runs anyway (timeouts may fail)"; return; fi
    (( waited == 0 )) && echo "wait: load per core $l is above $max; e2e starts when the machine is less busy"
    sleep 15; waited=$((waited + 15))
  done
}
if [[ $e2e == 1 ]]; then
  e2e_key=""
  if [[ $cache_on == 1 ]]; then
    # shellcheck disable=SC2086
    e2e_key=$(key_src "e2e pg=$pg ${specs[*]+"${specs[*]}"}" $E2E)
    # shellcheck disable=SC2086
    # admin/dist must be built from these Studio sources; the version it embeds does not matter (key_src).
    if [[ -f "$GATES_CACHE/$e2e_key" && "$(cat admin/dist/.gates-src-key 2>/dev/null)" == "$(key_src "npm run -s build:admin" $STUDIO)" ]]; then
      if [[ $pg == 1 ]]; then echo "ok   e2e on postgres${specs[*]:+ (${specs[*]})} (cached)"; else echo "ok   e2e${specs[*]:+ (${specs[*]})} (cached)"; fi; exit $fail
    fi
  fi
  [[ $locking == 1 ]] && claim e2e 1
  [[ "${SEPARE_GATES_LOAD_WAIT:-900}" != "0" ]] && wait_for_load
  # Playwright matches a filter against the whole file path, and a worktree's path (.claude/worktrees/agent-…) contains
  # words like "tree", "work" and "agent": `--e2e tree` used to run the whole suite there. Anchor each name to tests/.
  # Flags (--repeat-each=2) pass through unchanged.
  filters=(); for s in "${specs[@]+"${specs[@]}"}"; do if [[ "$s" == -* ]]; then filters+=("$s"); else filters+=("tests/$s"); fi; done
  label="e2e"
  # --postgres: every server the specs start (scripts/serve-seeded.ts) gets its own schema, named after its data directory.
  if [[ $pg == 1 ]]; then label="e2e on postgres"; export SEPARE_DATABASE_URL="$SEPARE_TEST_PG_URL" SEPARE_DATABASE_SCHEMA='e2e_*'; fi
  if run "$label${specs[*]:+ (${specs[*]})}" bash -c 'cd e2e && npx playwright test --reporter=line "$@"' _ "${filters[@]+"${filters[@]}"}" && [[ -n "$e2e_key" ]]; then touch "$GATES_CACHE/$e2e_key"; fi
fi
exit $fail
