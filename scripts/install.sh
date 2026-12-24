#!/usr/bin/env bash
# Separe installer (TES-395, TES-396, TES-737). On a Linux server (root): Docker Engine (installed on Ubuntu and Debian,
# used as it is elsewhere), the latest release, a .env with a generated secret key, and Caddy with HTTPS from the first
# second; with a domain its DNS is checked by a token round-trip first, without one the IP address gets a Let's Encrypt
# IP certificate; --behind-proxy: no Caddy, Separe on 127.0.0.1 behind the server's web server (a printed Caddy or nginx
# block). On this computer (--local: macOS, WSL 2, Linux without root): the installed Docker, Separe on
# http://localhost:<port> in a folder of the user; no root, Caddy, TLS, firewall or swap. Run it again to upgrade: .env,
# the data and the certificates are kept, and the mode is read from .env.
#   curl -fsSL https://separe.dev/install.sh | bash          (this computer)
#   curl -fsSL https://separe.dev/install.sh | sudo bash     (a Linux server; --help lists the options)
# Guide: https://github.com/separecms/separe/blob/main/docs/self-hosting/install-script.md
# The whole script is inside functions and main runs on the last line, so a partly downloaded script runs nothing.
# It runs on bash 3.2 with BSD tools (macOS) and on bash 5 with GNU or BusyBox tools: no associative arrays, ${x,,},
# mapfile, GNU-only options (sed -i, find -printf, sort -V), and Linux-only tools (getent, ss, ip, flock, systemctl)
# only behind a check with a fallback.
# SC2016: the `bash -c '… "$1" …' _ arg` calls pass paths as arguments on purpose (no quoting through the shell).
# shellcheck disable=SC2016
set -Eeuo pipefail

usage() {
  cat <<'EOF'
Separe installer: installs or upgrades Separe with Docker Compose, on this computer or on a Linux server.

Usage:
  curl -fsSL https://separe.dev/install.sh | bash                 this computer (macOS, Windows with WSL 2, Linux)
  curl -fsSL https://separe.dev/install.sh | sudo bash            a Linux server, with Caddy and HTTPS
  curl -fsSL https://separe.dev/install.sh | sudo bash -s -- [options]
  bash install.sh [options]

In a terminal it asks where Separe runs and shows the plan before it changes anything. Without a terminal, or with
--yes, it asks nothing: the flags decide, and the mode is detected (this computer on macOS, WSL, Docker Desktop and
Linux without root; a server on Linux as root). Run the installer again to upgrade to the latest release.

On this computer (--local): Separe runs on http://localhost:<port> (4400, or the next free port) in ~/separe, with the
Docker you have (Docker Desktop, OrbStack, Colima or Docker Engine). No root, no Caddy, no HTTPS.

On a server: without --domain the Studio opens at https://<this server's IP>/admin/ (a Let's Encrypt IP certificate)
and you add the domain later in the Studio. A server that already runs a web server (Caddy, nginx) on ports 80 and
443: --behind-proxy --domain <name>. Separe then runs without a Caddy of its own on 127.0.0.1:<port>, and the
installer prints a Caddy and an nginx block that pass the domain to it. It never changes that web server or the
firewall. Docker is installed on Ubuntu 22.04+ and Debian 12+; other distributions need Docker Engine 28+ first.

Without Docker, with Node.js 24 or newer: npm create separe my-cms && cd my-cms && npm start

Where it runs:
  --local               On this computer: http://localhost:<port>, no root, no HTTPS
  --server              On a Linux server, with Caddy and HTTPS (implied by --domain, --ip, --behind-proxy)

Options:
  --domain <name>       The CMS address, such as cms.example.com (its DNS points at this server). Optional.
  --email <address>     ACME account email for certificate notices (with --domain; optional, recommended)
  --ip <address>        This server's public IPv4 address, when the installer cannot find it (NAT)
  --version <vX.Y.Z>    Install or upgrade to this release instead of the latest
  --with storage        Also run Postgres and an S3-compatible server (new installs only)
  --with postgres       Also run Postgres; media stay on the server's disk (new installs only)
  --analytics <where>   Where the analytics are stored (new installs only): sqlite, a file on the server's disk (default);
                        main, the Postgres of --with; or postgres, another one: its URL is in the environment
                        variable SEPARE_ANALYTICS_DATABASE_URL, so it does not end up in the shell history
  --with updater        Add the updater: Update in Server admin › Updates (new installs and upgrades; servers only)
  --behind-proxy        Run behind the web server of this server (no Caddy of Separe's own; needs --domain)
  --port <number>       With --local or --behind-proxy: Separe's port on 127.0.0.1 (default 4400, or the next free one)
  --firewall            Enable ufw and allow SSH, HTTP and HTTPS (22, 80, 443) only. Where ufw is missing (firewalld
                        and others), the installer says what to open instead
  --wait <minutes>      When the domain does not reach this server (or, with --behind-proxy, Separe through the
                        web server) yet: check again for this long (default 0)
  --require-https       Fail (exit 1) instead of finishing with HTTPS pending
  --build-timeout <minutes>
                        Stop the image build when it takes longer than this and fail (default 30, from 5 to 240).
                        A build that hangs (a stalled download) then ends; run the installer again to retry
  --skip-dns-check      Do not check the domain's DNS and reachability
  --staging             Use Let's Encrypt staging certificates (test installs; browsers do not trust them). With
                        --behind-proxy: the printed Caddy block uses staging
  --dir <path>          Install directory (default: /opt/separe on a server, ~/separe on this computer)
  --source <path>       Use a source tarball or directory instead of cloning the release from GitHub
  --json                Print the result as JSON on stdout (progress goes to stderr)
  -y, --yes             Do not ask anything (cloud-init, scripts)
  --dry-run             Print the checks and the plan; change nothing
  --uninstall           Stop and remove Separe; keep the data, the certificates and .env (run again to reinstall)
  --purge               Remove Separe and delete its data, certificates, backups and .env
  --rollback            Undo the last upgrade: restore the backup it made and start the previous image
  -h, --help            Show this help

On a server the installer also installs the host command /usr/local/bin/separe-server (unless another separe-server,
such as the npm package's, is there): sudo separe-server upgrade [--version vX.Y.Z] [--dry-run] [--rollback] runs
this installer for the install, and every other command runs in the container (sudo separe-server doctor).

Environment:
  SEPARE_INSTALL_REPO   Clone releases from this repository URL (a fork or a mirror) instead of
                        https://github.com/separecms/separe
  COMPOSE_PROJECT_NAME  Docker Compose project name (default: separe), for a second install on one machine.
                        A new install writes it into .env
  SEPARE_IMAGE          Name of the image to build and run (default: separe:local; with another
                        COMPOSE_PROJECT_NAME: <project>:local, with separe- in front when the name lacks it); a new install writes it into .env

Without --source the release comes from GitHub: while Separe is not public yet, the installer says so and stops
before it changes anything.

Exit codes: 0 installed (HTTPS may be pending, see the end screen), 1 failed, 2 usage error. With --behind-proxy,
HTTPS is pending while the web server does not pass the domain to Separe yet; --require-https then exits 1.
Log: /var/log/separe-install.log   Result: /var/log/separe-install.json   Backups: /var/backups/separe
On this computer: ~/.local/state/separe/ (install.log, install.json, backups/)
Another COMPOSE_PROJECT_NAME has its own: /var/log/separe-install-<project>.log (.json), /var/backups/separe-<project>,
and on this computer ~/.local/state/separe/installs/<project>/
Guide: https://github.com/separecms/separe/blob/main/docs/self-hosting/install-script.md
EOF
}

# ---------------------------------------------------------------- settings and output

init_settings() {
  REPO_URL="https://github.com/separecms/separe"
  GUIDE_URL="$REPO_URL/blob/main/docs/self-hosting/install-script.md"
  # Where releases are cloned from: SEPARE_INSTALL_REPO points at a fork or a mirror (and the tests at a local server).
  RELEASE_REPO="${SEPARE_INSTALL_REPO:-$REPO_URL}"
  RELEASE_REPO="${RELEASE_REPO%/}"; RELEASE_REPO="${RELEASE_REPO%.git}"
  SITE="https://separe.dev"
  LOG_FILE="/var/log/separe-install.log"
  RESULT_FILE="/var/log/separe-install.json"
  LOCK_FILE="/run/separe-install.lock"
  BACKUP_DIR="/var/backups/separe"
  CADDY_IMAGE="caddy:2.11.9"
  LE_STAGING="https://acme-staging-v02.api.letsencrypt.org/directory"
  MIN_DOCKER="28.0.0"
  MIN_COMPOSE="2.24.0"
  MIN_MEMORY_MB=900      # refuse below (1 GB servers report a little less)
  SWAP_BELOW_MB=3000     # add a swap file below this when there is none: the image build needs about 2 GB
  MIN_DISK_GB=5
  HEALTH_TIMEOUT=300
  CERT_TIMEOUT=150
  BUILD_TIMEOUT_MINUTES=30 # --build-timeout: a build step can hang on a stalled download (seen once: npm install, 9 minutes idle)

  LATEST_TAG=""
  SERVER_DIR="/opt/separe"
  DOMAIN="" EMAIL="" VERSION="" SOURCE="" INSTALL_DIR="" WITH_STORAGE=0 WITH_POSTGRES=0 WITH_UPDATER=0 FIREWALL=0 IP_ARG="" ANALYTICS="" ANALYTICS_URL=""
  SKIP_DNS=0 ASSUME_YES=0 DRY_RUN=0 INTERACTIVE=0 JSON=0 STAGING_CA=0 REQUIRE_HTTPS=0 WAIT_MINUTES=0 ACTION="install"
  EXISTING=0 CURRENT_VERSION="" TARGET_VERSION="" HOST_PORT=4400 PROFILES="tls" ENV_URL=""
  NEED_DOCKER=1 NEED_SWAP=0 PREFLIGHT_FAILED=0 STAGING="" STEP=0 STEPS=0
  MODE="" SITE_URL="" PUBLIC_IP4="" PUBLIC_IP6="" SERVER_IPS="" IP_UNKNOWN="the IP address of this server"
  HTTPS_STATE="" HTTPS_CAUSE="" HTTPS_HINT="" REACH_CAUSE="" REACH_HINT="" SETUP_TOKEN="" RUNNING_VERSION=""
  CHANGED=0 ROLLED_BACK="" T0=$SECONDS TIMINGS="" VOLUMES_BEFORE=""
  # TES-745: what an upgrade starts from. The version the install's container runs (its /healthz) decides, not only the
  # folder: after a rollback the folder already holds the new release while the previous image runs.
  RUNNING_BEFORE="" CONTAINER_FOUND=0 FROM_VERSION="" UPGRADING=0 ARCHIVE_BACKUP="" VOLUME_BACKUP="" PG_BACKUP=""
  STATE_DIR="" UP_SINCE="" MIGRATION_NOTE=""
  HOST_TLS=0 EXISTING_IP_CERT="" # TES-397: Caddy on the host's network (docker-compose.host-tls.yml), see choose_host_tls
  HOST_TLS_FILE="docker-compose.host-tls.yml"
  # --behind-proxy: no Caddy of Separe's own; the server's web server passes the domain to 127.0.0.1:$HOST_PORT. The
  # mode is remembered by a line in .env (upgrades, --uninstall and --purge read it).
  PROXY_TRUST="private" # what the web server's connection looks like inside the container (Docker's gateway)
  BEHIND_PROXY=0 PORT_ARG="" PROXY_MARKER="# separe-install: behind-proxy" CADDY_BLOCK="" NGINX_BLOCK="" PROXY_RETRY=15 PROXY_SKIPPED=0
  WEB_SERVER=""
  # On this computer (--local): no Caddy, Separe on http://localhost:$HOST_PORT, the folder and the state (log, result,
  # backups) in the user's home, no root. Remembered by a line in .env, like --behind-proxy.
  LOCAL=0 LOCAL_ARG=0 SERVER_ARG=0 LOCAL_MARKER="# separe-install: local" LOCAL_REASON="" MACHINE="server"
  WITH_GIVEN=0 LOCK_DIR="" DIR_GIVEN=0
  # The platform (detect_platform) and the distribution (check_os).
  OS_RELEASE="/etc/os-release" KERNEL="" IS_WSL=0 IS_ROOT=0 DOCKER_STATE="" DOCKER_ENGINE="" DOCKER_OS="" PLATFORM=""
  OS_ID="" OS_NAME="" CAN_INSTALL_DOCKER=0
  # The Compose project and the image: Compose reads COMPOSE_PROJECT_NAME and SEPARE_IMAGE from the environment
  # first, then from .env; the installer uses the same names for its own docker commands.
  PROJECT="separe" IMAGE="separe:local" PREVIOUS_IMAGE="separe:previous"
  # TES-775: the host command of a server install (see host_command_script). The marker line tells the installer's own
  # file from another separe-server, such as the npm package's, which it never replaces.
  HOST_COMMAND_NAME="separe-server" HOST_COMMAND_FILE="/usr/local/bin/separe-server" HOST_COMMAND_MARKER="# separe-install: host command"
  HOST_COMMAND_STATE="" HOST_COMMAND_WHY="" HOST_COMMAND_CREATED=0 INSTALLER_URL="$SITE/install.sh"
  export HOME="${HOME:-/root}" # cloud-init runs runcmd without HOME; the Docker CLI keeps its config there
  export DEBIAN_FRONTEND=noninteractive
}

init_colors() {
  if [[ -t 2 && -z "${NO_COLOR:-}" && "${TERM:-dumb}" != "dumb" ]]; then
    BOLD=$'\033[1m' DIM=$'\033[2m' RED=$'\033[31m' GREEN=$'\033[32m' YELLOW=$'\033[33m' BLUE=$'\033[34m' RESET=$'\033[0m'
  else
    BOLD="" DIM="" RED="" GREEN="" YELLOW="" BLUE="" RESET=""
  fi
}

# Every line goes to the terminal (coloured) and, outside a dry run, to the log (plain). With --json, stdout is fd 3
# and everything human goes to stderr.
to_log() { if [[ $DRY_RUN == 0 && -n "${LOG_READY:-}" ]]; then printf '%s\n' "$@" >>"$LOG_FILE"; fi; }
say() { printf '%s\n' "$*"; to_log "$*"; }
section() { printf '\n%s%s%s\n' "$BOLD$BLUE" "$*" "$RESET"; to_log "" "$*"; }
step() {
  STEP=$((STEP + 1)); STEP_T0=$SECONDS; STEP_NAME="$*"
  printf '\n%s[%d/%d] %s%s\n' "$BOLD$BLUE" "$STEP" "$STEPS" "$*" "$RESET"; to_log "" "[$STEP/$STEPS] $*"
}
step_done() { TIMINGS="${TIMINGS}${TIMINGS:+,}{\"step\":$(json_str "${STEP_NAME:-?}"),\"seconds\":$((SECONDS - ${STEP_T0:-$SECONDS}))}"; }
ok() { printf '  %sok%s    %s\n' "$GREEN" "$RESET" "$*"; to_log "  ok    $*"; }
info() { printf '  %s\n' "$*"; to_log "  $*"; }
warn() { printf '  %swarn%s  %s\n' "$YELLOW" "$RESET" "$*" >&2; to_log "  warn  $*"; }
would() { printf '  %swould%s %s\n' "$DIM" "$RESET" "$*"; }
die() { # die <message> [hint]
  printf '\n%serror%s %s\n' "$RED$BOLD" "$RESET" "$1" >&2
  if [[ -n "${2:-}" ]]; then printf '      %s\n' "$2" >&2; fi
  to_log "error $1" "${2:-}"
  if [[ -n "${LOG_READY:-}" ]]; then printf '      Log: %s\n      Troubleshooting: %s#troubleshooting\n' "$LOG_FILE" "$GUIDE_URL" >&2; fi
  FAIL_MESSAGE="$1" FAIL_HINT="${2:-}"
  exit 1
}
declined() { # the person answered no: not an error, so no red label and no troubleshooting link
  printf '\nStopped; nothing was changed.\n' >&2
  to_log "stopped: declined at a question"
  FAIL_MESSAGE="Stopped; nothing was changed."
  exit 1
}
usage_error() {
  printf '%serror%s %s\n       Run with --help for the options.\n' "$RED$BOLD" "$RESET" "$1" >&2
  FAIL_MESSAGE="$1"
  if [[ $JSON == 1 ]]; then printf '{"ok":false,"exitCode":2,"error":%s}\n' "$(json_str "$1")" >&3; fi
  exit 2
}

# A failed check: stops a real run, is only reported in a dry run.
fail_check() {
  if [[ $DRY_RUN == 1 ]]; then
    printf '  %sstop%s  %s\n' "$RED" "$RESET" "$1"
    if [[ -n "${2:-}" ]]; then printf '        %s\n' "$2"; fi
    PREFLIGHT_FAILED=1
  else
    die "$1" "${2:-}"
  fi
}

# run <description> <command...>: the command's output goes to the log only; on failure the end of it is shown.
run() {
  local desc="$1"; shift
  to_log "  \$ $*"
  if "$@" >>"$LOG_FILE" 2>&1; then return 0; fi
  printf '\n%s--- last lines of %s ---%s\n' "$DIM" "$LOG_FILE" "$RESET" >&2
  tail -n 25 "$LOG_FILE" >&2 || true
  die "$desc failed." "The full output is in $LOG_FILE."
}

# run_long [--limit <seconds> <hint>] <description> <command...>: like run, with a progress line every 30 seconds.
# With --limit, a command still running after that many seconds is stopped (with what it started) and the run fails
# with the hint.
run_long() {
  local limit=0 limit_hint=""
  if [[ "$1" == --limit ]]; then limit="$2" limit_hint="$3"; shift 3; fi
  local desc="$1"; shift
  to_log "  \$ $*"
  "$@" >>"$LOG_FILE" 2>&1 &
  local pid=$! start=$SECONDS next=30
  while kill -0 "$pid" 2>/dev/null; do
    sleep 2
    if (( limit > 0 && SECONDS - start >= limit )); then
      to_log "  stopped after $(elapsed "$limit")"
      stop_tree "$pid"
      printf '\n%s--- last lines of %s ---%s\n' "$DIM" "$LOG_FILE" "$RESET" >&2
      tail -n 25 "$LOG_FILE" >&2 || true
      die "$desc did not finish within $(elapsed "$limit") and was stopped." "$limit_hint"
    fi
    if (( SECONDS - start >= next )); then info "${DIM}still working ($(elapsed $((SECONDS - start))))${RESET}"; next=$((next + 30)); fi
  done
  if wait "$pid"; then return 0; fi
  printf '\n%s--- last lines of %s ---%s\n' "$DIM" "$LOG_FILE" "$RESET" >&2
  tail -n 25 "$LOG_FILE" >&2 || true
  die "$desc failed." "The full output is in $LOG_FILE."
}

elapsed() { printf '%dm%02ds' $(($1 / 60)) $(($1 % 60)); }

# The processes a process started, deepest first (pgrep from procps; none when it is missing).
descendants() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null || true); do descendants "$child"; printf '%s\n' "$child"; done
}
# stop_tree <pid>: stop a background command and everything it started: TERM, then KILL after 10 seconds. Stopping
# docker compose ends its build: BuildKit cancels a build whose client is gone.
stop_tree() {
  local pid="$1" waited=0 procs
  procs="$(descendants "$pid")"
  # shellcheck disable=SC2086 # a list of process ids
  kill -TERM $procs "$pid" 2>/dev/null || true
  while (( waited < 10 )) && kill -0 "$pid" 2>/dev/null; do sleep 2; waited=$((waited + 2)); done
  procs="$(descendants "$pid")"
  # shellcheck disable=SC2086
  kill -KILL $procs "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}

json_str() { # a JSON string literal
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\n'/\\n}"; s="${s//$'\r'/}"; s="${s//$'\t'/\\t}"
  printf '"%s"' "$s"
}
json_or_null() { if [[ -n "$1" ]]; then json_str "$1"; else printf 'null'; fi; }

# ---------------------------------------------------------------- arguments and questions

parse_args() {
  while [[ $# -gt 0 ]]; do
    local arg="$1" value=""
    case "$arg" in
      --*=*) value="${arg#*=}"; arg="${arg%%=*}" ;;
    esac
    case "$arg" in
      --domain | --email | --version | --source | --dir | --with | --ip | --wait | --port | --build-timeout | --analytics)
        if [[ -z "$value" ]]; then
          [[ $# -ge 2 && "$2" != --* ]] || usage_error "$arg needs a value."
          value="$2"; shift
        fi ;;
    esac
    case "$arg" in
      --domain) DOMAIN="$value" ;;
      --email) EMAIL="$value" ;;
      --version) VERSION="$value" ;;
      --source) SOURCE="$value" ;;
      --dir) INSTALL_DIR="${value%/}"; DIR_GIVEN=1 ;;
      --ip) IP_ARG="$value" ;;
      --wait) WAIT_MINUTES="$value" ;;
      --build-timeout) BUILD_TIMEOUT_MINUTES="$value" ;;
      --port) PORT_ARG="$value" ;;
      --analytics) ANALYTICS="$value" ;;
      --behind-proxy) BEHIND_PROXY=1 ;;
      --local) LOCAL_ARG=1 ;;
      --server) SERVER_ARG=1 ;;
      --with)
        local item
        for item in ${value//,/ }; do
          case "$item" in
            storage) WITH_STORAGE=1; WITH_GIVEN=1 ;;
            postgres) WITH_POSTGRES=1; WITH_GIVEN=1 ;;
            updater) WITH_UPDATER=1 ;; # TES-775: the opt-in updater (setup_updater), new installs and upgrades
            *) usage_error "Unknown --with option: $item (supported: storage, postgres, updater)." ;;
          esac
        done ;;
      --firewall) FIREWALL=1 ;;
      --skip-dns-check) SKIP_DNS=1 ;;
      --require-https) REQUIRE_HTTPS=1 ;;
      --staging) STAGING_CA=1 ;;
      --json) JSON=1 ;;
      --uninstall | --purge | --rollback)
        [[ $ACTION == install ]] || usage_error "Use one of --uninstall, --purge and --rollback, not two."
        ACTION="${arg#--}" ;;
      -y | --yes) ASSUME_YES=1 ;;
      --dry-run) DRY_RUN=1 ;;
      -h | --help) usage; exit 0 ;;
      *) usage_error "Unknown option: $1" ;;
    esac
    shift
  done
  if [[ -n "$VERSION" ]]; then
    [[ "$VERSION" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage_error "--version must look like v0.42.0 (got: $VERSION)."
    VERSION="v${VERSION#v}"
  fi
  if [[ -n "$VERSION" && -n "$SOURCE" ]]; then usage_error "Use --version or --source, not both."; fi
  if [[ -n "$SOURCE" && ! -e "$SOURCE" ]]; then usage_error "--source $SOURCE does not exist."; fi
  if [[ -n "$SOURCE" && "$SOURCE" != /* ]]; then # absolute, for the messages and the copy
    if [[ -d "$SOURCE" ]]; then SOURCE="$(cd "$SOURCE" && pwd)"; else SOURCE="$(cd "$(dirname "$SOURCE")" && pwd)/$(basename "$SOURCE")"; fi
  fi
  [[ -z "$INSTALL_DIR" || "$INSTALL_DIR" == /* ]] || usage_error "--dir must be an absolute path (got: $INSTALL_DIR)."
  [[ "$WAIT_MINUTES" =~ ^[0-9]+$ && "$WAIT_MINUTES" -le 120 ]] || usage_error "--wait must be a number of minutes from 0 to 120 (got: $WAIT_MINUTES)."
  if ! [[ "$BUILD_TIMEOUT_MINUTES" =~ ^[0-9]{1,3}$ ]] || (( 10#$BUILD_TIMEOUT_MINUTES < 5 || 10#$BUILD_TIMEOUT_MINUTES > 240 )); then
    usage_error "--build-timeout must be a number of minutes from 5 to 240 (got: $BUILD_TIMEOUT_MINUTES)."
  fi
  BUILD_TIMEOUT_MINUTES="$((10#$BUILD_TIMEOUT_MINUTES))"
  if [[ -n "$IP_ARG" ]] && ! valid_ip4 "$IP_ARG"; then usage_error "--ip must be an IPv4 address (got: $IP_ARG)."; fi
  if [[ $ACTION != install && ( -n "$DOMAIN" || -n "$VERSION" || -n "$SOURCE" || $WITH_STORAGE == 1 || $WITH_POSTGRES == 1 || $WITH_UPDATER == 1 || $BEHIND_PROXY == 1 || -n "$PORT_ARG" || -n "$ANALYTICS" ) ]]; then
    usage_error "--$ACTION takes only --dir, --local, --server, --yes, --json and --dry-run."
  fi
  [[ $LOCAL_ARG == 0 || $SERVER_ARG == 0 ]] || usage_error "Use --local or --server, not both."
  if [[ $LOCAL_ARG == 1 ]]; then
    local f=""
    [[ -n "$DOMAIN" ]] && f="--domain"
    [[ -n "$IP_ARG" ]] && f="--ip"
    [[ -n "$EMAIL" ]] && f="--email"
    [[ $BEHIND_PROXY == 1 ]] && f="--behind-proxy"
    [[ $FIREWALL == 1 ]] && f="--firewall"
    [[ $STAGING_CA == 1 ]] && f="--staging"
    [[ -z "$f" ]] || usage_error "$f does not go with --local: on this computer Separe runs on http://localhost without a domain, Caddy or firewall. For a server, run the installer on the server."
  fi
  if [[ -n "$PORT_ARG" ]]; then
    if [[ $BEHIND_PROXY == 0 && $LOCAL_ARG == 0 ]] && server_flags; then port_needs_mode; fi
    if ! [[ "$PORT_ARG" =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT_ARG < 1024 || 10#$PORT_ARG > 65535 )); then
      usage_error "--port must be a port number from 1024 to 65535 (got: $PORT_ARG)."
    fi
    PORT_ARG="$((10#$PORT_ARG))"
  fi
  parse_analytics
  return 0
}

parse_analytics() { # --analytics: where the analytics are stored; the URL of another Postgres comes from the environment
  local url="${SEPARE_ANALYTICS_DATABASE_URL:-}" valid="^postgres(ql)?://[^[:space:]'\"]+$" loopback='@(localhost|127\.0\.0\.1)[:/]'
  case "$ANALYTICS" in
    "" | sqlite) ANALYTICS_URL="" ;;
    main)
      [[ $WITH_STORAGE == 1 || $WITH_POSTGRES == 1 ]] || usage_error "--analytics main stores the analytics in the Postgres of the content: add --with postgres."
      ANALYTICS_URL=main ;;
    postgres | postgres://* | postgresql://*)
      [[ "$ANALYTICS" == postgres ]] && ANALYTICS="$url"
      [[ "$ANALYTICS" =~ $valid ]] || usage_error "--analytics postgres needs a postgres:// URL in SEPARE_ANALYTICS_DATABASE_URL."
      [[ ! "$ANALYTICS" =~ $loopback ]] || usage_error "The URL of the analytics points at localhost, which inside the container is the container itself. Use a host name, or --analytics main."
      ANALYTICS_URL="$ANALYTICS"; ANALYTICS=postgres ;;
    *) usage_error "--analytics must be sqlite, main or postgres." ;;
  esac
}

port_needs_mode() { usage_error "--port goes with --local or --behind-proxy (Separe's own Caddy reaches it on any port)."; }

server_flags() { # true when a flag of this run only makes sense on a server
  [[ $SERVER_ARG == 1 || -n "$DOMAIN" || -n "$IP_ARG" || $BEHIND_PROXY == 1 || -n "$EMAIL" || $FIREWALL == 1 || $STAGING_CA == 1 ]]
}

# Behind the server's web server, that web server owns ports 80 and 443, their certificate and their firewall rules.
# Checked once the mode is known: from the flags (a new install) or from .env (an existing one).
refuse_proxy_conflicts() {
  local why="the firewall belongs to the web server that already runs here, and Separe needs no port in it (it listens on 127.0.0.1)"
  [[ $EXISTING == 1 ]] && why="this install runs behind the web server of this server (.env), $why"
  [[ $FIREWALL == 0 ]] || usage_error "--firewall does not go with --behind-proxy: $why."
  if [[ $EXISTING == 0 && -n "$EMAIL" ]]; then
    usage_error "--email does not go with --behind-proxy: it is for the certificates of Separe's own Caddy, and here your web server holds the certificate."
  fi
  return 0
}

valid_domain() { [[ "$1" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$ ]]; }
valid_email() { [[ "$1" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; }
valid_ip4() { [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }

# Interactive when someone is at a terminal: stdin is the curl pipe, so questions are read from /dev/tty.
detect_interactive() {
  if [[ $ASSUME_YES == 0 && -t 2 ]] && { : </dev/tty; } 2>/dev/null; then INTERACTIVE=1; fi
}

# ask <prompt> <variable> [default]. The reply is set in the caller's <variable>: the local name must not be one a
# caller passes (printf -v would set this function's own local), and a closed terminal stops the run, never loops.
ask() {
  local _ask_reply
  printf '%s%s%s ' "$BOLD" "$1" "$RESET" >/dev/tty
  IFS= read -r _ask_reply </dev/tty || die "No answer: the terminal closed." "Run the installer again, or pass the options and --yes."
  _ask_reply="${_ask_reply:-${3:-}}"
  printf -v "$2" '%s' "$_ask_reply"
}

menu() { printf '\n'; printf '  %s\n' "$@"; } >/dev/tty # menu <line...>: the choices of a question

confirm() { # confirm <question> <default y|n>: true for yes
  local answer hint="[Y/n]"
  [[ $2 == n ]] && hint="[y/N]"
  printf '%s%s%s %s ' "$BOLD" "$1" "$RESET" "$hint" >/dev/tty
  IFS= read -r answer </dev/tty || die "No answer: the terminal closed." "Run the installer again, or pass the options and --yes."
  answer="${answer:-$2}"
  [[ "$answer" =~ ^[Yy] ]]
}

env_get() { # env_get <key> <file>: the last value of KEY=… without quotes ("" when the file is missing or unreadable)
  [[ -f "$2" && -r "$2" ]] || return 0
  sed -n "s/^$1=//p" "$2" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

# ---------------------------------------------------------------- the platform, the mode and the wizard
# Where Separe runs: on this computer (local) or on a server. The flags decide (--local; --server, --domain, --ip,
# --behind-proxy and the other server flags), then the .env of an existing install, then what this machine looks like:
# macOS, WSL, Docker Desktop and Linux without root (where Docker works for the user) are this computer, Linux as root
# a server. In a terminal on Linux the wizard asks, with that answer pre-selected.

detect_platform() {
  KERNEL="$(uname -s 2>/dev/null || true)"; KERNEL="${KERNEL:-unknown}"
  IS_WSL=0
  if [[ $KERNEL == Linux ]] && grep -qi microsoft <<<"$(uname -r 2>/dev/null || true)"; then IS_WSL=1; fi
  IS_ROOT=0
  if [[ "$(id -u 2>/dev/null || true)" == 0 ]]; then IS_ROOT=1; fi
  DOCKER_STATE="missing" DOCKER_ENGINE="" DOCKER_OS=""
  if command -v docker >/dev/null 2>&1; then
    if grep -qi podman <<<"$(docker --version 2>/dev/null || true)"; then
      DOCKER_STATE="podman"
    else
      DOCKER_ENGINE="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
      if [[ -n "$DOCKER_ENGINE" ]]; then
        DOCKER_STATE="ok"
        DOCKER_OS="$(docker info --format '{{.OperatingSystem}}' 2>/dev/null || true)"
      else
        DOCKER_STATE="down"
      fi
    fi
  fi
  case "$KERNEL" in
    Darwin) PLATFORM="macOS $(sw_vers -productVersion 2>/dev/null || true)"; PLATFORM="${PLATFORM% }" ;;
    Linux)
      PLATFORM="$(env_get PRETTY_NAME "$OS_RELEASE")"; PLATFORM="${PLATFORM:-Linux}"
      if [[ $IS_WSL == 1 ]]; then PLATFORM="Windows (WSL 2): $PLATFORM"; fi ;;
    *) PLATFORM="$KERNEL" ;;
  esac
}

local_reason() { # why this machine is "this computer" ("" when it looks like a server)
  if [[ $KERNEL != Linux ]]; then printf '%s' "$PLATFORM"
  elif [[ $IS_WSL == 1 ]]; then printf 'Windows with WSL'
  elif [[ "$DOCKER_OS" == "Docker Desktop" ]]; then printf 'Docker Desktop'
  elif [[ $IS_ROOT == 0 && $DOCKER_STATE == ok ]]; then printf 'not root, and Docker works for this user'
  fi
  return 0
}

install_mode() { # install_mode <dir>: local or server for the .env of an install there, "" without one
  [[ -e "$1/.env" ]] || return 0
  # A .env this user cannot read (a server install, mode 600 for root) is a server install.
  if grep -qxF "$LOCAL_MARKER" "$1/.env" 2>/dev/null; then printf local; else printf server; fi
}

local_dir() { printf '%s/separe' "${HOME%/}"; }

resolve_mode() {
  local explicit="" found
  if [[ $LOCAL_ARG == 1 ]]; then explicit="local"; elif server_flags; then explicit="server"; fi
  LOCAL_REASON="$(local_reason)"
  case "$explicit" in
    local) LOCAL=1 ;;
    server) LOCAL=0 ;;
    *)
      LOCAL=0 found=""
      [[ -z "$INSTALL_DIR" ]] || found="$(install_mode "$INSTALL_DIR")"
      if [[ "$found" == local ]]; then LOCAL=1
      elif [[ -n "$found" ]]; then LOCAL=0
      # A server install exists here: upgrades and uninstalls find it (and then need root).
      elif [[ -z "$INSTALL_DIR" && $KERNEL == Linux && -e "$SERVER_DIR/.env" ]]; then LOCAL=0
      elif [[ -n "$LOCAL_REASON" ]]; then LOCAL=1
      elif [[ -z "$INSTALL_DIR" && -n "$(install_mode "$(local_dir)")" ]]; then LOCAL=1; fi ;;
  esac
  # An existing install keeps its mode: its .env decides, whatever the flags say (read_existing warns).
  [[ -n "$INSTALL_DIR" ]] || INSTALL_DIR="$([[ $LOCAL == 1 ]] && local_dir || printf '%s' "$SERVER_DIR")"
  found="$(install_mode "$INSTALL_DIR")"
  if [[ "$found" == local ]]; then LOCAL=1; elif [[ "$found" == server ]]; then LOCAL=0; fi
  # The wizard's first question, on Linux (elsewhere a server install is not possible): a new install, no mode flags.
  if [[ -z "$explicit" && -z "$found" && $ACTION == install && $INTERACTIVE == 1 && $DRY_RUN == 0 && $KERNEL == Linux && $IS_WSL == 0 ]]; then
    wizard_where
    if [[ $DIR_GIVEN == 0 ]]; then
      INSTALL_DIR="$([[ $LOCAL == 1 ]] && local_dir || printf '%s' "$SERVER_DIR")"
      [[ -z "$(install_mode "$INSTALL_DIR")" ]] || die "$INSTALL_DIR already has an install of Separe." "Run the installer again without choosing: it upgrades that install."
    fi
  fi
  if [[ $LOCAL == 1 ]]; then MODE="local"; MACHINE="computer"; fi
  if [[ $LOCAL == 0 && -n "$PORT_ARG" && $BEHIND_PROXY == 0 && -z "$found" ]]; then port_needs_mode; fi
  return 0
}

WIZARD_WHERE=""
wizard_where() {
  local def=3 choice
  if [[ -n "$LOCAL_REASON" ]]; then def=1
  elif [[ -n "$(port_holder 80)$(port_holder 443)" ]]; then def=4; fi
  printf '\n%s\n' "Where should Separe run?" >/dev/tty
  menu "1  On this computer: http://localhost, to try it out and to build a website" \
    "2  On this server, with a domain: HTTPS for a name such as cms.example.com" \
    "3  On this server, by its IP address for now: HTTPS for the IP, the domain later in the Studio" \
    "4  On this server, behind the web server it already runs (nginx, Caddy, Apache)"
  while :; do
    ask "Choose [1-4] (Enter: $def):" choice "$def"
    case "$choice" in
      1) LOCAL=1; break ;;
      2) WIZARD_WHERE="domain"; break ;;
      3) WIZARD_WHERE="ip"; break ;;
      4) BEHIND_PROXY=1; break ;;
    esac
    printf '  Choose 1, 2, 3 or 4.\n' >/dev/tty
  done
}

# The wizard on this computer: Docker first (start it, or the npm path without it), then the port.
wizard_local() {
  while [[ $DOCKER_STATE == down ]]; do
    printf '\n%s\n  %s\n' "Docker is installed but does not answer." "$(docker_start_hint)" >/dev/tty
    local again=""
    ask "Press Enter to check again (q quits):" again ""
    [[ "$again" != [qQ]* ]] || die "Stopped; nothing was changed." "$(docker_start_hint)"
    detect_platform
  done
  if [[ $DOCKER_STATE == missing ]]; then offer_npm; fi
  [[ -z "$PORT_ARG" ]] || return 0
  local suggested answer who
  suggested="$(free_port_from 4400 || true)"; suggested="${suggested:-4400}"
  printf '\n%s\n' "Separe runs on http://localhost:<port> on this computer." >/dev/tty
  while :; do
    ask "Port (Enter: $suggested):" answer "$suggested"
    if [[ "$answer" =~ ^[0-9]{1,5}$ ]] && (( 10#$answer >= 1024 && 10#$answer <= 65535 )); then
      answer="$((10#$answer))"; who="$(port_holder "$answer")"
      if [[ -z "$who" ]]; then PORT_ARG="$answer"; break; fi
      printf '  Port %s is in use by %s.\n' "$answer" "$who" >/dev/tty
    else
      printf '  Not a port from 1024 to 65535: %s\n' "$answer" >/dev/tty
    fi
  done
}

wizard_storage() { # the database and media, unless --with decided
  [[ $WITH_GIVEN == 0 ]] || return 0
  local choice
  printf '\n%s\n' "Where should the content be stored?" >/dev/tty
  menu "1  SQLite, media on disk: the simplest, enough for most sites" \
    "2  Postgres, media on disk" \
    "3  Postgres, and an S3-compatible server for media"
  while :; do
    ask "Choose [1-3] (Enter: 1):" choice 1
    case "$choice" in
      1) break ;;
      2) WITH_POSTGRES=1; break ;;
      3) WITH_STORAGE=1; break ;;
    esac
    printf '  Choose 1, 2 or 3.\n' >/dev/tty
  done
}

node_major() { # the major version of the installed Node.js ("" without one)
  command -v node >/dev/null 2>&1 || return 0
  local v; v="$(node -p 'process.versions.node' 2>/dev/null || true)"; v="${v%%.*}"
  if [[ "$v" =~ ^[0-9]+$ ]]; then printf '%s' "$v"; fi
  return 0
}

npm_hint() { # the way without Docker
  local major; major="$(node_major)"
  if [[ -n "$major" ]] && (( major >= 24 )); then
    printf '%s' "Or run Separe without Docker (Node.js $major is installed): npm create separe my-cms, then cd my-cms && npm start"
  else
    printf '%s' "Or run Separe without Docker: install Node.js 24 or newer (https://nodejs.org), then npm create separe my-cms"
  fi
}

# No Docker, Node.js 24 or newer: the npm path, run for the person when they want (the installer ends there).
offer_npm() {
  local major name=""; major="$(node_major)"
  [[ -n "$major" ]] && (( major >= 24 )) || return 0
  printf '\n%s\n%s\n  %s\n  %s\n' "Docker is not installed on this computer, but Node.js $major is." \
    "Separe also runs without Docker, with npm:" "npm create separe my-cms" "cd my-cms && npm start" >/dev/tty
  confirm "Run these now, in $PWD?" y || return 0
  while :; do
    ask "Folder for the project (Enter: my-cms):" name my-cms
    if [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ && ! -e "$name" ]]; then break; fi
    printf '  Use a new folder name of letters, digits, dots, dashes and underscores (%s exists or is not one).\n' "$name" >/dev/tty
  done
  MODE="npm"
  to_log "  \$ npm create separe $name"
  npm create separe "$name" </dev/tty >/dev/tty 2>&1 || die "npm create separe $name failed." "Run it yourself: npm create separe $name"
  SITE_URL="http://localhost:4400"
  if confirm "Start it now (Ctrl-C stops it)?" y; then
    write_result 0; release_lock; trap - EXIT
    cd "$name" && exec npm start </dev/tty >/dev/tty 2>&1
  fi
  say "Start it: cd $PWD/$name && npm start"
  exit 0
}

docker_install_hint() { # how to get Docker here
  if [[ $LOCAL == 1 ]]; then
    if [[ $KERNEL == Darwin ]]; then printf '%s' "Install Docker Desktop (https://docs.docker.com/desktop/setup/install/mac-install/), OrbStack or Colima, start it, and run the installer again."
    elif [[ $IS_WSL == 1 ]]; then printf '%s' "Install Docker Desktop for Windows and turn on its WSL integration for this distribution (https://docs.docker.com/desktop/features/wsl/), or Docker Engine inside WSL (https://docs.docker.com/engine/install/), then run the installer again."
    else printf '%s' "Install Docker Engine (https://docs.docker.com/engine/install/) or Docker Desktop, start it, and run the installer again."; fi
    return 0
  fi
  local how=""
  case "$OS_ID" in
    alpine) how=" (apk add docker docker-cli-compose && rc-update add docker && service docker start)" ;;
    arch | manjaro) how=" (pacman -S docker docker-compose && systemctl enable --now docker)" ;;
    opensuse* | sles) how=" (zypper install docker docker-compose && systemctl enable --now docker)" ;;
  esac
  printf '%s' "Install Docker Engine $MIN_DOCKER or newer with the Compose plugin for ${OS_NAME:-this system}$how: $(docker_docs_url). Start it, then run the installer again."
}

docker_docs_url() { # Docker's install page for this distribution
  local page=""
  case "$OS_ID" in
    ubuntu | debian | fedora | rhel | raspbian | sles) page="$OS_ID/" ;;
    centos | rocky | almalinux) page="centos/" ;;
  esac
  printf 'https://docs.docker.com/engine/install/%s' "$page"
}

docker_start_hint() { # how to start Docker here
  if [[ $LOCAL == 1 && $KERNEL == Darwin ]]; then printf '%s' "Start Docker Desktop (or OrbStack, or: colima start) and run the installer again."
  elif [[ $LOCAL == 1 && $IS_WSL == 1 ]]; then printf '%s' "Start Docker Desktop on Windows with WSL integration on for this distribution (Settings › Resources › WSL integration), or Docker Engine in WSL (sudo service docker start), then run the installer again."
  elif [[ $LOCAL == 1 ]]; then printf '%s' "Start Docker (sudo systemctl start docker). To use it without sudo: sudo usermod -aG docker \$USER, then log in again."
  else printf '%s' "Start it (systemctl start docker, or service docker start) and run the installer again."; fi
}

# Local state (log, result, lock, backups) lives in the user's home; a server's in /var. TES-745: each install has its
# own, by its Compose project name (unique on a machine: two installs with one name would share their volumes). The
# default project "separe" keeps the paths every earlier install used; another project gets its own folder (this
# computer: <state>/separe/installs/<project>/) or names (a server: /var/log/separe-install-<project>.log and .json,
# /var/backups/separe-<project>), so --purge of one install never deletes another one's result file or backups.
set_paths() {
  local other=""
  [[ "$PROJECT" == separe ]] || other="$PROJECT"
  if [[ $LOCAL == 1 ]]; then
    local state="${XDG_STATE_HOME:-$HOME/.local/state}/separe"
    [[ -z "$other" ]] || state="$state/installs/$other"
    STATE_DIR="$state"
    LOG_FILE="$state/install.log" RESULT_FILE="$state/install.json" LOCK_FILE="$state/install.lock" BACKUP_DIR="$state/backups"
    return 0
  fi
  [[ -n "$other" ]] || return 0
  LOG_FILE="/var/log/separe-install-$other.log" RESULT_FILE="/var/log/separe-install-$other.json"
  LOCK_FILE="/run/separe-install-$other.lock" BACKUP_DIR="/var/backups/separe-$other"
}

state_plan_line() { # where this install keeps its log, result and volume backups (the plan names it)
  if [[ $LOCAL == 1 ]]; then info "Log, result and backups of this install: $STATE_DIR/ (install.log, install.json, backups/)"
  else info "Log and result of this install: $LOG_FILE and $RESULT_FILE; volume backups: $BACKUP_DIR"; fi
}

# The Compose project and image names: the environment, then .env, then the defaults (as Compose resolves them).
resolve_names() {
  local env="$INSTALL_DIR/.env" v
  v="${COMPOSE_PROJECT_NAME:-}"; [[ -n "$v" ]] || v="$(env_get COMPOSE_PROJECT_NAME "$env")"
  PROJECT="${v:-separe}"
  [[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || usage_error "COMPOSE_PROJECT_NAME must be lowercase letters, digits, dashes and underscores (got: $PROJECT)."
  v="${SEPARE_IMAGE:-}"; [[ -n "$v" ]] || v="$(env_get SEPARE_IMAGE "$env")"
  # Another Compose project gets its own image names: two installs on one machine never share separe:local and
  # separe:previous (a rebuild or a --purge of one would take the other's images).
  if [[ -n "$v" ]]; then IMAGE="$v"; elif [[ "$PROJECT" == separe ]]; then IMAGE="separe:local"; elif [[ "$PROJECT" == separe-* ]]; then IMAGE="$PROJECT:local"; else IMAGE="separe-$PROJECT:local"; fi
  [[ "$IMAGE" =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]] || usage_error "SEPARE_IMAGE must be an image name such as separe:local (got: $IMAGE)."
  if [[ "${IMAGE##*/}" == *:* ]]; then PREVIOUS_IMAGE="${IMAGE%:*}:previous"; else PREVIOUS_IMAGE="$IMAGE:previous"; fi
}

# A lock against two runs at once: flock where it exists, else a directory (mkdir is atomic; macOS has no flock).
take_lock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$LOCK_FILE"
    flock -n 9 || die "Another run of the installer is in progress."
    return 0
  fi
  local pid
  if ! mkdir "$LOCK_FILE.d" 2>/dev/null; then
    pid="$(cat "$LOCK_FILE.d/pid" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then die "Another run of the installer is in progress."; fi
    rm -rf "$LOCK_FILE.d" # left by a run that is gone
    mkdir "$LOCK_FILE.d" 2>/dev/null || die "Another run of the installer is in progress."
  fi
  LOCK_DIR="$LOCK_FILE.d"
  printf '%s\n' "$$" >"$LOCK_DIR/pid"
}
release_lock() { if [[ -n "$LOCK_DIR" ]]; then rm -rf "$LOCK_DIR"; LOCK_DIR=""; fi; }

source_version() { # source_version <dir>: "version" from package.json
  { sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$1/package.json" 2>/dev/null || true; } | head -n 1
}

read_existing() {
  local env="$INSTALL_DIR/.env"
  if [[ ! -f "$env" ]]; then
    if [[ -d "$INSTALL_DIR" && -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]]; then
      die "$INSTALL_DIR exists but has no .env, so it is not a Separe install this script can upgrade." "Move it away, or install somewhere else with --dir."
    fi
    return 0
  fi
  EXISTING=1
  CURRENT_VERSION="$(source_version "$INSTALL_DIR")"
  local port profiles domain
  port="$(env_get SEPARE_HOST_PORT "$env")"
  profiles="$(env_get COMPOSE_PROFILES "$env")"
  # The port goes into URLs and, with docker-compose.host-tls.yml, into Caddy's UPSTREAM (the Caddyfile is text):
  # nothing but a port number.
  if [[ -n "$port" ]]; then
    if ! [[ "$port" =~ ^[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
      die "SEPARE_HOST_PORT in $env must be a port number (1 to 65535), not \"$port\"." "Fix the line in $env and run the installer again."
    fi
    HOST_PORT="$port"
  fi
  PROFILES="$profiles"
  ENV_URL="$(env_get SEPARE_PUBLIC_URL "$env")"
  domain="$(env_get SEPARE_DOMAIN "$env")"
  if [[ $LOCAL == 1 ]]; then # an install on this computer (resolve_mode read the line in .env)
    MODE="local" BEHIND_PROXY=0
    if server_flags; then warn "The server options are ignored: $INSTALL_DIR is an install on this computer (.env), and .env is kept."; fi
    if [[ -n "$PORT_ARG" && "$PORT_ARG" != "$HOST_PORT" ]]; then warn "--port is ignored: .env exists and is kept (SEPARE_HOST_PORT=$HOST_PORT)."; fi
    if [[ $WITH_STORAGE == 1 || $WITH_POSTGRES == 1 ]] && [[ ",$PROFILES," != *",storage,"* && ",$PROFILES," != *",postgres,"* ]]; then
      warn "--with is ignored: .env exists and is kept. Moving to Postgres: docs/self-hosting/storage.md"
    fi
    if [[ -n "$ANALYTICS" ]]; then warn "--analytics is ignored: .env exists and is kept. Moving the analytics: docs/self-hosting/analytics.md"; fi
    return 0
  fi
  if [[ $LOCAL_ARG == 1 ]]; then warn "--local is ignored: $INSTALL_DIR is a server install (.env), and .env is kept."; fi
  if [[ "$(env_get COMPOSE_FILE "$env")" == *"$HOST_TLS_FILE"* ]]; then HOST_TLS=1; fi
  EXISTING_IP_CERT="$(env_get SEPARE_IP_CERTIFICATE "$env")"
  # The mode of the install, not the flags of this run: .env says whether it runs behind the server's web server.
  local asked_proxy=$BEHIND_PROXY
  BEHIND_PROXY=0
  if grep -qxF "$PROXY_MARKER" "$env" 2>/dev/null; then BEHIND_PROXY=1; MODE="behind-proxy"; fi
  if [[ $asked_proxy == 1 && $BEHIND_PROXY == 0 && ",$PROFILES," == *",tls,"* ]]; then
    warn "--behind-proxy is ignored: this install runs its own Caddy and .env is kept. To move it behind a web server of this server: $GUIDE_URL#on-a-server-that-already-runs-a-web-server"
  fi
  if [[ $BEHIND_PROXY == 1 && -n "$PORT_ARG" && "$PORT_ARG" != "$HOST_PORT" ]]; then
    warn "--port is ignored: .env exists and is kept (SEPARE_HOST_PORT=$HOST_PORT)."
  elif [[ $BEHIND_PROXY == 0 && -n "$PORT_ARG" ]]; then
    warn "--port is ignored: it goes with --behind-proxy, and this install runs its own Caddy."
  fi
  if [[ $BEHIND_PROXY == 1 ]]; then refuse_proxy_conflicts; fi
  if [[ $BEHIND_PROXY == 0 && ",$PROFILES," != *",tls,"* ]]; then
    die "$env has no tls in COMPOSE_PROFILES, so it is not an install with Caddy that this script manages." \
      "Add COMPOSE_PROFILES=tls to it, or upgrade by hand: $REPO_URL/blob/main/docs/self-hosting/deployment.md#upgrading-and-rolling-back"
  fi
  if [[ -n "$DOMAIN" ]]; then
    warn "--domain is ignored on an upgrade. Change the address in the Studio (Server admin › Site address) or with: cd $INSTALL_DIR && sudo docker compose exec separe separe-server instance address set $DOMAIN"
  fi
  if [[ -n "$ENV_URL" ]]; then
    info "SEPARE_PUBLIC_URL in .env pins the address to $ENV_URL. Remove it${domain:+ (and SEPARE_DOMAIN)} to change the address in the Studio."
  fi
  if [[ -n "$EMAIL" && "$EMAIL" != "$(env_get SEPARE_ACME_EMAIL "$env")" ]]; then warn "--email is ignored: .env exists and is kept."; fi
  if [[ $STAGING_CA == 1 && $BEHIND_PROXY == 0 ]]; then warn "--staging is ignored: .env exists and is kept (SEPARE_ACME_CA)."; fi
  if [[ $WITH_STORAGE == 1 && ",$PROFILES," != *",storage,"* ]]; then
    warn "--with storage is ignored: .env exists and is kept. Moving to Postgres and S3: docs/self-hosting/storage.md"
  elif [[ $WITH_POSTGRES == 1 && ",$PROFILES," != *",postgres,"* && ",$PROFILES," != *",storage,"* ]]; then
    warn "--with postgres is ignored: .env exists and is kept. Moving to Postgres: docs/self-hosting/storage.md"
  fi
  if [[ -n "$ANALYTICS" ]]; then warn "--analytics is ignored: .env exists and is kept. Moving the analytics: docs/self-hosting/analytics.md"; fi
  return 0
}

gather_inputs() {
  if [[ $EXISTING == 1 ]]; then return 0; fi
  local asking=0
  [[ $INTERACTIVE == 1 && $DRY_RUN == 0 ]] && asking=1
  if [[ $LOCAL == 1 ]]; then
    if [[ $asking == 1 ]]; then wizard_local; wizard_storage; fi
    MODE="local"
    PROFILES="$(data_profile)"
    return 0
  fi
  DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%/}"
  if [[ $BEHIND_PROXY == 1 ]]; then
    # The web server needs a name to serve: no IP mode here.
    if [[ -z "$DOMAIN" && $INTERACTIVE == 1 && $DRY_RUN == 0 ]]; then
      printf '\n%s\n' "Domain for the CMS, such as cms.example.com (its DNS points at this server; your web server will serve it)." >/dev/tty
      while :; do
        ask "Domain:" DOMAIN
        DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%/}"
        [[ -n "$DOMAIN" ]] && valid_domain "$DOMAIN" && break
        printf '  Not a domain name: %s\n' "${DOMAIN:-(empty)}" >/dev/tty
      done
    fi
    [[ -n "$DOMAIN" ]] || usage_error "--behind-proxy needs --domain <name>: the web server of this server serves Separe under that name."
    valid_domain "$DOMAIN" || usage_error "Not a domain name: $DOMAIN (use the bare name, such as cms.example.com)."
    refuse_proxy_conflicts
    MODE="behind-proxy"
    if [[ $asking == 1 ]]; then wizard_storage; fi
    PROFILES="$(data_profile)"
    return 0
  fi
  if [[ -z "$DOMAIN" && $asking == 1 && $WIZARD_WHERE != ip ]]; then
    if [[ $WIZARD_WHERE == domain ]]; then
      printf '\n%s\n' "Domain for the CMS, such as cms.example.com (its DNS must point at this server)." >/dev/tty
      while :; do
        ask "Domain:" DOMAIN
        DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%/}"
        [[ -n "$DOMAIN" ]] && valid_domain "$DOMAIN" && break
        printf '  Not a domain name: %s\n' "${DOMAIN:-(empty)}" >/dev/tty
      done
    else
      printf '\n%s\n%s\n' "Domain for the CMS, such as cms.example.com (its DNS must point at this server)." \
        "Press Enter to start without one: the Studio opens at https://<this server's IP> and you add the domain later." >/dev/tty
      while :; do
        ask "Domain (optional):" DOMAIN
        DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%/}"
        [[ -z "$DOMAIN" ]] || valid_domain "$DOMAIN" && break
        printf '  Not a domain name: %s\n' "$DOMAIN" >/dev/tty
      done
    fi
    if [[ -n "$DOMAIN" && -z "$EMAIL" ]]; then
      while :; do
        ask "Email for certificate notices (optional, Enter to skip):" EMAIL
        [[ -z "$EMAIL" ]] || valid_email "$EMAIL" && break
        printf '  Not an email address: %s\n' "$EMAIL" >/dev/tty
      done
    fi
  fi
  if [[ -n "$DOMAIN" ]]; then
    valid_domain "$DOMAIN" || usage_error "Not a domain name: $DOMAIN (use the bare name, such as cms.example.com)."
    MODE="domain"
  else
    MODE="ip"
  fi
  if [[ -n "$EMAIL" ]] && ! valid_email "$EMAIL"; then usage_error "Not an email address: $EMAIL"; fi
  if [[ $asking == 1 ]]; then wizard_storage; fi
  PROFILES="tls"
  [[ -n "$(data_profile)" ]] && PROFILES="tls,$(data_profile)"
  return 0
}

# ---------------------------------------------------------------- preflight

# version_ge <a> <b>: true when the dotted version a is b or newer (a suffix such as -rc1 is ignored). Plain bash: sort -V
# is missing on older BSD and BusyBox systems.
version_ge() {
  local a="$1" b="$2" x y
  while [[ -n "$a" || -n "$b" ]]; do
    x="${a%%.*}"; y="${b%%.*}"
    x="${x%%[!0-9]*}"; y="${y%%[!0-9]*}"
    x=$((10#${x:-0})); y=$((10#${y:-0}))
    if (( x > y )); then return 0; fi
    if (( x < y )); then return 1; fi
    if [[ "$a" == *.* ]]; then a="${a#*.}"; else a=""; fi
    if [[ "$b" == *.* ]]; then b="${b#*.}"; else b=""; fi
  done
  return 0
}

# The tools the installer needs besides bash: minimal images (openSUSE, Amazon Linux) come without tar and gzip.
missing_tools() {
  local t missing=""
  for t in curl tar gzip awk sed grep; do command -v "$t" >/dev/null 2>&1 || missing="$missing $t"; done
  printf '%s' "${missing# }"
}
tools_hint() { # tools_hint <tools>: the package command for this system
  case "${OS_ID:-}" in
    ubuntu | debian | raspbian) printf 'apt-get install -y %s' "$1" ;;
    fedora | rhel | centos | rocky | almalinux | amzn | ol) printf 'dnf install -y %s' "$1" ;;
    opensuse* | sles) printf 'zypper install -y %s' "$1" ;;
    alpine) printf 'apk add %s' "$1" ;;
    arch | manjaro) printf 'pacman -S %s' "$1" ;;
    *) printf 'install %s with the package manager of this system' "$1" ;;
  esac
}
check_tools() {
  local missing; missing="$(missing_tools)"
  [[ -n "$missing" ]] || return 0
  fail_check "Missing on this $MACHINE: $missing." "$(tools_hint "$missing"), then run the installer again."
}

check_arch() {
  local arch; arch="$(uname -m)"
  case "$arch" in
    x86_64 | amd64 | aarch64 | arm64) ok "architecture $arch" ;;
    *) fail_check "Unsupported architecture: $arch." "Separe's image builds on amd64 and arm64." ;;
  esac
}

# The distribution: Docker is installed on Ubuntu 22.04+ and Debian 12+; any other Linux needs a working Docker
# Engine already (check_docker), and macOS or another kernel is no server.
check_os() {
  local version
  OS_ID="$(env_get ID "$OS_RELEASE")"
  version="$(env_get VERSION_ID "$OS_RELEASE")"
  OS_NAME="$(env_get PRETTY_NAME "$OS_RELEASE")"; OS_NAME="${OS_NAME:-${OS_ID:-Linux without $OS_RELEASE}}"
  CAN_INSTALL_DOCKER=0
  if [[ $KERNEL != Linux ]]; then
    fail_check "A server install runs on Linux (found: $PLATFORM)." \
      "On this computer, run the installer without --server, --domain, --ip and --behind-proxy: Separe then runs on http://localhost ($GUIDE_URL#on-your-computer)."
    return 0
  fi
  case "$OS_ID" in
    ubuntu) if version_ge "${version:-0}" "22.04"; then ok "$OS_NAME"; CAN_INSTALL_DOCKER=1; else fail_check "$OS_NAME is too old." "Use Ubuntu 22.04 or newer."; fi ;;
    debian) if version_ge "${version:-0}" "12"; then ok "$OS_NAME"; CAN_INSTALL_DOCKER=1; else fail_check "$OS_NAME is too old." "Use Debian 12 or newer."; fi ;;
    *) ok "$OS_NAME (the installer uses the Docker installed here; it installs Docker on Ubuntu and Debian only)" ;;
  esac
}

preflight() {
  if [[ $LOCAL == 1 ]]; then preflight_local; return 0; fi
  section "Checking the server"
  if [[ $IS_ROOT == 0 ]]; then
    fail_check "Run the installer as root." "On a server: curl -fsSL https://separe.dev/install.sh | sudo bash. On your own computer: add --local (no root needed)."
  else
    ok "running as root"
  fi
  check_os
  check_arch
  check_tools

  local mem_mb="" swap_mb=""
  if [[ -r /proc/meminfo ]]; then
    mem_mb=$(( $(awk '/^MemTotal:/ {print $2}' /proc/meminfo) / 1024 ))
    swap_mb=$(( $(awk '/^SwapTotal:/ {print $2}' /proc/meminfo) / 1024 ))
    if (( mem_mb < MIN_MEMORY_MB )); then
      fail_check "Not enough memory: ${mem_mb} MB." "Separe needs a server with at least 1 GB (2 GB or more recommended)."
    elif (( mem_mb < SWAP_BELOW_MB && swap_mb == 0 )); then
      NEED_SWAP=1; ok "${mem_mb} MB memory (a 2 GB swap file is added for the image build)"
    else
      ok "${mem_mb} MB memory, ${swap_mb} MB swap"
    fi
  else
    warn "memory: unknown (no /proc/meminfo)"
  fi

  local disk_dir="/var/lib" free_gb
  [[ -d "$disk_dir" ]] || disk_dir="/"
  free_gb=$(( $(df -Pk "$disk_dir" | awk 'NR == 2 {print $4}') / 1024 / 1024 ))
  if (( free_gb < MIN_DISK_GB )); then
    fail_check "Not enough free disk: ${free_gb} GB on $disk_dir." "The image build needs at least ${MIN_DISK_GB} GB (10 GB or more recommended)."
  else
    ok "${free_gb} GB free disk"
  fi

  if [[ $BEHIND_PROXY == 1 ]]; then check_proxy_ports; else check_ports; fi
  check_docker
  check_old_volumes
  check_outbound
  find_public_ips
  choose_host_tls
  if [[ $EXISTING == 0 && ( $MODE == domain || $MODE == behind-proxy ) ]]; then check_dns; fi
  if [[ $DRY_RUN == 0 ]]; then return 0; fi
  if [[ $PREFLIGHT_FAILED == 1 ]]; then info "${YELLOW}A real run would stop at the checks marked stop.${RESET}"; fi
  return 0
}

# On this computer: no root, no ports 80 and 443, no swap and no public address. Docker's memory is the VM's on
# Docker Desktop, OrbStack and Colima, so it comes from docker info.
preflight_local() {
  section "Checking this computer"
  local why="--local"
  if [[ $EXISTING == 1 ]]; then why="an install on this computer in $INSTALL_DIR"
  elif [[ $LOCAL_ARG == 0 && ( -z "$LOCAL_REASON" || "$LOCAL_REASON" == "$PLATFORM" ) ]]; then why="for a server install, run the installer on the server"
  elif [[ $LOCAL_ARG == 0 ]]; then why="$LOCAL_REASON; for a server install, run the installer on the server with sudo"; fi
  ok "$PLATFORM: Separe runs on this computer ($why)"
  if [[ $IS_ROOT == 1 && -n "${SUDO_USER:-}" ]]; then
    fail_check "Run the installer without sudo on this computer." "curl -fsSL https://separe.dev/install.sh | bash (Separe then runs as $SUDO_USER, in their home folder)"
  fi
  check_arch
  check_tools
  check_docker
  if [[ $DOCKER_STATE == ok ]]; then
    local bytes mem_mb
    bytes="$(docker info --format '{{.MemTotal}}' 2>/dev/null || true)"
    if [[ "$bytes" =~ ^[0-9]+$ ]]; then
      mem_mb=$((bytes / 1024 / 1024))
      if (( mem_mb < MIN_MEMORY_MB )); then
        fail_check "Docker has only ${mem_mb} MB of memory." "The image build needs about 2 GB. Give Docker more (Docker Desktop: Settings › Resources)."
      elif (( mem_mb < 1900 )); then
        warn "Docker has ${mem_mb} MB of memory; the image build needs about 2 GB. If it fails, give Docker more (Docker Desktop: Settings › Resources)."
      else
        ok "Docker has ${mem_mb} MB of memory"
      fi
    fi
  fi
  local disk_dir="$INSTALL_DIR" free_gb
  while [[ ! -d "$disk_dir" && "$disk_dir" != / ]]; do disk_dir="$(dirname "$disk_dir")"; done
  free_gb=$(( $(df -Pk "$disk_dir" | awk 'NR == 2 {print $4}') / 1024 / 1024 ))
  if (( free_gb < MIN_DISK_GB )); then
    fail_check "Not enough free disk: ${free_gb} GB on $disk_dir." "The image build needs at least ${MIN_DISK_GB} GB (10 GB or more recommended)."
  else
    ok "${free_gb} GB free disk"
  fi
  pick_port
  check_old_volumes
  check_outbound
  if [[ $DRY_RUN == 1 && $PREFLIGHT_FAILED == 1 ]]; then info "${YELLOW}A real run would stop at the checks marked stop.${RESET}"; fi
  return 0
}

check_ports() {
  if ! command -v ss >/dev/null 2>&1; then warn "ports 80 and 443: not checked (no ss)"; return 0; fi
  if [[ $EXISTING == 1 ]] && command -v docker >/dev/null 2>&1 && [[ -n "$(cd "$INSTALL_DIR" && docker compose ps -q caddy 2>/dev/null)" ]]; then
    ok "ports 80 and 443 (used by this Separe's Caddy)"
    return 0
  fi
  local port busy=""
  for port in 80 443; do
    local who
    who="$(ss -Hltnp "sport = :$port" 2>/dev/null | sed -n 's/.*users:((\"\([^\"]*\)\".*/\1/p' | sort -u | paste -sd, - || true)"
    if [[ -n "$(ss -Hltn "sport = :$port" 2>/dev/null)" ]]; then busy="$busy port $port (${who:-unknown process})"; fi
  done
  if [[ -n "$busy" ]]; then
    fail_check "In use:$busy." "Caddy needs ports 80 and 443. When that is your web server, install behind it: --behind-proxy --domain <name> ($GUIDE_URL#on-a-server-that-already-runs-a-web-server). Otherwise stop it (for example: systemctl disable --now nginx apache2)."
  else
    ok "ports 80 and 443 are free"
  fi
}

# port_holder <port>: the programs listening on the TCP port ("" when free). ss on Linux; lsof elsewhere (macOS); and
# where neither names a program (lsof shows only this user's), a connection to 127.0.0.1 tells whether it is taken.
port_holder() {
  local who=""
  if command -v ss >/dev/null 2>&1; then
    [[ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]] || return 0
    who="$(ss -Hltnp "sport = :$1" 2>/dev/null | sed -n 's/.*users:((\"\([^\"]*\)\".*/\1/p' | sort -u | paste -sd, - || true)"
    printf '%s' "${who:-unknown process}"
    return 0
  fi
  if command -v lsof >/dev/null 2>&1; then
    who="$(lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | awk 'NR > 1 {print $1}' | sort -u | paste -sd, - || true)"
  fi
  if [[ -z "$who" ]] && port_answers "$1"; then who="unknown process"; fi
  printf '%s' "$who"
}
port_answers() { (exec 5<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

free_port_from() { # free_port_from <port>: the first free port of the next hundred; fails when all are taken
  local p="$1"
  while [[ -n "$(port_holder "$p")" ]]; do
    p=$((p + 1))
    if (( p > $1 + 99 )); then return 1; fi
  done
  printf '%s' "$p"
}

# --behind-proxy: ports 80 and 443 belong to the web server of this server (only reported); Separe takes a free port on
# loopback (pick_port).
check_proxy_ports() {
  local p who
  for p in 80 443; do
    who="$(port_holder "$p")"
    [[ -z "$who" ]] || WEB_SERVER="${WEB_SERVER:-$who}"
  done
  if [[ -n "$WEB_SERVER" ]]; then ok "ports 80 and 443: $WEB_SERVER (your web server; the installer leaves it as it is)"
  else warn "Nothing listens on ports 80 and 443: --behind-proxy expects a web server on this server. Without one, install without --behind-proxy and Separe brings Caddy."; fi
  pick_port
}

# Separe's port on 127.0.0.1 (--behind-proxy and this computer): --port, or 4400 and up. An upgrade keeps the port of .env.
pick_port() {
  local p who fix="Stop that program, or change SEPARE_HOST_PORT in .env and the port in your web server's block for Separe."
  [[ $LOCAL == 0 ]] || fix="Stop that program, or change SEPARE_HOST_PORT in .env, run the installer again, and set the new address in the Studio (Server admin › Site address)."
  if [[ $EXISTING == 1 ]]; then
    who="$(port_holder "$HOST_PORT")"
    if [[ -z "$who" ]]; then ok "port $HOST_PORT on 127.0.0.1 is free (SEPARE_HOST_PORT in .env)"
    elif [[ $DOCKER_STATE == ok ]] && [[ -n "$(cd "$INSTALL_DIR" && docker compose ps -q separe 2>/dev/null)" ]]; then ok "port $HOST_PORT on 127.0.0.1 (used by this Separe)"
    else fail_check "Port $HOST_PORT (SEPARE_HOST_PORT in $INSTALL_DIR/.env) is in use by $who." "$fix"; fi
    return 0
  fi
  if [[ -n "$PORT_ARG" ]]; then
    who="$(port_holder "$PORT_ARG")"
    HOST_PORT="$PORT_ARG"
    if [[ -n "$who" ]]; then fail_check "Port $PORT_ARG (--port) is in use by $who." "Choose another one, or leave out --port: the installer then takes 4400 or the next free port."
    else ok "Separe listens on 127.0.0.1:$HOST_PORT (--port)"; fi
    return 0
  fi
  if ! p="$(free_port_from 4400)"; then fail_check "Ports 4400 to 4499 are all in use." "Pass a free one with --port <number>."; return 0; fi
  HOST_PORT="$p"
  if [[ $p == 4400 ]]; then ok "Separe listens on 127.0.0.1:4400"
  elif [[ $p == 4401 ]]; then ok "Separe listens on 127.0.0.1:4401 (4400 is in use)"
  else ok "Separe listens on 127.0.0.1:$p (4400 to $((p - 1)) are in use)"; fi
}

# Docker Engine 28+ with Compose 2.24+. A server on Ubuntu or Debian gets it installed; anywhere else (other
# distributions, this computer) it must be there and running, and the message says how to get it, or the npm path.
check_docker() {
  NEED_DOCKER=1
  case "$DOCKER_STATE" in
    missing)
      if [[ $LOCAL == 0 && $CAN_INSTALL_DOCKER == 1 ]]; then ok "Docker: not installed yet (it will be installed)"; return 0; fi
      # An Ubuntu or Debian release that is too old: check_os already said so, and a newer one gets Docker installed.
      if [[ $LOCAL == 0 && ( "${OS_ID:-}" == ubuntu || "${OS_ID:-}" == debian ) ]]; then info "Docker: not installed (installed once the system is new enough)"; return 0; fi
      if [[ $LOCAL == 1 ]]; then fail_check "Docker is not installed on this computer." "$(docker_install_hint) $(npm_hint)"
      else fail_check "Docker is not installed, and the installer installs it on Ubuntu and Debian only (found: ${OS_NAME:-$PLATFORM})." "$(docker_install_hint) $(npm_hint)"; fi
      return 0 ;;
    podman)
      fail_check "The docker command here is Podman, not Docker Engine." "Separe's Compose setup needs Docker Engine $MIN_DOCKER or newer. $(docker_install_hint)"
      return 0 ;;
    down)
      fail_check "Docker is installed but its daemon does not answer." "$(docker_start_hint)"
      return 0 ;;
  esac
  local engine="$DOCKER_ENGINE" compose
  compose="$(docker compose version --short 2>/dev/null || true)"
  compose="${compose#v}"
  if ! version_ge "$engine" "$MIN_DOCKER"; then
    # Docker Engine before 28 publishes ports bound to 127.0.0.1 to the local network as well.
    local fix="Remove it and run the installer again, which installs the current Docker Engine: https://docs.docker.com/engine/install/$OS_ID/#uninstall-old-versions"
    if [[ $LOCAL == 1 ]]; then fix="Update Docker (Docker Desktop, OrbStack, Colima or Docker Engine) to one with Docker Engine $MIN_DOCKER or newer, then run the installer again."
    elif [[ $CAN_INSTALL_DOCKER == 0 ]]; then fix="Remove it and $(docker_install_hint | sed 's/^Install/install/')"; fi
    fail_check "Docker Engine $engine is too old (needs $MIN_DOCKER or newer: older versions expose loopback-only ports to the network)." "$fix"
    return 0
  fi
  if [[ -z "$compose" ]] || ! version_ge "$compose" "$MIN_COMPOSE"; then
    local fix="Install the docker-compose-plugin package from Docker's apt repository."
    [[ $LOCAL == 0 && $CAN_INSTALL_DOCKER == 1 ]] || fix="Install Docker's Compose plugin: https://docs.docker.com/compose/install/"
    fail_check "Docker Compose ${compose:-is missing} (needs $MIN_COMPOSE or newer)." "$fix"
    return 0
  fi
  NEED_DOCKER=0
  ok "Docker $engine with Compose $compose${DOCKER_OS:+ ($DOCKER_OS)}"
  if [[ $LOCAL == 0 ]] && grep -qi selinux <<<"$(docker info --format '{{.SecurityOptions}}' 2>/dev/null || true)" && [[ ",$PROFILES," == *",tls,"* ]]; then
    warn "Docker runs with SELinux labels: if Caddy cannot read deploy/Caddyfile, relabel it as $GUIDE_URL#selinux shows."
  fi
}

# Volumes of an earlier install (kept by --uninstall) belong to its .env and secret key: a new install must not take
# them over, and a rollback must never delete them. Caddy's volumes (certificates) are fine to reuse.
check_old_volumes() {
  [[ $NEED_DOCKER == 0 ]] || return 0
  VOLUMES_BEFORE="$(compose_project_ids volumes | paste -sd' ' -)"
  [[ $EXISTING == 0 ]] || return 0
  local v data=""
  for v in $VOLUMES_BEFORE; do
    case "$v" in *caddy-data | *caddy-config) ;; *) data="$data $v" ;; esac
  done
  [[ -z "$data" ]] && return 0
  fail_check "Docker volumes of an earlier Separe install exist:$data." \
    "Reinstall it with its .env (put it back in $INSTALL_DIR and run the installer again), or delete them with --purge. A second install next to it needs its own COMPOSE_PROJECT_NAME (now: $PROJECT)."
}

reach() { # reach <url>: any HTTP answer within 8 seconds
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 8 "$1" 2>/dev/null || true)"
  [[ -n "$code" && "$code" != "000" ]]
}

check_outbound() {
  if [[ $DRY_RUN == 1 ]]; then info "outbound HTTPS: $([[ $BEHIND_PROXY == 1 || $LOCAL == 1 ]] && echo "GitHub and the Docker registry" || echo "GitHub, the Docker registry and Let's Encrypt") are checked when it runs"; return 0; fi
  local failed=""
  if [[ -z "$SOURCE" ]]; then reach "$(url_origin "$RELEASE_REPO")" || failed="$failed $(url_host "$RELEASE_REPO")"; fi
  reach "https://registry-1.docker.io/v2/" || failed="$failed registry-1.docker.io"
  if [[ $NEED_DOCKER == 1 && $CAN_INSTALL_DOCKER == 1 ]]; then reach "https://download.docker.com" || failed="$failed download.docker.com"; fi
  if [[ -n "$failed" ]]; then
    fail_check "This $MACHINE cannot reach${failed} over HTTPS." "Allow outbound HTTPS (port 443) in the firewall or proxy, and check DNS (/etc/resolv.conf)."
    return 0
  fi
  local ca="https://acme-v02.api.letsencrypt.org/directory"
  [[ $STAGING_CA == 1 ]] && ca="$LE_STAGING"
  local what="the Docker registry and Let's Encrypt"
  [[ -n "$SOURCE" ]] || what="$(url_host "$RELEASE_REPO"), $what"
  if [[ $BEHIND_PROXY == 1 || $LOCAL == 1 ]]; then # no certificates of Separe's own
    what="the Docker registry"; [[ -n "$SOURCE" ]] || what="$(url_host "$RELEASE_REPO") and $what"
    ok "outbound HTTPS: $what"; return 0
  fi
  if reach "$ca"; then ok "outbound HTTPS: $what"
  else warn "Let's Encrypt ($ca) is not reachable: certificates will wait until it is."; fi
}

global_ip6() { # global_ip6: this server's first public IPv6 address (no ULA, no temporary), if any
  command -v ip >/dev/null 2>&1 || return 0
  ip -6 addr show scope global 2>/dev/null | awk '/inet6/ && !/temporary|deprecated|tentative/ {sub(/\/.*/, "", $2); print $2}' | grep -viE '^f[cd]' | head -n 1 || true
}

find_public_ips() {
  if [[ -n "$IP_ARG" ]]; then PUBLIC_IP4="$IP_ARG"
  elif [[ $DRY_RUN == 0 ]]; then PUBLIC_IP4="$(curl -fsS4 --max-time 5 https://checkip.amazonaws.com 2>/dev/null | tr -d '[:space:]' || true)"; fi
  valid_ip4 "${PUBLIC_IP4:-x}" || PUBLIC_IP4=""
  PUBLIC_IP6="$(global_ip6)"
  if [[ $EXISTING == 1 ]]; then return 0; fi
  if [[ $MODE == ip ]]; then
    if [[ $DRY_RUN == 1 ]]; then
      info "public IP address: found when it runs (--ip sets it)"
    elif [[ -z "$PUBLIC_IP4" ]]; then
      fail_check "Could not find this server's public IPv4 address." "Pass it with --ip <address>, or install with --domain."
    else
      ok "public IP address $PUBLIC_IP4${PUBLIC_IP6:+ and $PUBLIC_IP6}"
    fi
  fi
  SERVER_IPS="${PUBLIC_IP4:-}${PUBLIC_IP6:+ [$PUBLIC_IP6]}"
  SERVER_IPS="${SERVER_IPS# }"
}

local_ip4() { # local_ip4 <address>: true when the IPv4 address is on one of this server's interfaces (not behind NAT)
  command -v ip >/dev/null 2>&1 || return 1
  grep -qxF "$1" <<<"$(ip -4 addr show scope global 2>/dev/null | awk '/inet / {sub(/\/.*/, "", $2); print $2}')"
}

# TES-397: behind Docker's NAT Caddy sees the container's address, so a browser on https://[<ipv6>]/ (no SNI for an
# IP address) gets the IPv4 certificate. With Caddy on the host's network (docker-compose.host-tls.yml) each address
# gets its own. Used for a new install without a domain when the server has a public IPv6 address and its IPv4 address
# on an interface: Caddy then picks the certificate by the address a client connected to, and behind a 1:1 NAT (AWS,
# GCP) that is a private address, where only default_sni works. Linux with Docker Engine only: never macOS, Docker
# Desktop or WSL, where the host's network is a VM's.
choose_host_tls() {
  local why=""
  if [[ $EXISTING == 1 ]]; then
    if [[ $HOST_TLS == 1 ]]; then ok "Caddy on the host's network ($HOST_TLS_FILE in COMPOSE_FILE)"
    elif [[ -n "$EXISTING_IP_CERT" && -n "$PUBLIC_IP6" && "$(uname -s 2>/dev/null || true)" == Linux ]]; then
      info "IPv6 $PUBLIC_IP6 shares the IPv4 certificate. To give it its own: $REPO_URL/blob/main/docs/self-hosting/deployment.md#ipv6-ip-certificates-host-networking"
    fi
    return 0
  fi
  HOST_TLS=0
  [[ $MODE == ip && -n "$PUBLIC_IP6" ]] || return 0
  if [[ "$(uname -s 2>/dev/null || true)" != Linux ]]; then why="host networking needs Linux"
  elif grep -qi microsoft <<<"$(uname -r 2>/dev/null)"; then why="WSL: the host's network is a VM's"
  elif [[ $NEED_DOCKER == 0 ]] && grep -qi 'docker desktop' <<<"$(docker info --format '{{.OperatingSystem}}' 2>/dev/null)"; then why="Docker Desktop: the host's network is a VM's"
  elif [[ $NEED_DOCKER == 0 ]] && { grep -q rootless <<<"$(docker info --format '{{.SecurityOptions}}' 2>/dev/null)" || [[ "${DOCKER_HOST:-}" == *"/run/user/"* ]]; }; then why="rootless Docker: its host network is a user namespace's, and ports below 1024 need more than NET_BIND_SERVICE"
  elif [[ -n "$PUBLIC_IP4" ]] && ! local_ip4 "$PUBLIC_IP4"; then why="$PUBLIC_IP4 is behind NAT, not on an interface of this server"
  elif firewalld_running; then why="firewalld is on, and Caddy on the host's network would need ports 80 and 443 opened in it"
  fi
  if [[ -n "$why" ]]; then
    info "IPv6 $PUBLIC_IP6 shares the IPv4 certificate ($why)"
    return 0
  fi
  HOST_TLS=1
  ok "IPv6 $PUBLIC_IP6 gets its own IP certificate: Caddy on the host's network ($HOST_TLS_FILE)"
}

# ---------------------------------------------------------------- reachability (with a domain)
# DNS first, then a token round-trip on port 80 through the domain. The cause of a failure is named: no A record, an
# A record for another server, a stale AAAA record, the Cloudflare proxy, a firewall, or another web server. A round-trip
# from the server itself can miss a cloud firewall when the public address sits on the server's own interface; the
# certificate step after the start catches that and names it.

resolve_a() { getent ahostsv4 "$1" 2>/dev/null | awk '{print $1}' | sort -u || true; }
resolve_aaaa() { getent ahostsv6 "$1" 2>/dev/null | awk '{print $1}' | grep -v '^::ffff:' | sort -u || true; }

set_reach() { REACH_CAUSE="$1"; REACH_HINT="$2"; }

check_dns() {
  REACH_CAUSE="" REACH_HINT=""
  if [[ $SKIP_DNS == 1 ]]; then info "DNS: not checked (--skip-dns-check)"; return 0; fi
  if ! command -v getent >/dev/null 2>&1; then info "DNS: not checked (no getent on this system; the reachability checks still run)"; return 0; fi
  local a aaaa
  a="$(resolve_a "$DOMAIN")"; aaaa="$(resolve_aaaa "$DOMAIN")"
  if [[ -z "$a" && -z "$aaaa" ]]; then
    set_reach no_dns "Add an A record for $DOMAIN pointing at ${PUBLIC_IP4:-$IP_UNKNOWN}."
  elif [[ -n "$PUBLIC_IP4" && -n "$a" ]] && ! grep -qxF "$PUBLIC_IP4" <<<"$a"; then
    if cloudflare_headers "$DOMAIN" && [[ $BEHIND_PROXY == 1 ]]; then set_reach cloudflare "$DOMAIN is behind the Cloudflare proxy (orange cloud), so it reaches this server through Cloudflare. That works when your web server's certificate is one Cloudflare accepts; the check through your web server after the start tells."
    elif cloudflare_headers "$DOMAIN"; then set_reach cloudflare "$DOMAIN is behind the Cloudflare proxy (orange cloud). Set the record to \"DNS only\" until the certificate is issued."
    else set_reach wrong_a "$DOMAIN points at $(paste -sd, - <<<"$a"), not at this server ($PUBLIC_IP4). Fix the A record."; fi
  elif [[ -n "$aaaa" ]] && ! grep -qxF "${PUBLIC_IP6:-none}" <<<"$aaaa"; then
    set_reach stale_aaaa "$DOMAIN has an AAAA record ($(paste -sd, - <<<"$aaaa")) that is not this server${PUBLIC_IP6:+ ($PUBLIC_IP6)}. Let's Encrypt tries IPv6 first: remove the AAAA record or point it here."
  fi
  if [[ -z "$REACH_CAUSE" ]]; then ok "DNS: $DOMAIN points at this server ($(printf '%s\n%s\n' "$a" "$aaaa" | grep . | paste -sd, -))"; return 0; fi
  if [[ $DRY_RUN == 1 ]]; then
    printf '  %swarn%s  DNS: %s\n        %s\n' "$YELLOW" "$RESET" "$REACH_CAUSE" "$REACH_HINT"
    info "A real run asks to continue with HTTPS pending, or waits (--wait), or stops (--require-https)."
  else
    warn "DNS: $REACH_HINT"
  fi
}

cloudflare_headers() { grep -qiE '^(cf-ray|server: cloudflare)' <<<"$(curl -sI --max-time 6 "http://$1/" 2>/dev/null)"; }

# A temporary responder on port 80 (the Caddy image, `caddy respond`) serves a token; curl fetches it through the domain.
round_trip() {
  local token body code rc family ok4=0
  token="$(random_hex 12)"
  docker rm -f separe-reach >/dev/null 2>&1 || true
  if ! docker run -d --rm --name separe-reach -p 80:80 "$CADDY_IMAGE" caddy respond --listen :80 --body "$token" >>"$LOG_FILE" 2>&1; then
    warn "Could not start the temporary check on port 80 (see $LOG_FILE); skipping the round-trip."
    return 0
  fi
  sleep 2
  for family in 4 6; do
    [[ $family == 6 && ( -z "$(resolve_aaaa "$DOMAIN")" || -z "$PUBLIC_IP6" ) ]] && continue
    rc=0
    body="$(curl -"$family" -sS --max-time 8 -o - -w '\n%{http_code}' "http://$DOMAIN/.well-known/separe-check/$token" 2>>"$LOG_FILE")" || rc=$?
    code="${body##*$'\n'}"; body="${body%$'\n'*}"
    to_log "  round-trip IPv$family: curl exit $rc, HTTP $code"
    if [[ $rc == 0 && "$body" == "$token" ]]; then [[ $family == 4 ]] && ok4=1; continue; fi
    if [[ $family == 6 ]]; then
      set_reach stale_aaaa "Port 80 over IPv6 did not answer at $DOMAIN. Let's Encrypt tries IPv6 first: remove the AAAA record, or allow IPv6 on ports 80 and 443 in the firewall."
    elif cloudflare_headers "$DOMAIN"; then
      set_reach cloudflare "$DOMAIN is behind the Cloudflare proxy (orange cloud). Set the record to \"DNS only\" until the certificate is issued."
    elif [[ $rc == 28 ]]; then
      set_reach firewall "Port 80 of $DOMAIN did not answer. Open ports 80 and 443 (TCP) in the provider's cloud firewall."
    elif [[ $rc == 7 ]]; then
      set_reach refused "Nothing answered on port 80 of $DOMAIN: it probably points at another server."
    elif [[ $rc == 6 ]]; then
      set_reach no_dns "$DOMAIN does not resolve from this server yet."
    else
      set_reach other_server "Another web server answered on $DOMAIN (HTTP $code): the A record points at another server."
    fi
    break
  done
  docker rm -f separe-reach >/dev/null 2>&1 || true
  [[ $ok4 == 1 && -z "$REACH_CAUSE" ]]
}

check_reachability() {
  [[ $EXISTING == 0 && $MODE == domain && $SKIP_DNS == 0 ]] || return 0
  step "Checking that $DOMAIN reaches this server"
  if [[ $DRY_RUN == 1 ]]; then
    would "serve a one-time token on port 80 and fetch http://$DOMAIN/.well-known/separe-check/<token> over IPv4 (and IPv6 with an AAAA record)"
    step_done; return 0
  fi
  run "Pulling $CADDY_IMAGE" docker pull -q "$CADDY_IMAGE"
  local until=$((SECONDS + WAIT_MINUTES * 60)) choice
  while :; do
    check_dns >/dev/null 2>&1 || true
    if [[ -z "$REACH_CAUSE" ]] && round_trip; then ok "token round-trip: http://$DOMAIN reaches this server"; break; fi
    warn "$REACH_CAUSE: $REACH_HINT"
    if [[ $INTERACTIVE == 1 ]]; then
      printf '\n  %s\n  %s\n  %s\n' "c  Continue: install now with HTTPS pending (Caddy gets the certificate once DNS is right)" \
        "w  Wait: check again every 15 seconds (Ctrl-C to stop)" "q  Quit (nothing was changed except Docker)" >/dev/tty
      ask "Choose [c/w/q]:" choice c
      case "$choice" in
        w | W) wait_for_reach; [[ -z "$REACH_CAUSE" ]] && break ;;
        q | Q) die "Stopped. Fix DNS and run the installer again." "$REACH_HINT" ;;
        *) break ;;
      esac
    elif (( SECONDS < until )); then
      info "Checking again in 15 seconds (--wait $WAIT_MINUTES)."; sleep 15; continue
    else
      if [[ $REQUIRE_HTTPS == 1 ]]; then die "$DOMAIN does not reach this server ($REACH_CAUSE)." "$REACH_HINT"; fi
      break
    fi
  done
  if [[ -n "$REACH_CAUSE" ]]; then
    HTTPS_STATE="pending"; HTTPS_CAUSE="$REACH_CAUSE"; HTTPS_HINT="$REACH_HINT"
    info "Continuing: HTTPS stays pending until DNS is right; the first visit after that gets the certificate."
  fi
  step_done
}

wait_for_reach() {
  while :; do
    sleep 15
    check_dns >/dev/null 2>&1 || true
    if [[ -z "$REACH_CAUSE" ]] && round_trip; then ok "token round-trip: http://$DOMAIN reaches this server"; return 0; fi
    info "${DIM}still: $REACH_CAUSE${RESET}"
  done
}

# ---------------------------------------------------------------- the public source
# Without --source the release comes from GitHub. Before the launch the repository is private (GitHub answers 404 to
# anonymous requests) or has no release yet: the script then stops here, before the root check and before it writes
# or installs anything, so the one command is honest from the day separe.dev serves it.

url_origin() { local rest="${1#*://}"; printf '%s://%s' "${1%%://*}" "${rest%%/*}"; }
url_host() { local rest="${1#*://}"; printf '%s' "${rest%%/*}"; }

http_probe() { # http_probe <url>: "<status> <redirect target>" without following redirects; "000 " when unreachable
  curl -sS -o /dev/null --max-time 15 -w '%{http_code} %{redirect_url}' "$1" 2>/dev/null || true
}

not_public() { # not_public <what is missing>
  die "Separe is not public yet. See $SITE" \
    "$1 Nothing was changed on this $MACHINE. To try the installer now, pass a source tarball or directory: --source <path>."
}

check_public_source() {
  [[ -z "$SOURCE" && $DRY_RUN == 0 && $ACTION == install ]] || return 0
  [[ "$RELEASE_REPO" =~ ^https?://[^/]+/[^/]+/[^/]+$ ]] || usage_error "SEPARE_INSTALL_REPO must be a repository URL such as https://github.com/<owner>/<repo> (got: $RELEASE_REPO)."
  local probe code target
  probe="$(http_probe "$RELEASE_REPO")"; code="${probe%% *}"
  case "$code" in
    200) ;;
    404) not_public "$RELEASE_REPO is not a public repository yet, so there is no release to download." ;;
    000 | "") die "This $MACHINE cannot reach $(url_host "$RELEASE_REPO") over HTTPS." "Allow outbound HTTPS (port 443) in the firewall or proxy, and check DNS (/etc/resolv.conf)." ;;
    *) die "$(url_host "$RELEASE_REPO") answered HTTP $code for $RELEASE_REPO." "Try again in a minute, or install from a source tarball with --source <path>." ;;
  esac
  if [[ -n "$VERSION" ]]; then
    probe="$(http_probe "$RELEASE_REPO/releases/tag/$VERSION")"; code="${probe%% *}"
    [[ "$code" == 200 ]] || die "There is no release $VERSION at $RELEASE_REPO/releases (HTTP $code)." "Leave out --version for the latest release, or pick one from $RELEASE_REPO/releases."
    return 0
  fi
  # /releases/latest redirects to /releases/tag/<tag>, or to /releases while there is no release.
  probe="$(http_probe "$RELEASE_REPO/releases/latest")"; code="${probe%% *}"; target="${probe#* }"
  if [[ "$code" == 30[12378] && "$target" == */releases/tag/* ]]; then LATEST_TAG="${target##*/}"; return 0; fi
  if [[ "$code" == 404 || "$code" == 30[12378] ]]; then not_public "$RELEASE_REPO has no release yet."; fi
  die "Could not find the latest release at $RELEASE_REPO/releases (HTTP $code)." "Check the network, or pin one with --version vX.Y.Z."
}

# ---------------------------------------------------------------- plan

resolve_target() {
  if [[ -n "$SOURCE" ]]; then
    if [[ -d "$SOURCE" ]]; then
      TARGET_VERSION="v$(source_version "$SOURCE")"
    else
      if ! command -v tar >/dev/null 2>&1 || ! command -v gzip >/dev/null 2>&1; then
        die "Reading $SOURCE needs tar and gzip." "$(tools_hint "tar gzip"), then run the installer again."
      fi
      # The root package.json: the one with the fewest slashes (git archive has none, GitHub's tarball one folder).
      local manifest
      manifest="$(tar -tzf "$SOURCE" 2>/dev/null | awk -F/ '$NF == "package.json" {print NF, $0}' | sort -n | head -n 1 | cut -d' ' -f2- || true)"
      TARGET_VERSION="v"
      if [[ -n "$manifest" ]]; then
        TARGET_VERSION="v$(tar -xzOf "$SOURCE" "$manifest" 2>/dev/null | sed -n 's/^  "version": "\([^"]*\)".*/\1/p' | head -n 1 || true)"
      fi
    fi
    [[ "$TARGET_VERSION" != "v" ]] || die "$SOURCE is not a Separe source tree or tarball (no package.json version)."
    return 0
  fi
  if [[ -n "$VERSION" ]]; then TARGET_VERSION="$VERSION"; return 0; fi
  if [[ $DRY_RUN == 1 ]]; then
    TARGET_VERSION="latest"
    # TES-775: an upgrade's dry run looks the latest release up (read-only), so at the version that runs already its plan
    # skips the backup and the image tag as the real run does. Unreachable, it stays "the latest release" (and hedges).
    if [[ $EXISTING == 1 ]]; then
      local probe code target
      probe="$(http_probe "$RELEASE_REPO/releases/latest")"; code="${probe%% *}"; target="${probe#* }"
      if [[ "$code" == 30[12378] && "$target" =~ /releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+)$ ]]; then TARGET_VERSION="${BASH_REMATCH[1]}"; fi
    fi
    return 0
  fi
  TARGET_VERSION="$LATEST_TAG" # looked up by check_public_source
  [[ "$TARGET_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Could not find the latest release at $RELEASE_REPO/releases." "Check the network, or pin one with --version vX.Y.Z."
}

check_upgrade_direction() {
  [[ $EXISTING == 1 && "$TARGET_VERSION" != "latest" ]] || return 0
  local target="${TARGET_VERSION#v}" v
  for v in "$CURRENT_VERSION" "$RUNNING_BEFORE"; do
    [[ -n "$v" ]] || continue
    if [[ "$target" != "$v" ]] && version_ge "$v" "$target"; then
      die "$INSTALL_DIR runs v$v, which is newer than $TARGET_VERSION." \
        "Database migrations cannot be undone, so the installer does not downgrade. To go back, restore a backup: $REPO_URL/blob/main/docs/self-hosting/deployment.md#upgrading-and-rolling-back"
    fi
  done
}

# TES-745: the version the container of this install runs, read from its /healthz on 127.0.0.1 (read-only, also in a
# dry run). After a documented rollback the previous image runs while the folder already holds the new release: the
# folder alone said "same version" and skipped the backup before the new version migrated the rolled-back database.
detect_running() {
  [[ $EXISTING == 1 && $NEED_DOCKER == 0 ]] || return 0
  local container body
  container="$( (cd "$INSTALL_DIR" && docker compose ps -aq separe 2>/dev/null) | head -n 1 || true)"
  [[ -n "$container" ]] || return 0
  CONTAINER_FOUND=1
  body="$(curl -fsS --max-time 5 "http://127.0.0.1:$HOST_PORT/healthz" 2>/dev/null || true)"
  RUNNING_BEFORE="$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' <<<"$body" | head -n 1)"
  if [[ -z "$RUNNING_BEFORE" ]]; then
    info "Separe does not answer on 127.0.0.1:$HOST_PORT, so the version it runs is unknown: the upgrade backs up first"
  elif [[ -n "$CURRENT_VERSION" && "$RUNNING_BEFORE" != "$CURRENT_VERSION" ]]; then
    info "Separe v$RUNNING_BEFORE runs, and the folder holds v$CURRENT_VERSION (a rollback): the version that runs decides"
  fi
  return 0
}

# What the upgrade starts from (the running version, else the folder's) and whether it changes the version: then the
# image is kept as <image>:previous and the data is backed up. A container whose version cannot be read counts as one.
resolve_from() {
  FROM_VERSION="${RUNNING_BEFORE:-$CURRENT_VERSION}"
  UPGRADING=0
  [[ $EXISTING == 1 ]] || return 0
  if [[ $CONTAINER_FOUND == 1 && -z "$RUNNING_BEFORE" ]] || [[ "${TARGET_VERSION#v}" != "$FROM_VERSION" ]]; then UPGRADING=1; fi
  return 0
}

site_url_for_plan() {
  if [[ $EXISTING == 1 ]]; then printf '%s' "${ENV_URL:-its current address}"
  elif [[ $MODE == local ]]; then printf 'http://localhost:%s' "$HOST_PORT"
  elif [[ $MODE == domain || $MODE == behind-proxy ]]; then printf 'https://%s' "$DOMAIN"
  else printf 'https://%s' "${PUBLIC_IP4:-<$IP_UNKNOWN>}"; fi
}

print_plan() {
  local target="$TARGET_VERSION"
  [[ "$target" == "latest" ]] && target="the latest release (looked up when it runs)"
  section "Plan"
  if [[ $EXISTING == 1 ]]; then
    local from="${FROM_VERSION:+v}${FROM_VERSION:-an unknown version}"
    if [[ -n "$RUNNING_BEFORE" && -n "$CURRENT_VERSION" && "$RUNNING_BEFORE" != "$CURRENT_VERSION" ]]; then from="v$RUNNING_BEFORE (running; the folder holds v$CURRENT_VERSION)"
    elif [[ $CONTAINER_FOUND == 1 && -z "$RUNNING_BEFORE" ]]; then from="$from (the folder's; the running version is unknown)"; fi
    info "Upgrade the Separe in $INSTALL_DIR from $from to $target ($(site_url_for_plan))"
    if [[ $BEHIND_PROXY == 1 ]]; then info "Behind the web server of this server (--behind-proxy, kept from .env): Separe on 127.0.0.1:$HOST_PORT, no Caddy"; fi
    if [[ $LOCAL == 1 ]]; then info "On this computer (kept from .env): Separe on http://localhost:$HOST_PORT, no Caddy, no HTTPS"; fi
  elif [[ $LOCAL == 1 ]]; then
    info "Install Separe $target in $INSTALL_DIR on this computer: $(site_url_for_plan)"
    info "No Caddy, no HTTPS and no root: Separe listens on 127.0.0.1:$HOST_PORT only"
  else
    info "Install Separe $target in $INSTALL_DIR for $(site_url_for_plan)"
    if [[ $MODE == ip ]]; then info "No domain: the IP address gets a Let's Encrypt IP certificate; add the domain later in the Studio"; fi
    if [[ $BEHIND_PROXY == 1 ]]; then
      info "Behind the web server of this server (--behind-proxy): no Caddy of Separe's own; Separe on 127.0.0.1:$HOST_PORT"
      info "The web server, its configuration and the firewall stay as they are: you add the printed block for $DOMAIN"
    fi
  fi
  state_plan_line
  # A dry run shows the details step by step below.
  [[ $DRY_RUN == 1 ]] && return 0
  [[ $NEED_SWAP == 1 ]] && info "- Add a 2 GB swap file at /swapfile (the image build needs the memory)"
  if [[ $NEED_DOCKER == 1 ]]; then info "- Install Docker Engine and the Compose plugin from Docker's apt repository"; else info "- Use the installed Docker${DOCKER_OS:+ ($DOCKER_OS)}"; fi
  if [[ $FIREWALL == 1 ]]; then
    case "$(firewall_tool)" in
      ufw | apt) info "- Enable ufw: allow SSH, 80 and 443 only" ;;
      firewalld) info "- Firewall: firewalld stays as it is; the installer prints the commands that allow SSH, 80 and 443" ;;
      *) info "- Firewall: no ufw here, nothing is changed; the installer says what to allow" ;;
    esac
  fi
  [[ $EXISTING == 0 && $MODE == domain && $SKIP_DNS == 0 ]] && info "- Check that $DOMAIN reaches this server (a token round-trip on port 80)"
  if [[ -n "$SOURCE" ]]; then info "- Take the source from $SOURCE"
  elif ! git_usable && [[ $LOCAL == 1 || $CAN_INSTALL_DOCKER == 0 ]]; then info "- Download the release tarball from $RELEASE_REPO (no git here)"
  else info "- Clone the release tag from $RELEASE_REPO"; fi
  if [[ $EXISTING == 1 ]]; then
    info "- Keep .env and docker-compose.override.yml, replace the rest of $INSTALL_DIR"
    if [[ $UPGRADING == 1 ]]; then info "- Back up the databases with a server backup archive, or the data volume to $BACKUP_DIR"
    else info "- No backup: v$FROM_VERSION runs already"; fi
  else
    if [[ $BEHIND_PROXY == 1 || $LOCAL == 1 ]]; then info "- Write $INSTALL_DIR/.env with a generated secret key (SEPARE_HOST_PORT=$HOST_PORT, ${PROFILES:+COMPOSE_PROFILES=$PROFILES, }no Caddy)"
    else info "- Write $INSTALL_DIR/.env with a generated secret key (COMPOSE_PROFILES=$PROFILES)"; fi
    if [[ $HOST_TLS == 1 ]]; then info "- Run Caddy on the host's network ($HOST_TLS_FILE): the IPv6 address gets its own certificate"; fi
  fi
  info "- Build the image while the current version keeps running, then start it: docker compose up -d"
  if [[ $BEHIND_PROXY == 1 ]]; then
    info "- Wait for /healthz on 127.0.0.1:$HOST_PORT"
    [[ $EXISTING == 0 ]] && info "- Print a Caddy and an nginx block for $DOMAIN (proxying to 127.0.0.1:$HOST_PORT); you add one to your web server"
    if [[ $EXISTING == 1 ]]; then info "- Check the site address through your web server: /healthz over HTTPS and a token round-trip"
    else info "- Check $(site_url_for_plan)/healthz through your web server, and a token round-trip"; fi
  elif [[ $LOCAL == 1 ]]; then
    info "- Wait for /healthz on 127.0.0.1:$HOST_PORT"
  else
    info "- Wait for /healthz and the HTTPS certificate"
  fi
}

# ---------------------------------------------------------------- steps

add_swap() {
  step "Adding a 2 GB swap file"
  if [[ $DRY_RUN == 1 ]]; then would "create /swapfile (2 GB), enable it and add it to /etc/fstab"; step_done; return 0; fi
  if [[ -e /swapfile ]]; then warn "/swapfile exists but is not active; leaving it alone"; step_done; return 0; fi
  run "Creating the swap file" bash -c 'fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048'
  run "Enabling swap" bash -c 'chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile'
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  ok "swap on"
  step_done
}

apt_get() { apt-get -o DPkg::Lock::Timeout=600 -y -q "$@"; }

install_docker() {
  step "Installing Docker"
  if [[ $NEED_DOCKER == 0 ]]; then ok "already installed"; step_done; return 0; fi
  local codename
  codename="$(env_get UBUNTU_CODENAME "$OS_RELEASE")"; codename="${codename:-$(env_get VERSION_CODENAME "$OS_RELEASE")}"
  if [[ $DRY_RUN == 1 ]]; then
    would "add https://download.docker.com/linux/$OS_ID ($codename) to apt and install docker-ce, docker-compose-plugin"
    step_done; return 0
  fi
  run "apt-get update" apt_get update
  run "Installing ca-certificates and curl" apt_get install ca-certificates curl
  if ! curl -fsSI "https://download.docker.com/linux/$OS_ID/dists/$codename/Release" >/dev/null 2>&1; then
    die "Docker's apt repository has no packages for $OS_ID $codename yet." "Install Docker Engine 28+ yourself (https://docs.docker.com/engine/install/) and run the installer again."
  fi
  install -m 0755 -d /etc/apt/keyrings
  run "Downloading Docker's signing key" curl -fsSL "https://download.docker.com/linux/$OS_ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$OS_ID $codename stable" \
    >/etc/apt/sources.list.d/docker.list
  run "apt-get update" apt_get update
  run_long "Installing Docker" apt_get install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  run "Starting Docker" systemctl enable --now docker
  ok "Docker $(docker version --format '{{.Server.Version}}') with Compose $(docker compose version --short)"
  step_done
}

firewalld_running() { command -v firewall-cmd >/dev/null 2>&1 && [[ "$(firewall-cmd --state 2>/dev/null || true)" == running ]]; }

# The firewall --firewall turns on: ufw where it is installed or apt can install it. With firewalld (Fedora, RHEL and
# the like) or neither, the installer changes nothing and says what to open.
firewall_tool() {
  if command -v ufw >/dev/null 2>&1; then echo ufw
  elif command -v apt-get >/dev/null 2>&1; then echo apt
  elif firewalld_running; then echo firewalld
  else echo none; fi
}

enable_firewall() {
  step "Enabling the firewall"
  local ports="22" p tool
  if command -v ss >/dev/null 2>&1; then
    for p in $(ss -Hltnp 2>/dev/null | awk '/"sshd"/ {n = split($4, a, ":"); print a[n]}' | sort -u); do
      [[ " $ports " == *" $p "* ]] || ports="$ports $p"
    done
  fi
  tool="$(firewall_tool)"
  case "$tool" in
    firewalld)
      warn "firewalld is on: the installer leaves it as it is (it manages ufw only). Allow SSH, HTTP and HTTPS in it:"
      info "  sudo firewall-cmd --permanent --add-service=ssh --add-service=http --add-service=https --add-port=443/udp && sudo firewall-cmd --reload"
      step_done; return 0 ;;
    none)
      warn "No ufw on this server (and no apt to install it): --firewall changes nothing. Allow only SSH (${ports// /, }), 80/tcp, 443/tcp and 443/udp in the firewall you use."
      step_done; return 0 ;;
  esac
  if [[ $DRY_RUN == 1 ]]; then would "install ufw, allow ${ports// /, } (SSH), 80, 443 and 443/udp, enable it"; step_done; return 0; fi
  [[ $tool == ufw ]] || run "Installing ufw" apt_get install ufw
  for p in $ports; do run "Allowing SSH on $p" ufw allow "$p/tcp"; done
  run "Allowing HTTP" ufw allow 80/tcp
  run "Allowing HTTPS" ufw allow 443/tcp
  run "Allowing HTTP/3" ufw allow 443/udp
  run "Enabling ufw" ufw --force enable
  ok "ufw on: SSH (${ports// /, }), 80, 443"
  step_done
}

fetch_source() {
  step "Getting Separe $TARGET_VERSION"
  # A shallow git checkout of the release tag, so the manual upgrade steps (Server admin › Updates: git fetch --tags &&
  # git checkout v<version>) work in an installed tree too.
  local tarball_url="$RELEASE_REPO/archive/refs/tags/$TARGET_VERSION.tar.gz"
  if [[ $DRY_RUN == 1 ]]; then
    if [[ -n "$SOURCE" ]]; then would "unpack $SOURCE into $INSTALL_DIR.new"
    elif ! git_usable && [[ $LOCAL == 1 || $CAN_INSTALL_DOCKER == 0 ]]; then would "download $RELEASE_REPO/archive/refs/tags/<tag>.tar.gz of the $([[ "$TARGET_VERSION" == latest ]] && echo "latest release" || echo "release $TARGET_VERSION") into $INSTALL_DIR.new (no git here)"
    elif [[ "$TARGET_VERSION" == "latest" ]]; then would "clone the latest release tag of $RELEASE_REPO.git into $INSTALL_DIR.new"
    else would "clone $RELEASE_REPO.git at tag $TARGET_VERSION into $INSTALL_DIR.new"; fi
    step_done; return 0
  fi
  local parent; parent="$(dirname "$INSTALL_DIR")"
  mkdir -p "$parent"
  STAGING="$INSTALL_DIR.new"
  rm -rf "$STAGING"
  [[ $EXISTING == 1 ]] || CHANGED=1
  if [[ -z "$SOURCE" ]]; then
    if ! git_usable && [[ $LOCAL == 0 && $CAN_INSTALL_DOCKER == 1 ]]; then run "Installing git" apt_get install git; fi
    if git_usable; then
      run "Cloning $RELEASE_REPO at $TARGET_VERSION" git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$TARGET_VERSION" "$RELEASE_REPO.git" "$STAGING"
    else
      # No git (macOS without the command line tools, a minimal system): the release's tarball. The installer
      # upgrades that tree the same way; only the manual git steps of the deployment guide need a checkout.
      local tarball; tarball="$(mktemp "$parent/.separe-release.XXXXXX")"
      run "Downloading $tarball_url" curl -fsSL --retry 3 -o "$tarball" "$tarball_url"
      unpack_source "$tarball" "$parent"
      rm -f "$tarball"
    fi
    [[ -f "$STAGING/docker-compose.yml" && -f "$STAGING/Dockerfile" ]] || die "The release $TARGET_VERSION has no docker-compose.yml and Dockerfile."
    local cloned; cloned="v$(source_version "$STAGING")"
    [[ "$cloned" == "$TARGET_VERSION" ]] || die "The release $TARGET_VERSION says it is $cloned."
    ok "Separe $TARGET_VERSION"
    step_done; return 0
  fi
  unpack_source "$SOURCE" "$parent"
  ok "Separe $TARGET_VERSION from $SOURCE"
  step_done
}

# git that runs: on macOS /usr/bin/git is a stub that asks to install the command line tools until they are there.
git_usable() {
  local g; g="$(command -v git 2>/dev/null || true)"
  [[ -n "$g" ]] || return 1
  if [[ $KERNEL == Darwin && "$g" == /usr/bin/git ]]; then xcode-select -p >/dev/null 2>&1 || return 1; fi
  return 0
}

unpack_source() { # unpack_source <tarball or directory> <parent>: the source tree into $STAGING
  local unpack; unpack="$(mktemp -d "$2/.separe-unpack.XXXXXX")"
  if [[ -d "$1" ]]; then
    run "Copying $1" bash -c 'tar -C "$1" --exclude=./node_modules --exclude=./admin/node_modules --exclude=./e2e/node_modules --exclude=./.git --exclude=./data --exclude=./.env --exclude=./dist --exclude=./admin/dist -cf - . | tar -C "$2" -xf -' _ "$1" "$unpack"
  else
    run "Unpacking $1" tar -xzf "$1" -C "$unpack"
  fi
  # A tarball has the tree at its root (git archive) or in one folder (GitHub: separe-0.42.0/).
  local tree="$unpack" found
  if [[ ! -f "$tree/docker-compose.yml" ]]; then
    found="$(find "$unpack" -mindepth 2 -maxdepth 2 -name docker-compose.yml | head -n 1)"
    tree="${found%/docker-compose.yml}"
  fi
  [[ -n "$tree" && -f "$tree/docker-compose.yml" && -f "$tree/Dockerfile" ]] || { rm -rf "$unpack"; die "The source has no docker-compose.yml and Dockerfile."; }
  mv "$tree" "$STAGING"
  rm -rf "$unpack"
}

backup_existing() {
  [[ $EXISTING == 1 ]] || return 0
  step "Backing up"
  if [[ $UPGRADING == 0 ]]; then ok "same version (v$FROM_VERSION runs): no backup needed"; step_done; return 0; fi
  local stamp file; stamp="$(date +%Y%m%d-%H%M%S)"
  file="$BACKUP_DIR/separe-data-${FROM_VERSION:-unknown}-$stamp.tar.gz"
  if [[ $DRY_RUN == 1 ]]; then
    [[ "$TARGET_VERSION" == "latest" ]] && info "The latest release could not be looked up: if it is v$FROM_VERSION, which runs already, the real run skips this backup"
    would "make a server backup archive of the databases while separe runs (separe-server backup server create --upgrade)"
    would "if the running version cannot make that archive: stop separe and archive the data volume to $file"
    [[ ",$PROFILES," == *",storage,"* || ",$PROFILES," == *",postgres,"* ]] && would "dump Postgres to $BACKUP_DIR/separe-postgres-${FROM_VERSION:-unknown}-$stamp.sql.gz"
    step_done; return 0
  fi
  if [[ -z "$(cd "$INSTALL_DIR" && docker compose ps -aq separe 2>/dev/null)" ]]; then ok "no container yet: nothing to back up"; step_done; return 0; fi
  # TES-435: the server backup archive, made online by the running version: the databases (Postgres too), on the
  # server backup targets, encrypted when that is on, and a copy in the data volume for the rollback.
  # A running version without --upgrade: the volume archive below.
  local out=""
  ARCHIVE_BACKUP=""
  if out="$(cd "$INSTALL_DIR" && docker compose exec -T separe separe-server backup server create --upgrade --json 2>>"$LOG_FILE")"; then
    ARCHIVE_BACKUP="$(printf '%s' "$out" | sed -n 's/.*"localFile": *"\([^"]*\)".*/\1/p' | head -n 1)"
  fi
  to_log "$out"
  if [[ -n "$ARCHIVE_BACKUP" ]]; then
    ok "server backup archive of the databases: $ARCHIVE_BACKUP (in the data volume; Server admin › Backups, \"Before upgrade\")"
    step_done; return 0
  fi
  info "No server backup archive (the running version is older, or the archive failed): archiving the data volume"
  install -d -m 700 "$BACKUP_DIR"
  if [[ ",$PROFILES," == *",storage,"* || ",$PROFILES," == *",postgres,"* ]]; then
    local dump="$BACKUP_DIR/separe-postgres-${FROM_VERSION:-unknown}-$stamp.sql.gz"
    run "Dumping Postgres" bash -c 'cd "$1" && docker compose exec -T postgres pg_dump -U separe separe | gzip > "$2"' _ "$INSTALL_DIR" "$dump"
    chmod 600 "$dump"
    PG_BACKUP="$dump"
    ok "Postgres: $dump"
  fi
  run "Stopping Separe" bash -c 'cd "$1" && docker compose stop separe' _ "$INSTALL_DIR"
  run "Archiving the data volume" bash -c 'cd "$1" && docker compose run --rm --no-deps -T --entrypoint tar separe czf - -C /data . > "$2"' _ "$INSTALL_DIR" "$file"
  chmod 600 "$file"
  VOLUME_BACKUP="$file"
  ok "data volume: $file ($(du -h "$file" | cut -f1))"
  step_done
}

swap_tree() {
  [[ $DRY_RUN == 1 ]] && return 0
  if [[ -d "$INSTALL_DIR" ]]; then
    rm -rf "$INSTALL_DIR.previous"
    mv "$INSTALL_DIR" "$INSTALL_DIR.previous"
  fi
  mv "$STAGING" "$INSTALL_DIR"
  STAGING=""
}

random_secret() { if command -v openssl >/dev/null 2>&1; then openssl rand -base64 "$1"; else head -c "$1" /dev/urandom | base64; fi; }
random_hex() { if command -v openssl >/dev/null 2>&1; then openssl rand -hex "$1"; else head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; fi; }

dry_storage_lines() { # the storage lines of .env in a dry run
  if [[ $WITH_STORAGE == 1 ]]; then
    info "    SEPARE_POSTGRES_PASSWORD=<generated>, SEPARE_S3_ROOT_PASSWORD=<generated>"
    info "    SEPARE_DATABASE_URL=postgres://separe:…@postgres:5432/separe"
    info "    SEPARE_S3_URL=s3+http://separe:…@s3:9000/separe?createBucket=1"
  elif [[ $WITH_POSTGRES == 1 ]]; then
    info "    SEPARE_POSTGRES_PASSWORD=<generated>"
    info "    SEPARE_DATABASE_URL=postgres://separe:…@postgres:5432/separe"
  fi
  # Never the URL of the analytics: it has a password.
  if [[ "$ANALYTICS_URL" == main ]]; then info "    SEPARE_ANALYTICS_DATABASE_URL=main"
  elif [[ -n "$ANALYTICS_URL" ]]; then info "    SEPARE_ANALYTICS_DATABASE_URL=postgres://…"; fi
  return 0
}
dry_names_lines() { # COMPOSE_PROJECT_NAME and SEPARE_IMAGE, when the environment set other names
  if [[ "$PROJECT" != separe || "$IMAGE" != separe:local ]]; then info "    COMPOSE_PROJECT_NAME=$PROJECT"; info "    SEPARE_IMAGE=$IMAGE"; fi
  return 0
}

# TES-750: the folder of this install, for Server admin › Updates: the container cannot see the host's folders, so the
# upgrade command it shows names the folder only when .env does. A folder with a quote or a line break is left out (the
# Studio then says <your install folder>).
install_dir_ok() { [[ "$INSTALL_DIR" != *"'"* && "$INSTALL_DIR" != *$'\n'* && "$INSTALL_DIR" != *$'\r'* ]]; }
install_dir_line() { printf "SEPARE_INSTALL_DIR='%s'" "$INSTALL_DIR"; }
install_dir_comment() { printf '%s' "# The folder of this install on the host (Server admin › Updates shows it in the upgrade command; upgrades keep it current)."; }
# record_install_dir <.env>: on an upgrade, add SEPARE_INSTALL_DIR to a .env without it, or correct it when the install
# moved.
record_install_dir() {
  install_dir_ok || return 0
  env_line_set "$1" SEPARE_INSTALL_DIR "$INSTALL_DIR" "$(install_dir_line)" "$(install_dir_comment)" "Server admin › Updates shows the folder"
}

# env_line_set <.env> <key> <value> <line> <comment> [why]: add the line, with the comment above it, to a .env without
# the key, or replace the key's line when its value is not <value>. Prints what it did (a dry run: what it would do,
# with why); nothing else in the file changes, and the file keeps its owner and mode.
env_line_set() {
  local env="$1" key="$2" value="$3" line="$4" comment="$5" why="${6:-}" cur tmp
  cur="$(env_get "$key" "$env")"
  [[ "$cur" != "$value" ]] || return 0
  if [[ $DRY_RUN == 1 ]]; then
    would "$([[ -n "$cur" ]] && printf 'change' || printf 'add') $line in .env${why:+ ($why)}"
    return 0
  fi
  tmp="$(mktemp "$env.XXXXXX")"
  if grep -q "^$key=" "$env"; then
    SEPARE_LINE="$line" awk -v key="$key=" 'index($0, key) == 1 { print ENVIRON["SEPARE_LINE"]; next } { print }' "$env" >"$tmp"
  else
    { cat "$env"; [[ -z "$(tail -c 1 "$env")" ]] || echo; echo; printf '%s\n%s\n' "$comment" "$line"; } >"$tmp"
  fi
  cat "$tmp" >"$env" && rm -f "$tmp"
  ok "$([[ -n "$cur" ]] && printf 'changed' || printf 'added') $key in .env"
}

# env_line_unset <.env> <key> <comment>: remove the key's line, and the comment when it is the line above it.
env_line_unset() {
  local env="$1" key="$2" comment="$3" tmp
  [[ -f "$env" ]] && grep -q "^$key=" "$env" || return 0
  if [[ $DRY_RUN == 1 ]]; then would "remove $key from .env"; return 0; fi
  tmp="$(mktemp "$env.XXXXXX")"
  SEPARE_COMMENT="$comment" awk -v key="$key=" '
    held != "" { if (index($0, key) != 1) print held; held = "" }
    $0 == ENVIRON["SEPARE_COMMENT"] { held = $0; next }
    index($0, key) == 1 { next }
    { print }
    END { if (held != "") print held }' "$env" >"$tmp"
  cat "$tmp" >"$env" && rm -f "$tmp"
  ok "removed $key from .env"
}

# ---------------------------------------------------------------- the host command (TES-775)
# A server install gets /usr/local/bin/separe-server, the name npm installs use for the same work. Its `upgrade`
# downloads the installer of the latest release from separe.dev, checks it against the published SHA-256 and runs it
# with --dir of this install, so upgrades and rollbacks have one implementation: this script, in its newest version.
# Every other command runs in the container (docker compose exec separe separe-server …). The installer rewrites the
# file on every run and writes SEPARE_HOST_COMMAND into .env, so the server shows `sudo separe-server upgrade` in
# Server admin › Updates and doctor. It never replaces a separe-server it did not write (the npm package's), nor one
# that serves another install; such a server keeps the curl command. Not on this computer: no root, and npm's
# separe-server is common there.

host_command_comment() { printf '%s' "# The command on the host that upgrades and runs commands for this install (sudo $HOST_COMMAND_NAME upgrade); Server admin › Updates shows it. The installer keeps it current."; }

host_command_owner() { # host_command_owner <file>: the install folder a host command of the installer serves ("" for another file)
  [[ -f "$1" ]] && grep -qxF "$HOST_COMMAND_MARKER" "$1" 2>/dev/null || return 0
  sed -n "s/^SEPARE_DIR='\(.*\)'\$/\1/p" "$1" | head -n 1
}

# host_command_check: HOST_COMMAND_STATE=install when the host command can be (re)written for this install, else skip
# with the reason in HOST_COMMAND_WHY. Looks at the file and at every separe-server on root's PATH: one there that is not
# the installer's would be shadowed (sudo's PATH has /usr/local/bin first).
host_command_check() {
  HOST_COMMAND_STATE="skip" HOST_COMMAND_WHY=""
  [[ $LOCAL == 0 ]] || return 0
  if ! install_dir_ok; then HOST_COMMAND_WHY="the install folder has a quote or a line break"; return 0; fi
  local f owner
  while IFS= read -r f; do
    [[ -n "$f" && -e "$f" ]] || continue
    owner="$(host_command_owner "$f")"
    if [[ -z "$owner" ]]; then
      HOST_COMMAND_WHY="$f is another program (such as the npm package @separecms/server), and the installer leaves it as it is"
      return 0
    fi
    if [[ "$owner" != "$INSTALL_DIR" && -f "$owner/.env" ]]; then HOST_COMMAND_WHY="$f serves the install in $owner"; return 0; fi
  done < <({ printf '%s\n' "$HOST_COMMAND_FILE"; type -aP "$HOST_COMMAND_NAME" 2>/dev/null || true; } | awk '!seen[$0]++')
  HOST_COMMAND_STATE="install"
}

# install_host_command <.env>: write the host command and mark the .env (SEPARE_HOST_COMMAND), or, when it cannot be
# written, say why and remove the mark. A server install only.
install_host_command() {
  local env="$1" tmp
  [[ $LOCAL == 0 ]] || return 0
  host_command_check
  if [[ $HOST_COMMAND_STATE != install ]]; then
    info "No host command $HOST_COMMAND_NAME: $HOST_COMMAND_WHY. Upgrade with: $(upgrade_command)"
    env_line_unset "$env" SEPARE_HOST_COMMAND "$(host_command_comment)"
    return 0
  fi
  if [[ $DRY_RUN == 1 ]]; then
    would "write the host command $HOST_COMMAND_FILE (mode 755): sudo $HOST_COMMAND_NAME upgrade runs this installer for $INSTALL_DIR, and every other command runs in the container"
  else
    [[ -e "$HOST_COMMAND_FILE" ]] || HOST_COMMAND_CREATED=1
    mkdir -p "$(dirname "$HOST_COMMAND_FILE")"
    tmp="$(mktemp "$HOST_COMMAND_FILE.XXXXXX")"
    host_command_script >"$tmp"
    chmod 755 "$tmp"
    mv -f "$tmp" "$HOST_COMMAND_FILE"
    ok "host command $HOST_COMMAND_FILE: sudo $HOST_COMMAND_NAME upgrade, sudo $HOST_COMMAND_NAME doctor"
  fi
  env_line_set "$env" SEPARE_HOST_COMMAND "$HOST_COMMAND_NAME" "SEPARE_HOST_COMMAND=$HOST_COMMAND_NAME" "$(host_command_comment)" "Server admin › Updates shows sudo $HOST_COMMAND_NAME upgrade"
}

remove_host_command() { # --uninstall and --purge, and a failed new install: the host command of this install goes
  [[ -n "$INSTALL_DIR" && "$(host_command_owner "$HOST_COMMAND_FILE")" == "$INSTALL_DIR" ]] || return 0
  if [[ $DRY_RUN == 1 ]]; then would "remove the host command $HOST_COMMAND_FILE"; return 0; fi
  rm -f "$HOST_COMMAND_FILE"
  ok "removed the host command $HOST_COMMAND_FILE"
}

# ---------------------------------------------------------------- the updater (TES-775, step 2)
# --with updater adds the opt-in updater to a Docker server install: the updater service of docker-compose.yml (the
# updater profile), the only part with rights over Docker and the host. Server admin › Updates then offers "Update to
# x.y.z": the server asks the updater over a Unix socket, with the shared secret SEPARE_UPDATER_SECRET (generated here,
# in .env), and the updater runs `separe-server upgrade` (this installer) in a helper container on the host. An install
# with the updater keeps it on every upgrade (the profile in .env). It needs the host command. docs/self-hosting/updater.md
updater_comment() { printf '%s' "# The opt-in updater (--with updater): the shared secret of the server and the updater. docs/self-hosting/updater.md"; }
setup_updater() {
  local env="$1" profiles list
  profiles="$(env_get COMPOSE_PROFILES "$env")"
  [[ -f "$env" ]] || profiles="$PROFILES" # a dry run of a new install: .env is not written yet
  if [[ ",$profiles," != *",updater,"* && $WITH_UPDATER == 0 ]]; then return 0; fi
  if [[ $LOCAL == 1 ]]; then warn "--with updater is ignored: the updater is for server installs. Upgrade this computer's install with: $(upgrade_command)"; return 0; fi
  if [[ $HOST_COMMAND_STATE != install ]]; then
    warn "No updater: it runs the host command $HOST_COMMAND_NAME, and this install has none ($HOST_COMMAND_WHY). Upgrade with: $(upgrade_command)"
    return 0
  fi
  list="$profiles"
  [[ ",$list," == *",updater,"* ]] || list="${list:+$list,}updater"
  if [[ "$list" != "$profiles" ]]; then
    env_line_set "$env" COMPOSE_PROFILES "$list" "COMPOSE_PROFILES=$list" "# The services of these profiles in every docker compose command." "the updater service"
  fi
  PROFILES="$list"
  if [[ -z "$(env_get SEPARE_UPDATER_SECRET "$env")" ]]; then
    if [[ $DRY_RUN == 1 ]]; then would "add SEPARE_UPDATER_SECRET=<generated> in .env (the shared secret of the server and the updater)"
    else env_line_set "$env" SEPARE_UPDATER_SECRET "x" "SEPARE_UPDATER_SECRET=$(random_hex 32)" "$(updater_comment)"; fi
  fi
  if [[ $DRY_RUN == 1 ]]; then would "start the updater service (root, with the Docker socket): Server admin › Updates offers Update to x.y.z"
  else ok "updater: Server admin › Updates offers Update to x.y.z (docs/self-hosting/updater.md)"; fi
}

# installer_command [option...]: the command that runs the installer for this install with the options, for the end
# screen and the messages: the host command when this install has it, else the curl line (with --dir when the folder is
# not the one the installer finds by itself). Server admin › Updates builds the same in src/updates/install.ts.
installer_command() {
  local args="$*"
  if [[ -n "$INSTALL_DIR" && "$(host_command_owner "$HOST_COMMAND_FILE")" == "$INSTALL_DIR" ]]; then
    printf 'sudo %s upgrade%s' "$HOST_COMMAND_NAME" "${args:+ $args}"; return 0
  fi
  [[ "$INSTALL_DIR" == "$([[ $LOCAL == 1 ]] && local_dir || printf '%s' "$SERVER_DIR")" ]] || args="${args:+$args }--dir $INSTALL_DIR"
  printf 'curl -fsSL %s | %sbash%s' "$INSTALLER_URL" "$([[ $LOCAL == 1 ]] || printf 'sudo ')" "${args:+ -s -- $args}"
}
upgrade_command() { installer_command; }
rollback_command() { installer_command --rollback; }

# The host command itself: bash, root's, mode 755. It holds the install folder and the installer's address, nothing
# secret. SEPARE_INSTALL_REPO (a fork or a mirror) carries over to its upgrades.
host_command_script() {
  local repo=""
  if [[ "$RELEASE_REPO" != "$REPO_URL" && "$RELEASE_REPO" != *"'"* ]]; then repo="export SEPARE_INSTALL_REPO='$RELEASE_REPO'"; fi
  cat <<EOF
#!/usr/bin/env bash
# $HOST_COMMAND_NAME: the host command of the Separe install in $INSTALL_DIR.
$HOST_COMMAND_MARKER
# Written by the Separe installer, which rewrites it on every run; --uninstall and --purge remove it. Do not edit.
#   sudo $HOST_COMMAND_NAME upgrade [--version vX.Y.Z] [--with updater] [--dry-run] [--rollback] [--yes] [--json]
#       runs the installer of the latest release (checked against its SHA-256) for this install
#   sudo $HOST_COMMAND_NAME <command> [options]
#       runs the command in the container: docker compose exec separe separe-server <command> [options]
# Guide: $GUIDE_URL#the-host-command
set -euo pipefail
SEPARE_DIR='$INSTALL_DIR'
INSTALLER_URL='$INSTALLER_URL'
${repo}
EOF
  cat <<'EOF'
NAME="${0##*/}"

fail() { # fail <message> [hint] [exit code]
  printf '%s: %s\n' "$NAME" "$1" >&2
  if [[ -n "${2:-}" ]]; then printf '  %s\n' "$2" >&2; fi
  exit "${3:-1}"
}

upgrade_help() {
  cat <<HELP
Upgrade the Separe install in $SEPARE_DIR with the installer of the latest release.

  sudo $NAME upgrade [--version vX.Y.Z] [--with updater] [--dry-run] [--yes] [--json] [--build-timeout <minutes>]
  sudo $NAME upgrade --rollback [--dry-run] [--yes] [--json]

  --version <vX.Y.Z>  upgrade to this release instead of the latest (--to <vX.Y.Z> works too)
  --dry-run           print the checks and the plan; change nothing
  --rollback          undo the last upgrade: restore its backup and start the previous image
  --with updater      add the updater: Server admin › Updates then offers Update to x.y.z (docs/self-hosting/updater.md)
  --installer-sha256 <hex>  run only the installer with this SHA-256 (the updater passes the one it checked)
  -y, --yes           ask nothing (needed for --rollback without a terminal)
  --json              print the installer's result as JSON on stdout

The installer backs up the data first and keeps the previous image. Every other command runs in the container:
sudo $NAME doctor, sudo $NAME backup server list, sudo $NAME --help (the commands of separe-server).
HELP
}

sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | awk '{print $1}'; }

upgrade() {
  local args=() dry=0 value given="$*" pinned=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --version | --to | --build-timeout | --with)
        [[ $# -ge 2 && "$2" != --* ]] || fail "$1 needs a value." "sudo $NAME upgrade --help lists the options." 2
        value="$1"; [[ "$value" != --to ]] || value="--version"
        args+=("$value" "$2"); shift ;;
      --version=* | --to=*) args+=(--version "${1#*=}") ;;
      --build-timeout=* | --with=*) args+=("$1") ;;
      --installer-sha256)
        [[ $# -ge 2 && "$2" =~ ^[0-9a-f]{64}$ ]] || fail "--installer-sha256 needs the installer's SHA-256 (64 hex characters)." "sudo $NAME upgrade --help lists the options." 2
        pinned="$2"; shift ;;
      --rollback | --json) args+=("$1") ;;
      --dry-run) dry=1; args+=("$1") ;;
      -y | --yes) args+=(--yes) ;;
      -h | --help) upgrade_help; exit 0 ;;
      *) fail "Unknown option for upgrade: $1" "sudo $NAME upgrade --help lists the options." 2 ;;
    esac
    shift
  done
  if [[ $dry == 0 && "$(id -u)" != 0 ]]; then fail "Upgrading needs root." "sudo $NAME upgrade${given:+ $given}"; fi
  command -v curl >/dev/null 2>&1 || fail "curl is missing." "Install it with the package manager of this server."
  local tmp sum want rc=0
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL --retry 3 -o "$tmp/install.sh" "$INSTALLER_URL" || fail "Could not download $INSTALLER_URL." "Check the network (outbound HTTPS) and run it again."
  curl -fsSL --retry 3 -o "$tmp/install.sh.sha256" "$INSTALLER_URL.sha256" || fail "Could not download $INSTALLER_URL.sha256." "Check the network (outbound HTTPS) and run it again."
  sum="$(sha256_of "$tmp/install.sh")"; want="$(awk 'NR == 1 {print $1}' "$tmp/install.sh.sha256")"
  [[ -n "$sum" && "$sum" == "$want" ]] || fail "The installer does not match its published SHA-256 (got $sum, expected ${want:-none})." "Run it again in a minute: separe.dev may be publishing a release. Nothing was changed."
  # The updater pins the installer it checked against the release's tag: a different one (a release published since) stops here.
  [[ -z "$pinned" || "$sum" == "$pinned" ]] || fail "The installer is not the one the updater checked (got $sum, expected $pinned)." "A release was published meanwhile: check again in Server admin › Updates. Nothing was changed."
  bash "$tmp/install.sh" --dir "$SEPARE_DIR" ${args[@]+"${args[@]}"} || rc=$?
  exit "$rc"
}

if [[ "${1:-}" == upgrade ]]; then shift; upgrade "$@"; fi
cd "$SEPARE_DIR" 2>/dev/null || fail "No Separe install in $SEPARE_DIR." "Install it again with the installer: curl -fsSL $INSTALLER_URL | sudo bash -s -- --dir $SEPARE_DIR"
[[ -r .env ]] || fail "$SEPARE_DIR/.env cannot be read: run it with sudo." "sudo $NAME $*"
case "${1:-}" in "" | -h | --help | help) printf 'Host command of the Separe install in %s: sudo %s upgrade --help shows how to upgrade.\nThe commands of separe-server in the container:\n\n' "$SEPARE_DIR" "$NAME" ;; esac
# A terminal gets one in the container too (questions, colours); a pipe or a cron job gets none (-T), so the output and
# the exit code pass through unchanged.
tty=()
[[ -t 0 && -t 1 ]] || tty=(-T)
exec docker compose exec ${tty[@]+"${tty[@]}"} separe separe-server "$@"
EOF
}

prepare_env() {
  local env="$INSTALL_DIR/.env" f
  if [[ $EXISTING == 1 ]]; then
    step "Keeping .env"
    if [[ $DRY_RUN == 1 ]]; then
      would "keep $env and docker-compose.override.yml (if any)"; record_install_dir "$env"; install_host_command "$env"; setup_updater "$env"
      step_done; return 0
    fi
    # Your files carried into the new tree; everything else in $INSTALL_DIR comes from the release.
    for f in .env docker-compose.override.yml docker-compose.override.yaml compose.override.yml compose.override.yaml; do
      if [[ -e "$INSTALL_DIR/$f" ]]; then cp -p "$INSTALL_DIR/$f" "$STAGING/$f" && ok "kept $f"; fi
    done
    if [[ -f "$STAGING/.env" ]]; then record_install_dir "$STAGING/.env"; install_host_command "$STAGING/.env"; setup_updater "$STAGING/.env"; fi
    step_done; return 0
  fi
  step "Writing .env"
  if [[ $DRY_RUN == 1 ]]; then
    would "write $env (mode 600):"
    if [[ $LOCAL == 1 ]]; then
      info "    $LOCAL_MARKER   (the mode, for upgrades, --uninstall and --purge)"
      info "    SEPARE_HOST_PORT=$HOST_PORT"
      info "    SEPARE_INSTALLER=local   (Server admin › Updates shows the upgrade command of this install)"
      if install_dir_ok; then info "    $(install_dir_line)   (the folder, for that command)"; fi
      dry_names_lines
      info "    SEPARE_SECRET_KEY=<generated>"
      if [[ -n "$PROFILES" ]]; then info "    COMPOSE_PROFILES=$PROFILES   (no tls: no Caddy)"; else info "    (no COMPOSE_PROFILES: no Caddy)"; fi
      info "    SEPARE_TRUSTED_PROXIES=   (empty: no proxy in front of Separe)"
      dry_storage_lines
      info "    (no SEPARE_PUBLIC_URL: the site address is a setting the Studio can change)"
      step_done; return 0
    fi
    info "    SEPARE_SERVER_IPS=\"<this server's IPv4> [<IPv6>]\""
    if install_dir_ok; then info "    $(install_dir_line)   (the folder, for the upgrade command in Server admin › Updates)"; fi
    if [[ $BEHIND_PROXY == 1 ]]; then
      info "    $PROXY_MARKER   (the mode, for upgrades, --uninstall and --purge)"
      info "    SEPARE_HOST_PORT=$HOST_PORT"
      dry_names_lines
      info "    SEPARE_SECRET_KEY=<generated>"
      if [[ -n "$PROFILES" ]]; then info "    COMPOSE_PROFILES=$PROFILES   (no tls: no Caddy)"; else info "    (no COMPOSE_PROFILES: no Caddy)"; fi
      info "    SEPARE_TRUSTED_PROXIES=$PROXY_TRUST"
      dry_storage_lines
      info "    (no SEPARE_PUBLIC_URL: the site address is a setting the Studio can change)"
      install_host_command "$env"; setup_updater "$env"
      step_done; return 0
    fi
    if [[ $HOST_TLS == 1 ]]; then
      info "    SEPARE_IP_CERTIFICATE=\"${PUBLIC_IP4:-<the IPv4 address>}, [$PUBLIC_IP6]\""
      info "    COMPOSE_FILE=docker-compose.yml:$HOST_TLS_FILE"
    elif [[ $MODE == ip ]]; then info "    SEPARE_IP_CERTIFICATE=${PUBLIC_IP4:-<the IPv4 address>}"; fi
    [[ -n "$EMAIL" ]] && info "    SEPARE_ACME_EMAIL=$EMAIL"
    [[ $STAGING_CA == 1 ]] && info "    SEPARE_ACME_CA=$LE_STAGING"
    dry_names_lines
    info "    SEPARE_SECRET_KEY=<generated>"
    info "    COMPOSE_PROFILES=$PROFILES"
    dry_storage_lines
    info "    (no SEPARE_PUBLIC_URL: the site address is a setting the Studio can change)"
    install_host_command "$env"; setup_updater "$env"
    step_done; return 0
  fi
  [[ ! -e "$env" ]] || die "$env appeared while the installer ran; not overwriting it."
  local pg s3 staged="$STAGING/.env"
  (
    umask 077
    {
      echo "# Written by the Separe installer on $(date -u +%Y-%m-%d). All settings: docs/reference/configuration.md"
      echo "# The installer never overwrites this file (an upgrade only keeps SEPARE_INSTALL_DIR and SEPARE_HOST_COMMAND"
      echo "# current); edit it and run:"
      echo "# docker compose up -d"
      echo "# The site address is a setting: change it in the Studio (Server admin › Site address) or with"
      echo "# docker compose exec separe separe-server instance address set <domain>. SEPARE_PUBLIC_URL here would pin it."
      echo
      if [[ -n "$SERVER_IPS" ]]; then
        echo "# This server's public addresses (the site address checks compare DNS records with them)."
        echo "SEPARE_SERVER_IPS=\"$SERVER_IPS\""
      fi
      if install_dir_ok; then [[ -z "$SERVER_IPS" ]] || echo; install_dir_comment; echo; install_dir_line; echo; fi
      if [[ $BEHIND_PROXY == 1 ]]; then
        echo
        echo "# Installed with --behind-proxy: Separe runs no Caddy of its own. The web server of this server holds ports"
        echo "# 80 and 443 and the certificate, and passes the site address to Separe on 127.0.0.1:$HOST_PORT."
        echo "# Upgrades, --uninstall and --purge read the next line: keep it. docs/self-hosting/install-script.md"
        echo "$PROXY_MARKER"
        echo "SEPARE_HOST_PORT=$HOST_PORT"
      fi
      if [[ $LOCAL == 1 ]]; then
        echo "# Installed on this computer (--local): Separe on http://localhost:$HOST_PORT, without Caddy or HTTPS."
        echo "# Upgrades, --uninstall and --purge read the next line: keep it. docs/self-hosting/install-script.md"
        echo "$LOCAL_MARKER"
        echo "SEPARE_HOST_PORT=$HOST_PORT"
        echo "SEPARE_INSTALLER=local"
      fi
      if [[ "$PROJECT" != separe || "$IMAGE" != separe:local ]]; then
        echo
        echo "# The Compose project and the image of this install (another install on this machine uses other names)."
        echo "COMPOSE_PROJECT_NAME=$PROJECT"
        echo "SEPARE_IMAGE=$IMAGE"
      fi
      if [[ $HOST_TLS == 1 ]]; then
        echo "# No domain yet: Caddy gets a Let's Encrypt IP certificate for each address (https://<ip>/admin/ works)."
        echo "# Remove the line once the site has a domain, if the IP addresses should not answer HTTPS any more."
        echo "SEPARE_IP_CERTIFICATE=\"$PUBLIC_IP4, [$PUBLIC_IP6]\""
        echo "# Caddy on the host's network, so the IPv6 address gets its own certificate (Linux only):"
        echo "# docs/self-hosting/deployment.md#ipv6-ip-certificates-host-networking. With COMPOSE_FILE set, Compose reads"
        echo "# docker-compose.override.yml only when it is in this list too."
        echo "COMPOSE_FILE=docker-compose.yml:$HOST_TLS_FILE"
      elif [[ $MODE == ip ]]; then
        echo "# No domain yet: Caddy gets a Let's Encrypt IP certificate for this address (https://<ip>/admin/ works)."
        echo "# Remove the line once the site has a domain, if the IP address should not answer HTTPS any more."
        echo "SEPARE_IP_CERTIFICATE=$PUBLIC_IP4"
      fi
      if [[ -n "$EMAIL" ]]; then echo "SEPARE_ACME_EMAIL=$EMAIL"; fi
      if [[ $STAGING_CA == 1 && $BEHIND_PROXY == 0 ]]; then # behind a proxy: its certificate, not ours
        echo "# Let's Encrypt staging: test certificates that browsers do not trust. Remove for real certificates."
        echo "SEPARE_ACME_CA=$LE_STAGING"
      fi
      echo
      echo "# Encrypts stored credentials and 2FA secrets and signs URLs. Keep a copy in your password manager:"
      echo "# restoring a backup on another server needs it. Never change it on a running instance."
      echo "SEPARE_SECRET_KEY=$(random_secret 32)"
      echo
      if [[ $LOCAL == 1 ]]; then
        if [[ -n "$PROFILES" ]]; then echo "# The services of these profiles in every docker compose command (no tls: no Caddy)."; echo "COMPOSE_PROFILES=$PROFILES"; echo; fi
        echo "# No proxy in front of Separe on this computer: trust no X-Forwarded-* headers."
        echo "SEPARE_TRUSTED_PROXIES="
      elif [[ $BEHIND_PROXY == 1 ]]; then
        if [[ -n "$PROFILES" ]]; then echo "# The services of these profiles in every docker compose command (no tls: no Caddy)."; echo "COMPOSE_PROFILES=$PROFILES"; echo; fi
        echo "# Your web server connects to 127.0.0.1:$HOST_PORT; Docker hands that connection to Separe from the Compose"
        echo "# network's gateway, a private address. The port is published on loopback only, so only this server gets"
        echo "# there: trust the X-Forwarded-* headers (client address, host, https) of that hop."
        echo "SEPARE_TRUSTED_PROXIES=$PROXY_TRUST"
      else
        echo "# Caddy (HTTPS, certificates on demand) in every docker compose command."
        echo "COMPOSE_PROFILES=$PROFILES"
        echo
        echo "# Caddy reaches Separe from the Compose network: trust its X-Forwarded-* headers (client address, host, https)."
        echo "SEPARE_TRUSTED_PROXIES=private"
      fi
      if [[ $WITH_STORAGE == 1 ]]; then
        pg="$(random_hex 24)"; s3="$(random_hex 24)"
        echo
        echo "# Postgres and S3-compatible media storage (the storage profile): docs/self-hosting/storage.md"
        echo "SEPARE_POSTGRES_PASSWORD=$pg"
        echo "SEPARE_S3_ROOT_PASSWORD=$s3"
        echo "SEPARE_DATABASE_URL=postgres://separe:$pg@postgres:5432/separe"
        echo "SEPARE_S3_URL=s3+http://separe:$s3@s3:9000/separe?createBucket=1"
      elif [[ $WITH_POSTGRES == 1 ]]; then
        pg="$(random_hex 24)"
        echo
        echo "# Postgres (the postgres profile); media stay in the data volume: docs/self-hosting/storage.md"
        echo "SEPARE_POSTGRES_PASSWORD=$pg"
        echo "SEPARE_DATABASE_URL=postgres://separe:$pg@postgres:5432/separe"
      fi
      if [[ -n "$ANALYTICS_URL" ]]; then
        echo
        echo "# Where the analytics are stored (main: the same Postgres, a schema of its own): docs/self-hosting/analytics.md"
        echo "SEPARE_ANALYTICS_DATABASE_URL='$ANALYTICS_URL'"
      fi
      echo
      echo "# More options (email, media CDN, modules, AI): .env.example"
    } >"$staged"
  )
  chmod 600 "$staged"
  ok "wrote $env (mode 600)"
  install_host_command "$staged"
  setup_updater "$staged"
  step_done
}

build_image() {
  step "Building the image"
  local upgrading=$UPGRADING
  if [[ $DRY_RUN == 1 ]]; then
    if [[ $upgrading == 1 ]]; then would "tag the running image $PREVIOUS_IMAGE (for a rollback)$([[ "$TARGET_VERSION" == "latest" ]] && printf ', unless the latest release is the version that runs')"; fi
    would "run docker compose build --pull separe (the running version keeps serving meanwhile; stopped after ${BUILD_TIMEOUT_MINUTES} minutes)"
    step_done; return 0
  fi
  if [[ $upgrading == 1 ]]; then
    # Before the build: with Docker's containerd image store, the old image is gone once separe:local ($IMAGE) moves.
    local image="" container
    container="$( (cd "$INSTALL_DIR" && docker compose ps -aq separe 2>/dev/null) | head -n 1 || true)"
    if [[ -n "$container" ]]; then image="$(docker inspect --format '{{.Image}}' "$container" 2>/dev/null || true)"; fi
    # A rebuild of the same version (a re-run) moves separe:local to a new image index with the same config while the
    # container keeps running, and the containerd store drops the old index: tag separe:local, the same image, then.
    if [[ -n "$image" ]] && docker tag "$image" "$PREVIOUS_IMAGE" >>"$LOG_FILE" 2>&1; then ok "running image tagged $PREVIOUS_IMAGE (for a rollback)"
    elif docker tag "$IMAGE" "$PREVIOUS_IMAGE" >>"$LOG_FILE" 2>&1; then ok "current image $IMAGE tagged $PREVIOUS_IMAGE (for a rollback)"
    else warn "Could not tag the running image $PREVIOUS_IMAGE; a rollback then needs the data backup and the old release."; fi
  fi
  if [[ $LOCAL == 1 ]]; then info "This takes a few minutes; later builds reuse Docker's cache."
  else info "This takes 2 to 5 minutes on a small server."; fi
  local start=$SECONDS
  local again="Run the installer again with the same command: a build that hangs is usually a stalled download (npm install, an image)."
  [[ $EXISTING == 1 ]] && again="Nothing was switched over: the running version keeps serving. $again"
  run_long --limit $((BUILD_TIMEOUT_MINUTES * 60)) "$again A slow server that needs longer: --build-timeout <minutes> (now $BUILD_TIMEOUT_MINUTES)." \
    "Building the image" bash -c 'cd "$1" && docker compose build --pull separe' _ "$STAGING"
  ok "image built in $(elapsed $((SECONDS - start)))"
  step_done
}

start_separe() {
  step "Starting Separe"
  if [[ $EXISTING == 0 && ( $MODE == domain || $MODE == behind-proxy ) ]]; then SITE_URL="https://$DOMAIN"; elif [[ $MODE == ip ]]; then SITE_URL="https://$PUBLIC_IP4"
  elif [[ $EXISTING == 0 && $MODE == local ]]; then SITE_URL="http://localhost:$HOST_PORT"; fi
  if [[ $DRY_RUN == 1 ]]; then
    [[ $EXISTING == 0 ]] && would "store the site address $(site_url_for_plan) in the database: docker compose run --rm separe instance address set … (no SEPARE_PUBLIC_URL)"
    would "move the new tree to $INSTALL_DIR and run docker compose up -d (profiles: ${PROFILES:-none, no Caddy})"
    if [[ $HOST_TLS == 1 && $EXISTING == 0 ]]; then would "allow 80/tcp, 443/tcp and 443/udp in ufw if it is on (Docker's rules do not pass Caddy on the host's network)"; fi
    step_done; return 0
  fi
  swap_tree
  if [[ $HOST_TLS == 1 && $EXISTING == 0 && $FIREWALL == 0 ]] && command -v ufw >/dev/null 2>&1 && grep -q '^Status: active' <<<"$(ufw status 2>/dev/null)"; then
    # Docker's published ports bypassed ufw; Caddy on the host's network does not, so its ports must be allowed.
    run "Allowing HTTP in ufw" ufw allow 80/tcp
    run "Allowing HTTPS in ufw" ufw allow 443/tcp
    run "Allowing HTTP/3 in ufw" ufw allow 443/udp
    ok "ufw: allowed 80, 443 and 443/udp for Caddy on the host's network"
  fi
  if [[ $EXISTING == 0 ]]; then
    run "Storing the site address" bash -c 'cd "$1" && docker compose run --rm -T separe instance address set "$2" --skip-checks --skip-certificate --json' _ "$INSTALL_DIR" "$SITE_URL"
    ok "site address $SITE_URL (a setting: change it in the Studio)"
  fi
  UP_SINCE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  run_long "Starting the containers" bash -c 'cd "$1" && docker compose up -d --remove-orphans' _ "$INSTALL_DIR"
  ok "containers started (profiles: ${PROFILES:-none, no Caddy})"
  step_done
}

# TES-745: an upgrade across a squash of the migrations: the server says in its log that it recognized the database of
# an earlier release and stamped it to the new baseline; the installer repeats that line.
migration_note() {
  [[ $EXISTING == 1 && -n "$UP_SINCE" ]] || return 0
  MIGRATION_NOTE="$( (cd "$INSTALL_DIR" && docker compose logs --no-color --no-log-prefix --since "$UP_SINCE" separe 2>/dev/null) \
    | grep -F 'stamped it to the baseline of' | tail -n 1 | sed 's/^\[separe\] //' || true)"
  [[ -z "$MIGRATION_NOTE" ]] || info "$MIGRATION_NOTE"
  return 0
}

site_address_now() { # the address the running instance uses: siteAddress.url of `separe-server instance --json`
  # A container that has only just started can fail the first exec; try a few times, then fall back (the caller uses
  # SEPARE_PUBLIC_URL). Never stop the installer here: the server is already up.
  local out="" _
  for _ in 1 2 3 4 5; do
    out="$( (cd "$INSTALL_DIR" && docker compose exec -T separe separe-server instance --json 2>/dev/null) || true)"
    [[ -n "$out" ]] && break
    sleep 2
  done
  sed -n 's/^    "url": "\([^"]*\)".*/\1/p' <<<"$out" | head -n 1 || true
}

# cert_state <host>: "trusted", "staging" (a Let's Encrypt staging certificate) or "" (none yet). Through 127.0.0.1,
# except an IP address with Caddy on the host's network (TES-397): Caddy picks an IP certificate by the address a
# client connected to, so the check connects to that address itself.
cert_state() {
  local host="$1" target="$1" out
  local via=(--resolve "$host:443:127.0.0.1")
  [[ "$host" == *:* ]] && target="[$host]"
  if [[ $HOST_TLS == 1 ]] && { valid_ip4 "$host" || [[ "$host" == *:* ]]; }; then via=(); fi
  # The first handshake for a name starts its on-demand certificate (a few seconds): give it time.
  if curl -fsS --max-time 30 ${via[@]+"${via[@]}"} "https://$target/healthz" >/dev/null 2>&1; then echo trusted; return 0; fi
  out="$(curl -ksv --max-time 10 ${via[@]+"${via[@]}"} "https://$target/healthz" -o /dev/null 2>&1 || true)"
  if grep -qi 'issuer:.*staging' <<<"$out"; then echo staging; fi
  return 0
}

# caddy_cause <host>: what Caddy's log says about the last failed certificate attempt for the host.
caddy_cause() {
  local line err ip
  line="$( (cd "$INSTALL_DIR" && docker compose logs --no-color --since 15m caddy 2>/dev/null) | grep -F "$1" | grep -E '"level":"(error|warn)"' | grep -iE 'obtain|challenge|acme|certificate' | tail -n 1 || true)"
  err="$(sed -n 's/.*"error":"\([^"]*\)".*/\1/p' <<<"$line")"
  err="${err:-$line}"
  to_log "  caddy: ${err:0:600}"
  # The address Let's Encrypt connected to: "acme:error:connection - 1.2.3.4: …" (an IPv6 address in brackets).
  ip="$(sed -n 's/.*error:connection - \[\{0,1\}\([0-9a-fA-F:.]*\)\]\{0,1\}: .*/\1/p' <<<"$err" | head -n 1)"
  if grep -qiE 'rateLimited|too many certificates|rate limit' <<<"$err"; then
    echo "rate_limited|Let's Encrypt's rate limit for $1 is reached (5 certificates per name a week). Caddy tries again later."
  elif grep -qiE 'rejectedIdentifier|unsupported identifier|not allowed.*ip' <<<"$err"; then
    echo "ip_refused|Let's Encrypt refused a certificate for the IP address."
  elif grep -qiE 'error:dns|NXDOMAIN|no valid A records|DNS problem' <<<"$err"; then
    echo "dns|Let's Encrypt cannot resolve $1. Check the A record."
  elif [[ -n "$ip" && "$ip" != "$PUBLIC_IP4" && "$ip" != "$PUBLIC_IP6" ]]; then
    echo "wrong_a|Let's Encrypt connected to $ip, which is not this server${PUBLIC_IP4:+ ($PUBLIC_IP4)}. Fix the A (or AAAA) record."
  elif grep -qiE 'Timeout during connect|likely firewall|timed out' <<<"$err"; then
    echo "firewall|Let's Encrypt could not connect to ports 80 and 443. Open them (TCP) in the provider's cloud firewall."
  elif grep -qiE 'Connection refused|connection reset|Network unreachable|No route' <<<"$err"; then
    echo "refused|Let's Encrypt could not connect${ip:+ to $ip}: does the A record point here, and is nothing blocking ports 80 and 443?"
  elif grep -qiE 'error:unauthorized|Invalid response' <<<"$err"; then
    echo "other_server|Let's Encrypt reached another server: the A (or AAAA) record points elsewhere, or a proxy is in front."
  elif [[ -n "$err" ]]; then
    echo "other|Caddy could not get the certificate yet (cd $INSTALL_DIR && docker compose logs caddy)."
  fi
}

wait_cert() { # wait_cert <host> <seconds>: sets HTTPS_STATE to ok, staging or pending
  local host="$1" until=$((SECONDS + $2)) state=""
  while (( SECONDS < until )); do
    state="$(cert_state "$host")"
    if [[ -n "$state" ]]; then break; fi
    sleep 5
  done
  case "$state" in
    trusted) HTTPS_STATE="ok"; HTTPS_CAUSE=""; HTTPS_HINT="" ;;
    staging) HTTPS_STATE="staging"; HTTPS_CAUSE=""; HTTPS_HINT="" ;;
    *)
      HTTPS_STATE="pending"
      local cause; cause="$(caddy_cause "$host")"
      HTTPS_CAUSE="${cause%%|*}"; HTTPS_HINT="${cause#*|}"
      [[ -n "$cause" ]] || { HTTPS_CAUSE="${HTTPS_CAUSE:-waiting}"; HTTPS_HINT="${HTTPS_HINT:-Caddy keeps trying. Check: cd $INSTALL_DIR && docker compose logs caddy}"; } ;;
  esac
}

healthz_wait() { # healthz_wait: print the body of /healthz on 127.0.0.1 once it says ok; fails after HEALTH_TIMEOUT
  local start=$SECONDS body=""
  while (( SECONDS - start < HEALTH_TIMEOUT )); do
    body="$(curl -fsS --max-time 5 "http://127.0.0.1:$HOST_PORT/healthz" 2>/dev/null || true)"
    if [[ "$body" == *'"ok":true'* ]]; then printf '%s' "$body"; return 0; fi
    sleep 3
  done
  return 1
}

wait_healthy() {
  step "Checking that it works"
  if [[ $DRY_RUN == 1 ]]; then
    would "wait up to ${HEALTH_TIMEOUT}s for http://127.0.0.1:$HOST_PORT/healthz"
    [[ $BEHIND_PROXY == 1 || $LOCAL == 1 ]] && { step_done; return 0; }
    would "wait up to ${CERT_TIMEOUT}s for a certificate at $(site_url_for_plan)/healthz"
    [[ $MODE == ip ]] && would "switch to <ip-with-dashes>.sslip.io if Let's Encrypt refuses the IP certificate, and wait for that one"
    step_done; return 0
  fi
  local body=""
  if ! body="$(healthz_wait)"; then
    (cd "$INSTALL_DIR" && docker compose logs --no-color --tail 40 separe) >>"$LOG_FILE" 2>&1 || true
    local hint="See: cd $INSTALL_DIR && docker compose logs separe"
    if [[ $EXISTING == 1 ]]; then hint="$hint. The previous tree is $INSTALL_DIR.previous, its image $PREVIOUS_IMAGE, the data backup ${ARCHIVE_BACKUP:-${VOLUME_BACKUP:-in $BACKUP_DIR}}. Roll back: $(rollback_command) ($GUIDE_URL#roll-back-an-upgrade)"; fi
    die "Separe did not become healthy within ${HEALTH_TIMEOUT}s." "$hint"
  fi
  RUNNING_VERSION="$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' <<<"$body")"
  ok "Separe ${RUNNING_VERSION:-?} answers /healthz"
  migration_note

  SITE_URL="$(site_address_now)"
  SITE_URL="${SITE_URL:-${ENV_URL:-}}"
  local host="${SITE_URL#https://}"; host="${host#http://}"; host="${host%%/*}"; host="${host#[}"; host="${host%]}"
  if [[ $LOCAL == 1 ]]; then # http://localhost: no certificate
    HTTPS_STATE="none"
    if [[ -d "$INSTALL_DIR.previous" ]]; then rm -rf "$INSTALL_DIR.previous"; fi
    step_done; return 0
  fi
  if [[ $BEHIND_PROXY == 1 ]]; then
    # The web server of this server holds the certificate: check_proxy checks the address through it.
    if [[ -d "$INSTALL_DIR.previous" ]]; then rm -rf "$INSTALL_DIR.previous"; fi
    step_done; return 0
  fi
  if [[ "$SITE_URL" != https://* ]]; then
    HTTPS_STATE="none"; warn "The site address $SITE_URL is not https: no certificate to wait for."
  else
    info "Waiting for the certificate of $host (Let's Encrypt, up to ${CERT_TIMEOUT}s)."
    wait_cert "$host" "$CERT_TIMEOUT"
    if [[ $HTTPS_STATE == pending && $MODE == ip && $EXISTING == 0 && $HTTPS_CAUSE != firewall ]]; then
      # The fallback: a name that resolves to this IP (sslip.io), with an ordinary certificate.
      local name="${PUBLIC_IP4//./-}.sslip.io"
      warn "No IP certificate ($HTTPS_CAUSE). Using $name instead."
      run "Switching the site address to $name" bash -c 'cd "$1" && docker compose exec -T separe separe-server instance address set "$2" --skip-checks --skip-certificate --json' _ "$INSTALL_DIR" "https://$name"
      SITE_URL="https://$name"; host="$name"
      wait_cert "$host" "$CERT_TIMEOUT"
    fi
  fi
  # TES-397: the IPv6 address's own certificate (Caddy on the host's network). A warning only: the site works on IPv4.
  if [[ $HOST_TLS == 1 && $EXISTING == 0 && $MODE == ip && -n "$PUBLIC_IP6" && "$SITE_URL" == "https://$PUBLIC_IP4" ]]; then
    local v6state; v6state="$(cert_state "$PUBLIC_IP6")"
    if [[ -n "$v6state" ]]; then ok "HTTPS on IPv6: https://[$PUBLIC_IP6]/ has its own certificate ($v6state)"
    else warn "No certificate for https://[$PUBLIC_IP6]/ yet: Caddy keeps trying (cd $INSTALL_DIR && docker compose logs caddy)."; fi
  fi
  case "$HTTPS_STATE" in
    ok) ok "HTTPS works: $SITE_URL has a trusted certificate" ;;
    staging) ok "HTTPS works with a Let's Encrypt staging certificate (not trusted by browsers: --staging)" ;;
    pending) warn "HTTPS is pending for $host: $HTTPS_HINT"; info "Once the cause is fixed, the next HTTPS request to the address gets the certificate (Caddy throttles retries)." ;;
  esac
  if [[ $HTTPS_STATE == pending && $REQUIRE_HTTPS == 1 ]]; then die "No certificate for $host ($HTTPS_CAUSE)." "$HTTPS_HINT"; fi
  if [[ -d "$INSTALL_DIR.previous" ]]; then rm -rf "$INSTALL_DIR.previous"; fi
  step_done
}

# ---------------------------------------------------------------- behind the web server of this server (--behind-proxy)
# Separe runs without Caddy on 127.0.0.1:$HOST_PORT. The installer prints a Caddy and an nginx block for the domain and
# never changes the web server: it only checks, through the domain, that the web server passes it to Separe.

proxy_blocks() { # proxy_blocks <host>: sets CADDY_BLOCK and NGINX_BLOCK for the host and 127.0.0.1:$HOST_PORT
  local host="$1" up="127.0.0.1:$HOST_PORT" ca=""
  [[ $STAGING_CA == 1 ]] && ca=$'\ttls {\n\t\tca '"$LE_STAGING"$'\n\t}\n'
  CADDY_BLOCK="# Caddy: add to the Caddyfile (often /etc/caddy/Caddyfile), then: sudo systemctl reload caddy
# Caddy gets the certificate for $host by itself and sets X-Forwarded-For, -Proto and -Host.
$host {
${ca}	encode zstd gzip
	# Archive imports up to SEPARE_MAX_IMPORT_MB (default 2048); Separe enforces its own, smaller limit per route.
	# Lower it to what you allow, such as 256MB for uploads up to SEPARE_MAX_FILE_MB (default 200).
	request_body {
		max_size 2GB
	}
	# Live content, the assistant and MCP stream Server-Sent Events: pass every event on at once.
	reverse_proxy $up {
		flush_interval -1
	}
}"
  NGINX_BLOCK="# nginx: 1. The certificate for $host: your own, or Let's Encrypt's (nginx must already serve port 80):
#   sudo certbot certonly --nginx -d $host
# 2. Save this as /etc/nginx/sites-available/$host, enable it, test it and reload nginx:
#   sudo ln -s /etc/nginx/sites-available/$host /etc/nginx/sites-enabled/
#   sudo nginx -t && sudo systemctl reload nginx
server {
  listen 80;
  listen [::]:80;
  server_name $host;
  return 301 https://\$host\$request_uri;
}

server {
  listen 443 ssl;
  listen [::]:443 ssl;
  # nginx 1.25.1 or newer: also http2 on;
  server_name $host;
  ssl_certificate     /etc/letsencrypt/live/$host/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/$host/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;

  # Archive imports up to SEPARE_MAX_IMPORT_MB (default 2048); Separe enforces its own, smaller limit per route.
  # Lower it to what you allow, such as 256m for uploads up to SEPARE_MAX_FILE_MB (default 200).
  client_max_body_size 2g;

  location / {
    proxy_pass http://$up;
    proxy_http_version 1.1;
    proxy_set_header Connection \"\";
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;   # overwrite, do not append
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-Host \$host;
    # Live content, the assistant and MCP stream Server-Sent Events (no websockets): no buffering. Long requests
    # (MCP tools, imports, AI transcription take up to 300 seconds) and the streams need a long read timeout.
    proxy_buffering off;
    proxy_read_timeout 1h;
  }
}"
}

print_proxy_blocks() { # print_proxy_blocks <host>: both blocks on the screen and in the log (they hold no secret)
  proxy_blocks "$1"
  info "Add one of these to the web server of this server, for $1. The installer does not change it."
  printf '\n%s\n' "$CADDY_BLOCK" | sed 's/^\(.\)/    \1/'
  printf '\n%s\n\n' "$NGINX_BLOCK" | sed 's/^\(.\)/    \1/'
  to_log "$CADDY_BLOCK" "" "$NGINX_BLOCK"
}

# proxy_wait <host>: check every $PROXY_RETRY seconds until the domain answers through the web server. Ctrl-C stops the
# wait, not the installer (which would roll a new install back): Separe keeps running and HTTPS stays pending.
# Returns 1 when stopped.
proxy_wait() {
  local stopped=0
  trap 'stopped=1' INT
  while [[ $stopped == 0 ]] && ! proxy_check "$1"; do
    [[ $stopped == 0 ]] || break
    info "${DIM}still: $HTTPS_CAUSE (Ctrl-C stops waiting; Separe keeps running)${RESET}"
    sleep "$PROXY_RETRY" || true
  done
  trap - INT
  [[ $stopped == 0 ]]
}

json_top() { # json_top <key> <json>: a top-level string, boolean or number of separe-server's indented --json output
  sed -n -e "s/^  \"$1\": \"\(.*\)\",\{0,1\}\$/\1/p" -e "s/^  \"$1\": \([^\",]*\),\{0,1\}\$/\1/p" <<<"$2" | sed -e 's/\\"/"/g' -e '/^null$/d' | head -n 1
}

# proxy_check <host>: /healthz over HTTPS through the domain (DNS, the web server, its certificate), then the token
# round-trip of `instance address check` (port 80 through DNS, the firewall and the web server; a redirect to HTTPS is
# followed). Sets HTTPS_STATE to ok or staging, or to pending with HTTPS_CAUSE and HTTPS_HINT.
proxy_check() {
  local host="$1" body code rc=0 out issuer state="ok"
  HTTPS_STATE="pending" HTTPS_CAUSE="" HTTPS_HINT=""
  body="$(curl -sS --max-time 10 -o - -w '\n%{http_code}' "https://$host/healthz" 2>>"$LOG_FILE")" || rc=$?
  code="${body##*$'\n'}"; body="${body%$'\n'*}"
  to_log "  https://$host/healthz: curl exit $rc, HTTP $code"
  case "$rc" in
    0) ;;
    6) HTTPS_CAUSE="no_dns"; HTTPS_HINT="$host does not resolve yet. Add an A record pointing at ${PUBLIC_IP4:-$IP_UNKNOWN}."; return 1 ;;
    7) HTTPS_CAUSE="refused"; HTTPS_HINT="Nothing answered on port 443 of $host: is the web server running, and does $host point at this server${PUBLIC_IP4:+ ($PUBLIC_IP4)}?"; return 1 ;;
    28) HTTPS_CAUSE="firewall"; HTTPS_HINT="Port 443 of $host did not answer within 10 seconds: a firewall in front of the server, or the A record points elsewhere."; return 1 ;;
    35 | 51 | 58 | 60)
      # A certificate the client does not trust (or not for this name): does Separe answer behind it?
      out="$(curl -ksv --max-time 10 "https://$host/healthz" 2>&1 || true)"
      issuer="$(sed -n 's/^\*  *issuer: *//p' <<<"$out" | head -n 1)"
      if [[ "$out" != *'"ok":true'* ]]; then
        HTTPS_CAUSE="proxy_tls"; HTTPS_HINT="The web server has no working HTTPS site for $host yet${issuer:+ (it shows a certificate from $issuer)}. Add the block for $host and reload it."; return 1
      fi
      if grep -qi 'staging' <<<"$issuer"; then state="staging"; body='"ok":true'; code=200
      else HTTPS_CAUSE="certificate"; HTTPS_HINT="Separe answers through the web server, but its certificate for $host is not trusted${issuer:+ (issuer: $issuer)}. Give the site block a valid certificate."; return 1; fi ;;
    *) HTTPS_CAUSE="proxy_tls"; HTTPS_HINT="HTTPS to $host failed (curl exit $rc, see $LOG_FILE): the web server has no working HTTPS site for $host yet."; return 1 ;;
  esac
  if [[ "$body" != *'"ok":true'* ]]; then
    case "$code" in
      502 | 503 | 504) HTTPS_CAUSE="upstream"; HTTPS_HINT="The web server answered HTTP $code for $host: it does not reach Separe. The block must pass to 127.0.0.1:$HOST_PORT." ;;
      *) HTTPS_CAUSE="proxy"; HTTPS_HINT="https://$host/healthz answered HTTP $code, but not from Separe: the web server has no block for $host yet, or passes it elsewhere. Add the block and reload the web server." ;;
    esac
    return 1
  fi
  if [[ $SKIP_DNS == 0 ]]; then
    out="$(cd "$INSTALL_DIR" && docker compose exec -T separe separe-server instance address check "$host" --json 2>>"$LOG_FILE" || true)"
    to_log "  instance address check $host: ok=$(json_top ok "$out") cause=$(json_top cause "$out")"
    if [[ "$(json_top ok "$out")" != true ]]; then
      local h; h="$(json_top hint "$out")"
      HTTPS_CAUSE="$(json_top cause "$out")"; HTTPS_CAUSE="${HTTPS_CAUSE:-round_trip}"
      HTTPS_HINT="$(json_top message "$out")"; HTTPS_HINT="${HTTPS_HINT:-The token round-trip through $host failed.}${h:+ $h}"
      return 1
    fi
  fi
  HTTPS_STATE="$state"
  return 0
}

check_proxy() {
  [[ $BEHIND_PROXY == 1 ]] || return 0
  local host="${SITE_URL#https://}"
  [[ $DRY_RUN == 1 ]] && host="$DOMAIN"
  host="${host%%/*}"
  step "Connecting your web server to Separe"
  if [[ $DRY_RUN == 1 ]]; then
    if [[ $EXISTING == 0 ]]; then print_proxy_blocks "$host"; fi
    if [[ $EXISTING == 1 ]]; then host="<the site address>"; fi
    would "check https://$host/healthz through your web server$([[ $SKIP_DNS == 1 ]] || echo ", then a token round-trip through it (separe-server instance address check)")"
    info "Until it works: in a terminal you check again when you are ready (s or Ctrl-C while waiting keeps the install"
    info "with HTTPS not verified); with --yes it checks every 15 seconds for"
    info "--wait minutes ($WAIT_MINUTES), then finishes with HTTPS pending (exit 0; --require-https: exit 1)."
    info "The web server, its configuration and the firewall are never changed."
    step_done; return 0
  fi
  if [[ "$SITE_URL" != https://* ]]; then
    HTTPS_STATE="none"; warn "The site address $SITE_URL is not https: nothing to check through the web server."
    step_done; return 0
  fi
  proxy_blocks "$host" # for the result file, too
  [[ $EXISTING == 1 ]] || print_proxy_blocks "$host"
  local until=$((SECONDS + WAIT_MINUTES * 60)) choice first=1
  PROXY_SKIPPED=0
  while :; do
    if proxy_check "$host"; then break; fi
    warn "$HTTPS_CAUSE: $HTTPS_HINT"
    # An upgrade shows the blocks only when the check fails (a new install printed them above).
    if [[ $first == 1 && $EXISTING == 1 ]]; then print_proxy_blocks "$host"; fi
    first=0
    if [[ $INTERACTIVE == 1 ]]; then
      menu "Enter  Check again (after you added the block and reloaded the web server)" \
        "w      Wait: check again every $PROXY_RETRY seconds (Ctrl-C stops waiting, Separe keeps running)" \
        "s      Skip: finish now; Separe keeps running and HTTPS is not verified"
      ask "Choose [Enter/w/s]:" choice ""
      case "$choice" in
        w | W) proxy_wait "$host" || PROXY_SKIPPED=1; break ;;
        s | S) PROXY_SKIPPED=1; break ;;
        *) continue ;;
      esac
    elif (( SECONDS < until )); then
      info "Checking again in $PROXY_RETRY seconds (--wait $WAIT_MINUTES)."; sleep "$PROXY_RETRY"
    else
      break
    fi
  done
  case "$HTTPS_STATE" in
    ok) ok "https://$host answers through your web server with a trusted certificate$([[ $SKIP_DNS == 1 ]] || echo "; the token round-trip passed")" ;;
    staging) ok "https://$host answers through your web server with a Let's Encrypt staging certificate (not trusted by browsers)$([[ $SKIP_DNS == 1 ]] || echo "; the token round-trip passed")" ;;
    pending)
      warn "HTTPS is pending for $host: $HTTPS_HINT"
      info "Separe runs on 127.0.0.1:$HOST_PORT. Once the web server passes $host to it, the site works. Check with:"
      info "  curl -fsS https://$host/healthz && cd $INSTALL_DIR && sudo docker compose exec separe separe-server instance address check $host" ;;
  esac
  # An explicit choice in the terminal (s, or Ctrl-C while waiting) keeps the install: --require-https is for runs
  # without a terminal, where nobody chose.
  if [[ $HTTPS_STATE == pending && $PROXY_SKIPPED == 1 ]]; then
    warn "HTTPS through $host is not verified: you skipped the check$([[ $REQUIRE_HTTPS == 1 ]] && echo " (so --require-https does not apply)"). Separe keeps running."
  elif [[ $HTTPS_STATE == pending && $REQUIRE_HTTPS == 1 ]]; then
    die "$host does not reach Separe through the web server ($HTTPS_CAUSE)." "$HTTPS_HINT"
  fi
  step_done
}

find_setup_token() {
  local status
  status="$(curl -fsS --max-time 5 "http://127.0.0.1:$HOST_PORT/v1/auth/status" 2>/dev/null || true)"
  [[ "$status" == *'"needsSetup":true'* ]] || return 0
  if [[ -n "$(env_get SEPARE_SETUP_TOKEN "$INSTALL_DIR/.env")" ]]; then SETUP_TOKEN="(SEPARE_SETUP_TOKEN in $INSTALL_DIR/.env)"; return 0; fi
  SETUP_TOKEN="$(cd "$INSTALL_DIR" && docker compose logs --no-color --no-log-prefix separe 2>/dev/null \
    | awk '/one-time setup token:/ {want = 1; next} want && NF {t = $1; want = 0} END {print t}')"
}

summary() {
  [[ $DRY_RUN == 1 ]] && { printf '\n%sDry run: nothing was changed.%s\n' "$BOLD" "$RESET"; return 0; }
  find_setup_token
  local studio="${SITE_URL%/}/admin/"
  printf '\n%sSepare is running.%s\n\n' "$BOLD$GREEN" "$RESET"
  to_log "" "Separe is running at $studio"
  say "  Studio:      $studio"
  case "$HTTPS_STATE" in
    pending)
      if [[ $PROXY_SKIPPED == 1 ]]; then say "  HTTPS:       not verified: you skipped the check ($HTTPS_CAUSE). $HTTPS_HINT"
      else say "  HTTPS:       pending ($HTTPS_CAUSE). $HTTPS_HINT"; fi ;;
    staging)
      if [[ $BEHIND_PROXY == 1 ]]; then say "  HTTPS:       Let's Encrypt staging certificate of your web server (browsers warn; drop the tls ca line for a real one)"
      else say "  HTTPS:       Let's Encrypt staging certificate (browsers warn; remove SEPARE_ACME_CA from .env for a real one)"; fi ;;
  esac
  if [[ $BEHIND_PROXY == 1 ]]; then
    say "  Web server:  passes ${SITE_URL#https://} to 127.0.0.1:$HOST_PORT (no Caddy of Separe's own; the blocks are in $LOG_FILE)"
    say "               A new site address in the Studio needs a block for the new name in the web server first."
  fi
  if [[ -n "$SETUP_TOKEN" ]]; then
    # Shown on screen (and in the result file, mode 600), never written to the log file.
    printf '  Setup token: %s%s%s\n' "$BOLD" "$SETUP_TOKEN" "$RESET"
    to_log "  Setup token: shown on screen (also in: docker compose logs separe)"
    if [[ $LOCAL == 1 ]]; then
      say "               Open the Studio and enter it: the setup wizard asks for your account, then the site address"
      say "               (keep http://localhost:$HOST_PORT on this computer)."
    else
      say "               Open the Studio and enter it: the setup wizard asks for your account and the site address;"
      say "               email and backups follow on its Getting started list. Do it now: until the first admin"
      say "               exists, anyone with the token can become admin."
    fi
  fi
  upgrade_summary
  if [[ $LOCAL == 1 ]]; then summary_local; return 0; fi
  if [[ $MODE == ip && $EXISTING == 0 ]]; then say "  Domain:      add it later in the Studio (Server admin › Site address); the certificate follows by itself"; fi
  say "  Secret key:  SEPARE_SECRET_KEY in $INSTALL_DIR/.env. Copy it into your password manager now:"
  say "               a restore on another server needs it. Show it with: sudo grep SEPARE_SECRET_KEY $INSTALL_DIR/.env"
  # TES-775: the host command when the installer wrote it; else the commands with the folder (TES-742: --dir moved it).
  if [[ "$(upgrade_command)" == "sudo $HOST_COMMAND_NAME"* ]]; then say "  Check:       sudo $HOST_COMMAND_NAME doctor (every separe-server command runs in the container this way)"
  else say "  Check:       cd $INSTALL_DIR && sudo docker compose exec separe separe-server doctor"; fi
  say "  Upgrade:     $(upgrade_command) (backs up the data first)"
  say "  Log:         $LOG_FILE (result: $RESULT_FILE)"
}

upgrade_summary() { # TES-745: what an upgrade did, the backup it made and the way back
  [[ $EXISTING == 1 ]] || return 0
  if [[ $UPGRADING == 1 && -z "$FROM_VERSION" ]]; then say "  Installed:   v${RUNNING_VERSION:-${TARGET_VERSION#v}} over the kept data (the version before is unknown: no container ran)"
  elif [[ $UPGRADING == 1 ]]; then say "  Upgraded:    v$FROM_VERSION to v${RUNNING_VERSION:-${TARGET_VERSION#v}}"
  else say "  Version:     v${RUNNING_VERSION:-$FROM_VERSION}, as before (rebuilt and restarted; no backup needed)"; fi
  if [[ -n "$ARCHIVE_BACKUP" ]]; then say "  Backup:      $ARCHIVE_BACKUP (a server backup archive in the data volume; Server admin › Backups, \"Before upgrade\")"
  elif [[ -n "$VOLUME_BACKUP" ]]; then say "  Backup:      $VOLUME_BACKUP (the data volume)${PG_BACKUP:+ and $PG_BACKUP (Postgres)}"
  elif [[ $UPGRADING == 1 ]]; then say "  Backup:      none: no container ran before this run"; fi
  [[ -z "$MIGRATION_NOTE" ]] || say "  Database:    $MIGRATION_NOTE"
  if [[ $UPGRADING == 1 ]]; then say "  Roll back:   $(rollback_command) (the previous image is $PREVIOUS_IMAGE: $GUIDE_URL#roll-back-an-upgrade)"; fi
  return 0
}

summary_local() { # the end screen on this computer: where things are and how to run them
  local args="" volumes="${PROJECT}_separe-data"
  [[ "$INSTALL_DIR" == "$(local_dir)" ]] || args=" --dir $INSTALL_DIR"
  [[ ",$PROFILES," != *",postgres,"* && ",$PROFILES," != *",storage,"* ]] || volumes="$volumes, ${PROJECT}_postgres-data"
  [[ ",$PROFILES," != *",storage,"* ]] || volumes="$volumes, ${PROJECT}_s3-data"
  say "  Folder:      $INSTALL_DIR (.env holds the settings and the secret key)"
  say "  Data:        Docker volume $volumes (content, users, uploads)"
  say "  Stop:        cd $INSTALL_DIR && docker compose stop"
  say "  Start:       cd $INSTALL_DIR && docker compose start (it also starts with Docker, until you stop it)"
  say "  Check:       cd $INSTALL_DIR && docker compose exec separe separe-server doctor"
  say "  Upgrade:     $(upgrade_command) (backs up the data first)"
  say "  Uninstall:   curl -fsSL $INSTALLER_URL | bash -s -- --uninstall$args (keeps the data; --purge deletes it)"
  say "  To a server: install Separe there, then restore a server backup of this one:"
  say "               $GUIDE_URL#move-from-this-computer-to-a-server"
  say "  Secret key:  SEPARE_SECRET_KEY in $INSTALL_DIR/.env. A restore of this instance's backups elsewhere needs it."
  say "  Log:         $LOG_FILE (result: $RESULT_FILE)"
}

# ---------------------------------------------------------------- uninstall and purge

data_profile() { # the Compose profile of --with: storage (Postgres and S3) includes postgres
  if [[ $WITH_STORAGE == 1 ]]; then echo storage; elif [[ $WITH_POSTGRES == 1 ]]; then echo postgres; fi
}

profile_images() { # profile_images <COMPOSE_PROFILES>: the third-party images those profiles run, for the dry run
  local list="" p
  for p in ${1//,/ }; do
    case "$p" in
      tls) list="$list, caddy" ;;
      storage) list="$list, postgres, rustfs" ;;
      postgres) list="$list, postgres" ;;
      mail) list="$list, mailpit" ;;
      updater) list="$list, the updater (the Separe image)" ;;
    esac
  done
  list="${list#, }"
  printf '%s' "${list:-none}"
}

compose_project_ids() { # containers or volumes of the Compose project "separe"
  if [[ $1 == containers ]]; then docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" 2>/dev/null || true
  else docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" 2>/dev/null || true; fi
}

do_uninstall() {
  local purge=0; [[ $ACTION == purge ]] && purge=1
  STEPS=3
  if grep -qxF "$PROXY_MARKER" "$INSTALL_DIR/.env" 2>/dev/null; then
    BEHIND_PROXY=1; MODE="behind-proxy"
    HOST_PORT="$(env_get SEPARE_HOST_PORT "$INSTALL_DIR/.env")"; HOST_PORT="${HOST_PORT:-4400}"
  fi
  if [[ $DRY_RUN == 1 ]]; then printf '%sSepare installer: dry run of --%s, nothing is changed.%s\n' "$BOLD" "$ACTION" "$RESET"; fi
  [[ $DRY_RUN == 1 || $IS_ROOT == 1 || $LOCAL == 1 ]] || die "Run the installer as root." "curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --$ACTION"
  if [[ $LOCAL == 1 ]]; then
    MODE="local"
    HOST_PORT="$(env_get SEPARE_HOST_PORT "$INSTALL_DIR/.env")"; HOST_PORT="${HOST_PORT:-4400}"
  fi
  if [[ ! -f "$INSTALL_DIR/.env" && $purge == 0 ]]; then die "No Separe install in $INSTALL_DIR (no .env)." "Pass --dir when it is installed elsewhere."; fi
  section "Plan"
  local certs="Caddy's certificates, "; [[ $BEHIND_PROXY == 1 || $LOCAL == 1 ]] && certs=""
  if [[ $purge == 1 ]]; then
    info "Remove Separe from $INSTALL_DIR and DELETE its data: the database, media, ${certs}the backups"
    info "in $BACKUP_DIR and .env with the secret key. This cannot be undone."
  else
    info "Stop and remove Separe's containers and $INSTALL_DIR, but keep:"
    if [[ $BEHIND_PROXY == 1 ]]; then info "- the data (Docker volumes), and $INSTALL_DIR/.env with the secret key and the mode (--behind-proxy)"
    elif [[ $LOCAL == 1 ]]; then info "- the data (Docker volumes), and $INSTALL_DIR/.env with the secret key and the mode (this computer)"
    else info "- the data and Caddy's certificates (Docker volumes), and $INSTALL_DIR/.env with the secret key"; fi
    info "- the backups in $BACKUP_DIR and the log"
    info "- the images $IMAGE and $PREVIOUS_IMAGE, so a reinstall needs no new build (--purge deletes them)"
    info "Run the installer again to reinstall with the same data."
  fi
  if [[ $LOCAL == 1 ]]; then info "Docker stays as it is."; else info "Docker, the swap file and the firewall stay as they are."; fi
  if [[ $BEHIND_PROXY == 1 ]]; then
    info "Installed behind the web server of this server: the web server and its configuration stay as they are."
    if [[ $purge == 1 ]]; then info "Its block for Separe (passing to 127.0.0.1:$HOST_PORT) then answers 502: remove it yourself and reload the web server."
    else info "Its block for Separe (passing to 127.0.0.1:$HOST_PORT) answers 502 until you reinstall."; fi
  fi
  if [[ $DRY_RUN == 0 ]]; then
    if [[ $INTERACTIVE == 1 ]]; then
      local answer=""
      if [[ $purge == 1 ]]; then
        ask "Type purge to delete everything:" answer
        [[ "$answer" == purge ]] || declined
      else
        confirm "Uninstall?" n || declined
      fi
    elif [[ $ASSUME_YES == 0 ]]; then
      usage_error "--$ACTION without a terminal needs --yes."
    fi
  fi

  step "Stopping and removing the containers"
  if [[ $DRY_RUN == 1 ]]; then would "docker compose down --remove-orphans$([[ $purge == 1 ]] && echo ' --volumes') in $INSTALL_DIR"
  else
    if [[ -f "$INSTALL_DIR/docker-compose.yml" ]]; then
      if [[ $purge == 1 ]]; then run "docker compose down" bash -c 'cd "$1" && docker compose down --remove-orphans --volumes' _ "$INSTALL_DIR"
      else run "docker compose down" bash -c 'cd "$1" && docker compose down --remove-orphans' _ "$INSTALL_DIR"; fi
    fi
    local ids; ids="$(compose_project_ids containers)"
    [[ -z "$ids" ]] || run "Removing containers" bash -c 'docker rm -f $1' _ "$(echo "$ids" | paste -sd' ' -)"
    docker rm -f separe-reach >/dev/null 2>&1 || true
    ok "containers removed"
  fi
  step_done

  step "Removing files"
  if [[ $DRY_RUN == 1 ]]; then
    if [[ $purge == 1 ]]; then
      local used; used="$(env_get COMPOSE_PROFILES "$INSTALL_DIR/.env")"
      would "delete the volumes, the images $IMAGE and $PREVIOUS_IMAGE, the images of the services this install ran (COMPOSE_PROFILES=${used:-none}: $(profile_images "$used")) that no other container uses, $INSTALL_DIR, $BACKUP_DIR and $RESULT_FILE; Docker's build cache stays (docker builder prune)"
    else would "delete $INSTALL_DIR except .env (and docker-compose.override.yml); keep the volumes"; fi
    remove_host_command
  elif [[ $purge == 1 ]]; then
    local vols; vols="$(compose_project_ids volumes)"
    [[ -z "$vols" ]] || run "Deleting the volumes" bash -c 'docker volume rm $1' _ "$(echo "$vols" | paste -sd' ' -)"
    docker image rm "$IMAGE" "$PREVIOUS_IMAGE" >>"$LOG_FILE" 2>&1 || true
    # The images of the services this install ran: Compose resolves them for the profiles in .env (caddy with tls,
    # postgres and rustfs with storage, postgres with postgres, mailpit with mail). An image of a profile it never ran (Caddy behind the
    # server's web server) is someone else's. Without -f, docker refuses an image another container still uses, so
    # nothing outside this install is touched (VPS test, 0.81.2). When Compose cannot tell, no image is removed.
    local pulled
    pulled="$( (cd "$INSTALL_DIR" && docker compose config --images 2>>"$LOG_FILE") | grep -vxF -e "$IMAGE" -e "$PREVIOUS_IMAGE" | sort -u || true)"
    # shellcheck disable=SC2086 # one argument per image
    [[ -z "$pulled" ]] || docker image rm $pulled >>"$LOG_FILE" 2>&1 || true
    # Earlier builds that lost their tag (a rebuild moves separe:local) stay as dangling images of the project.
    docker image prune -f --filter dangling=true --filter "label=com.docker.compose.project=$PROJECT" >>"$LOG_FILE" 2>&1 || true
    rm -rf "$INSTALL_DIR" "$INSTALL_DIR.previous" "$INSTALL_DIR.new" "$BACKUP_DIR" "$RESULT_FILE"
    ok "deleted the data, ${certs:+the certificates, }the images, $INSTALL_DIR and $BACKUP_DIR (Docker's build cache stays: docker builder prune)"
    remove_host_command
  else
    local keep; keep="$(mktemp -d)"
    local f
    for f in .env docker-compose.override.yml docker-compose.override.yaml compose.override.yml compose.override.yaml; do
      [[ -e "$INSTALL_DIR/$f" ]] && cp -p "$INSTALL_DIR/$f" "$keep/$f"
    done
    rm -rf "$INSTALL_DIR" "$INSTALL_DIR.previous" "$INSTALL_DIR.new"
    install -d -m 700 "$INSTALL_DIR"
    for f in "$keep"/.env "$keep"/*; do [[ -f "$f" ]] && cp -p "$f" "$INSTALL_DIR"/; done
    rm -rf "$keep"
    ok "removed $INSTALL_DIR (kept .env); the volumes stay: $(compose_project_ids volumes | paste -sd' ' -)"
    remove_host_command
  fi
  step_done

  step "Done"
  if [[ $DRY_RUN == 1 ]]; then printf '\n%sDry run: nothing was changed.%s\n' "$BOLD" "$RESET"; step_done; return 0; fi
  if [[ $BEHIND_PROXY == 1 && $purge == 1 ]]; then say "  Your web server is unchanged: remove its block for Separe (127.0.0.1:$HOST_PORT) and reload it."
  elif [[ $BEHIND_PROXY == 1 ]]; then say "  Your web server is unchanged: its block for Separe (127.0.0.1:$HOST_PORT) works again after a reinstall."; fi
  if [[ $purge == 1 ]]; then say "  Separe is removed and its data deleted. The log stays at $LOG_FILE."
  else
    if [[ -n "$certs" ]]; then say "  Separe is removed. Its data, certificates and .env are kept."
    else say "  Separe is removed. Its data and .env are kept."; fi
    say "  Reinstall with the same data: run the installer again (it finds $INSTALL_DIR/.env)."
    say "  Delete everything: run it with --purge."
  fi
  step_done
}

# ---------------------------------------------------------------- --rollback (TES-775)
# Undoes the last upgrade with what it kept: the backup it made (the result file names it) and the image that ran before
# it (<image>:previous). It restores the backup with that image, starts it and waits for /healthz. The folder keeps the
# newer release, so the next upgrade backs up the rolled-back data first (TES-745). A retry after a failed rollback
# reads the same backup and version from the failed run's result.

json_field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" <<<"$2" | head -n 1; } # json_field <key> <result>: a string

do_rollback() {
  STEPS=3
  local env="$INSTALL_DIR/.env" last action backup prev forward
  if [[ $DRY_RUN == 1 ]]; then printf '%sSepare installer: dry run of --rollback, nothing is changed.%s\n' "$BOLD" "$RESET"; fi
  [[ -f "$env" ]] || die "No Separe install in $INSTALL_DIR (no .env)." "Pass --dir when it is installed elsewhere."
  EXISTING=1
  if [[ $LOCAL == 1 ]]; then MODE="local"; elif grep -qxF "$PROXY_MARKER" "$env" 2>/dev/null; then BEHIND_PROXY=1; MODE="behind-proxy"; fi
  HOST_PORT="$(env_get SEPARE_HOST_PORT "$env")"; HOST_PORT="${HOST_PORT:-4400}"
  PROFILES="$(env_get COMPOSE_PROFILES "$env")"
  CURRENT_VERSION="$(source_version "$INSTALL_DIR")"
  forward="$(upgrade_command)"
  last="$(cat "$RESULT_FILE" 2>/dev/null || true)"
  action="$(json_field action "$last")" backup="$(json_field backup "$last")" prev=""
  case "$action" in
    upgrade) prev="$(json_field previousVersion "$last")" ;;
    rollback)
      [[ "$last" == '{"ok":false,'* ]] || die "The last run of the installer rolled back already (to v$(json_field version "$last"))." "A rollback undoes only the last upgrade. To go forward again: $forward"
      prev="$(json_field version "$last")" ;; # a failed rollback: try the same again
    "") die "Nothing to roll back: $RESULT_FILE names no upgrade." "Roll back by hand: $GUIDE_URL#roll-back-an-upgrade" ;;
    *) die "Nothing to roll back: the last run of the installer was not an upgrade but $action." "Roll back by hand: $GUIDE_URL#roll-back-an-upgrade" ;;
  esac
  # Kept from here on, so the result of a failed run still names them for the next try.
  TARGET_VERSION="${prev:+v$prev}"
  if [[ "$backup" == /data/* ]]; then ARCHIVE_BACKUP="$backup"; else VOLUME_BACKUP="$backup"; fi
  [[ -n "$prev" && -n "$backup" ]] || die "Nothing to roll back: the last upgrade made no backup (the version stayed the same, or no container ran)." "Roll back by hand: $GUIDE_URL#roll-back-an-upgrade"
  if [[ -n "$VOLUME_BACKUP" && ( ",$PROFILES," == *",postgres,"* || ",$PROFILES," == *",storage,"* ) ]]; then
    die "The last upgrade archived the data volume and dumped Postgres apart from it; --rollback restores only server backup archives with Postgres." \
      "Restore both by hand: $REPO_URL/blob/main/docs/self-hosting/deployment.md#upgrading-and-rolling-back"
  fi

  section "Checking the install"
  if command -v docker >/dev/null 2>&1; then NEED_DOCKER=0; fi
  detect_running
  FROM_VERSION="${RUNNING_BEFORE:-$CURRENT_VERSION}"
  if [[ "$RUNNING_BEFORE" == "$prev" ]]; then die "Separe v$prev runs already: nothing to roll back." "To go forward again: $forward"; fi
  if [[ $NEED_DOCKER == 0 ]] && docker image inspect "$PREVIOUS_IMAGE" >/dev/null 2>&1; then ok "the previous image $PREVIOUS_IMAGE is there"
  else fail_check "The previous image $PREVIOUS_IMAGE is not there." "Roll back by hand with the release v$prev: $GUIDE_URL#roll-back-an-upgrade"; fi
  if [[ -n "$VOLUME_BACKUP" ]]; then
    if [[ -f "$VOLUME_BACKUP" ]]; then ok "the volume archive $VOLUME_BACKUP"; else fail_check "The volume archive $VOLUME_BACKUP is gone." "Roll back by hand from a backup of your own: $GUIDE_URL#roll-back-an-upgrade"; fi
  else
    ok "the server backup archive $ARCHIVE_BACKUP (in the data volume; the restore checks it first)"
  fi

  section "Plan"
  info "Roll the Separe in $INSTALL_DIR back from v${FROM_VERSION:-?} to v$prev:"
  info "- stop Separe, and restore $backup: every change since the upgrade is lost (content, users, settings)"
  info "- start the previous image $PREVIOUS_IMAGE and wait for /healthz on 127.0.0.1:$HOST_PORT"
  info "The folder keeps the newer release. The next upgrade ($forward) backs up the rolled-back data first."
  if [[ $DRY_RUN == 0 ]]; then
    if [[ $INTERACTIVE == 1 ]]; then confirm "Roll back and lose every change since the upgrade?" n || declined
    elif [[ $ASSUME_YES == 0 ]]; then usage_error "--rollback without a terminal needs --yes."; fi
  fi

  step "Stopping Separe"
  if [[ $DRY_RUN == 1 ]]; then would "docker compose stop separe in $INSTALL_DIR"
  else run "Stopping Separe" bash -c 'cd "$1" && docker compose stop separe' _ "$INSTALL_DIR"; ok "stopped"; fi
  step_done

  step "Restoring the backup"
  local sudo="sudo " again
  [[ $LOCAL == 0 ]] || sudo=""
  again="Separe is stopped. Start the newer version again with: cd $INSTALL_DIR && ${sudo}docker compose start separe"
  if [[ -n "$ARCHIVE_BACKUP" ]]; then
    local pass=()
    [[ -z "${SEPARE_BACKUP_PASSPHRASE:-}" ]] || pass=(-e SEPARE_BACKUP_PASSPHRASE)
    if [[ $DRY_RUN == 1 ]]; then would "SEPARE_IMAGE=$PREVIOUS_IMAGE docker compose run --rm --no-deps separe backup server restore $ARCHIVE_BACKUP --yes (the databases, Postgres too; the replaced files stay in /data/pre-restore-<time>/)"
    elif ! (cd "$INSTALL_DIR" && SEPARE_IMAGE="$PREVIOUS_IMAGE" docker compose run --rm --no-deps -T ${pass[@]+"${pass[@]}"} separe backup server restore "$ARCHIVE_BACKUP" --yes) >>"$LOG_FILE" 2>&1; then
      printf '\n%s--- last lines of %s ---%s\n' "$DIM" "$LOG_FILE" "$RESET" >&2
      tail -n 25 "$LOG_FILE" >&2 || true
      die "Restoring $ARCHIVE_BACKUP failed." "An encrypted archive needs its passphrase: SEPARE_BACKUP_PASSPHRASE=… in front of the command. $again"
    else ok "restored $ARCHIVE_BACKUP (the replaced files are in /data/pre-restore-<time>/)"; fi
  else
    if [[ $DRY_RUN == 1 ]]; then would "replace everything in the data volume with $VOLUME_BACKUP"
    else
      run "Restoring the data volume ($again)" bash -c 'cd "$1" && docker compose run --rm --no-deps -T --entrypoint sh separe -c "find /data -mindepth 1 -delete && tar xzf - -C /data" <"$2"' _ "$INSTALL_DIR" "$VOLUME_BACKUP"
      ok "restored the data volume from $VOLUME_BACKUP"
    fi
  fi
  step_done

  step "Starting the previous image"
  if [[ $DRY_RUN == 1 ]]; then
    would "SEPARE_IMAGE=$PREVIOUS_IMAGE docker compose up -d --no-build separe, and wait up to ${HEALTH_TIMEOUT}s for http://127.0.0.1:$HOST_PORT/healthz"
    step_done; printf '\n%sDry run: nothing was changed.%s\n' "$BOLD" "$RESET"; return 0
  fi
  run_long "Starting $PREVIOUS_IMAGE" bash -c 'cd "$1" && SEPARE_IMAGE="$2" docker compose up -d --no-build separe' _ "$INSTALL_DIR" "$PREVIOUS_IMAGE"
  local body=""
  body="$(healthz_wait)" || die "The previous version did not become healthy within ${HEALTH_TIMEOUT}s." "See: cd $INSTALL_DIR && docker compose logs separe"
  RUNNING_VERSION="$(sed -n 's/.*"version":"\([^"]*\)".*/\1/p' <<<"$body")"
  ok "Separe ${RUNNING_VERSION:-?} answers /healthz"
  step_done

  printf '\n%sSepare is rolled back.%s\n\n' "$BOLD$GREEN" "$RESET"
  say "  Rolled back: v${FROM_VERSION:-?} to v${RUNNING_VERSION:-$prev}, with the data of $backup"
  say "  Image:       $PREVIOUS_IMAGE runs until the next upgrade. A plain docker compose up -d would start the newer"
  say "               image on the rolled-back data without a backup: upgrade with the installer instead."
  say "  Go forward:  $forward (it backs up the rolled-back data first)"
  say "  Log:         $LOG_FILE (result: $RESULT_FILE)"
}

# ---------------------------------------------------------------- the result, rollback and exit

write_result() { # write_result <exit code>
  local rc="$1" json
  local ok=false; [[ $rc == 0 ]] && ok=true
  json="{\"ok\":$ok,\"exitCode\":$rc,\"action\":$(json_str "$( [[ $ACTION == install && $EXISTING == 1 ]] && echo upgrade || echo "$ACTION")")"
  json="$json,\"dryRun\":$([[ $DRY_RUN == 1 ]] && echo true || echo false),\"version\":$(json_or_null "${RUNNING_VERSION:-${TARGET_VERSION#v}}")"
  json="$json,\"previousVersion\":$(json_or_null "$([[ $EXISTING == 1 ]] && printf '%s' "$FROM_VERSION")")"
  json="$json,\"backup\":$(json_or_null "${ARCHIVE_BACKUP:-$VOLUME_BACKUP}")"
  json="$json,\"dir\":$(json_str "$INSTALL_DIR"),\"mode\":$(json_or_null "$MODE"),\"url\":$(json_or_null "$SITE_URL")"
  json="$json,\"studio\":$(json_or_null "${SITE_URL:+${SITE_URL%/}/admin/}"),\"https\":$(json_or_null "$HTTPS_STATE")"
  json="$json,\"httpsCause\":$(json_or_null "$HTTPS_CAUSE"),\"httpsHint\":$(json_or_null "$HTTPS_HINT")"
  json="$json,\"setupToken\":$(json_or_null "$SETUP_TOKEN"),\"secretKey\":$(json_str "SEPARE_SECRET_KEY in $INSTALL_DIR/.env")"
  json="$json,\"serverIps\":$(json_or_null "$SERVER_IPS"),\"hostTls\":$([[ $HOST_TLS == 1 ]] && echo true || echo false),\"rolledBack\":$(json_or_null "$ROLLED_BACK")"
  json="$json,\"behindProxy\":$([[ $BEHIND_PROXY == 1 ]] && echo true || echo false),\"upstream\":$(json_or_null "$([[ $BEHIND_PROXY == 1 ]] && echo "127.0.0.1:$HOST_PORT")")"
  if [[ -n "$CADDY_BLOCK" ]]; then json="$json,\"proxyConfig\":{\"caddy\":$(json_str "$CADDY_BLOCK"),\"nginx\":$(json_str "$NGINX_BLOCK")}"
  else json="$json,\"proxyConfig\":null"; fi
  json="$json,\"error\":$(json_or_null "${FAIL_MESSAGE:-}"),\"hint\":$(json_or_null "${FAIL_HINT:-}")"
  json="$json,\"log\":$(json_str "$LOG_FILE"),\"seconds\":$((SECONDS - T0)),\"steps\":[${TIMINGS}]}"
  if [[ $DRY_RUN == 0 && -n "${LOG_READY:-}" && $ACTION != purge ]]; then (umask 077; printf '%s\n' "$json" >"$RESULT_FILE") 2>/dev/null || true; fi
  if [[ $JSON == 1 ]]; then printf '%s\n' "$json" >&3; fi
}

# A failed fresh install removes what it created, so the same command can run again. Docker, the swap file, the
# firewall and Caddy's certificates (the caddy-data volume: Let's Encrypt limits) stay.
rollback() {
  [[ $EXISTING == 0 && $CHANGED == 1 && $DRY_RUN == 0 && $ACTION == install ]] || return 0
  printf '\n%sRolling back the new install%s\n' "$BOLD" "$RESET" >&2
  to_log "" "Rolling back"
  local dir
  for dir in "$INSTALL_DIR" "${STAGING:-}"; do
    [[ -n "$dir" && -f "$dir/docker-compose.yml" ]] || continue
    (cd "$dir" && docker compose down --remove-orphans) >>"$LOG_FILE" 2>&1 || true
  done
  docker rm -f separe-reach >/dev/null 2>&1 || true
  local v
  for v in $(compose_project_ids volumes); do
    [[ " $VOLUMES_BEFORE " == *" $v "* ]] && continue # not created by this run
    case "$v" in *caddy-data | *caddy-config) ;; *) docker volume rm "$v" >>"$LOG_FILE" 2>&1 || true ;; esac
  done
  rm -rf "$INSTALL_DIR" "$INSTALL_DIR.new" "$INSTALL_DIR.previous"
  if [[ $HOST_COMMAND_CREATED == 1 ]]; then rm -f "$HOST_COMMAND_FILE"; fi
  ROLLED_BACK="removed $INSTALL_DIR, the containers and the data volume; kept Docker, swap, firewall and Caddy's certificates"
  [[ $LOCAL == 0 ]] || ROLLED_BACK="removed $INSTALL_DIR, the containers and the data volume; kept Docker"
  printf '  %s\n  Run the same command again once the cause is fixed.\n' "$ROLLED_BACK" >&2
  to_log "  $ROLLED_BACK"
}

on_exit() {
  local rc=$?
  trap - EXIT
  if [[ -n "${STAGING:-}" && -d "$STAGING" && $rc == 0 ]]; then rm -rf "$STAGING"; fi
  if [[ $rc != 0 && $rc != 2 ]]; then rollback; fi
  if [[ -n "${STAGING:-}" && -d "$STAGING" ]]; then rm -rf "$STAGING"; fi
  if [[ $rc != 2 ]]; then write_result "$rc"; fi
  release_lock
  # TES-742: a purge leaves only the log; flock's lock file goes too (a run that starts now makes a new one).
  if [[ $ACTION == purge && $rc == 0 && $DRY_RUN == 0 ]]; then rm -f "$LOCK_FILE"; fi
  exit "$rc"
}

on_error() {
  printf '\n%serror%s The installer stopped at line %s. Log: %s\n' "$RED$BOLD" "$RESET" "$1" "$LOG_FILE" >&2
  to_log "error: stopped at line $1"
  FAIL_MESSAGE="${FAIL_MESSAGE:-The installer stopped at line $1}"
}

# ---------------------------------------------------------------- main

main() {
  init_settings
  init_colors
  # --json: the result alone on stdout (fd 3); everything else on stderr.
  local a; for a in "$@"; do [[ "$a" == --json ]] && JSON=1; done
  if [[ $JSON == 1 ]]; then exec 3>&1 1>&2; fi
  parse_args "$@"
  exec </dev/null # stdin is the curl pipe: questions read /dev/tty, and no command may eat the rest of the script
  detect_interactive
  trap on_exit EXIT # from here on, every exit writes the result (--json: also when not run as root)
  if [[ $ACTION == install ]]; then
    if [[ $DRY_RUN == 1 ]]; then printf '%sSepare installer: dry run, nothing is changed.%s\n' "$BOLD" "$RESET"
    elif [[ $INTERACTIVE == 1 ]]; then printf '%sSepare installer%s\n' "$BOLD" "$RESET"; fi
  fi
  detect_platform
  resolve_mode # this computer or a server; in a terminal on Linux, the wizard's first question
  resolve_names
  set_paths # by the Compose project: every install has its own log, result and backups
  check_public_source

  if [[ $DRY_RUN == 0 ]]; then
    if [[ $LOCAL == 0 ]]; then
      [[ $IS_ROOT == 1 ]] || die "Run the installer as root." "On a server: curl -fsSL https://separe.dev/install.sh | sudo bash. On your own computer: add --local (no root needed)."
    elif [[ $IS_ROOT == 1 && -n "${SUDO_USER:-}" ]]; then
      die "Run the installer without sudo on this computer." "curl -fsSL https://separe.dev/install.sh | bash (Separe then runs as $SUDO_USER, in their home folder)"
    else
      (umask 077; mkdir -p "$(dirname "$LOG_FILE")") && chmod 700 "$(dirname "$LOG_FILE")"
    fi
    take_lock
    touch "$LOG_FILE" && chmod 600 "$LOG_FILE"
    LOG_READY=1
    to_log "" "=== Separe installer $(date -u +%Y-%m-%dT%H:%M:%SZ): $* ==="
    trap 'on_error $LINENO' ERR
  fi
  if [[ $ACTION == rollback ]]; then do_rollback; return 0; fi
  if [[ $ACTION != install ]]; then do_uninstall; return 0; fi

  read_existing
  gather_inputs

  STEPS=6
  [[ $LOCAL == 0 ]] || STEPS=5 # no Docker step
  preflight
  detect_running
  resolve_target
  check_upgrade_direction
  resolve_from
  [[ $NEED_SWAP == 1 ]] && STEPS=$((STEPS + 1))
  [[ $FIREWALL == 1 ]] && STEPS=$((STEPS + 1))
  [[ $EXISTING == 1 ]] && STEPS=$((STEPS + 1))
  [[ $EXISTING == 0 && $MODE == domain && $SKIP_DNS == 0 ]] && STEPS=$((STEPS + 1))
  [[ $BEHIND_PROXY == 1 ]] && STEPS=$((STEPS + 1))
  print_plan
  if [[ $INTERACTIVE == 1 && $DRY_RUN == 0 ]]; then
    printf '\n' >/dev/tty
    confirm "Continue?" y || declined
  fi

  if [[ $NEED_SWAP == 1 ]]; then add_swap; fi
  if [[ $LOCAL == 0 ]]; then install_docker; fi
  if [[ $FIREWALL == 1 ]]; then enable_firewall; fi
  check_reachability
  fetch_source
  prepare_env
  build_image
  backup_existing
  start_separe
  wait_healthy
  check_proxy
  summary
}

main "$@"
