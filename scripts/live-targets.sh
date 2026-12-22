#!/usr/bin/env bash
# TES-531: the backup targets against real protocol servers, in throwaway Docker containers. Starts an SFTP server, an
# FTPS server and an S3 server (pinned images, ports on 127.0.0.1 only), writes an rclone config with a local and an
# SFTP remote, runs test/backup-targets-live.test.ts against them, and removes the containers and the temporary
# directory again, also when the run fails or is interrupted. Throwaway passwords and keys are made per run and never
# leave the temporary directory.
#
#   scripts/live-targets.sh                    run the checks (needs docker and rclone on the PATH)
#   scripts/live-targets.sh --remove-images    also remove the three images afterwards
#   scripts/live-targets.sh --only 's3: policy'    only the tests with this in their name (a regular expression)
#   RCLONE=/path/to/rclone scripts/live-targets.sh
#
# Ports: 2222 (SFTP), 2121 and 21000-21010 (FTPS), 18333 (S3). Nothing else on the machine is touched: only the
# containers this run started are removed (with their anonymous volumes), never with a prune.
set -euo pipefail

SFTP_IMAGE='atmoz/sftp:alpine@sha256:c5fb9e4beb8b7054a4c0b65c5e11df47cc20da95ad6002e88aecff62bab06372'
FTP_IMAGE='delfer/alpine-ftp-server:latest@sha256:b27013e7436cea343826ba7edb77aa3a8b2d22df14e366b82d10a3b0b5ecc880'
S3_IMAGE='chrislusf/seaweedfs:3.80'
REMOVE_IMAGES=0
ONLY='.'
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remove-images) REMOVE_IMAGES=1 ;;
    --only) ONLY="${2:?--only needs a part of a test name}"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo "docker is not installed" >&2; exit 2; }
RCLONE="${RCLONE:-$(command -v rclone || true)}"
[[ -x "$RCLONE" ]] || { echo "rclone is not on the PATH (or set RCLONE=/path/to/rclone): https://rclone.org/install/" >&2; exit 2; }
for p in 2222 2121 18333; do
  if lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1; then echo "port $p is in use" >&2; exit 2; fi
done

RUN="separe-live-$$"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/separe-live-targets.XXXXXX")"
CONTAINERS=()
cleanup() {
  local code=$?
  for c in "${CONTAINERS[@]:-}"; do [[ -n "$c" ]] && docker rm -f -v "$c" >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
  if [[ $REMOVE_IMAGES == 1 ]]; then docker image rm "$SFTP_IMAGE" "$FTP_IMAGE" "$S3_IMAGE" >/dev/null 2>&1 || true; fi
  exit $code
}
trap cleanup EXIT INT TERM

PASSWORD="$(openssl rand -hex 12)"
S3_KEY="live$(openssl rand -hex 6)"
S3_SECRET="$(openssl rand -hex 20)"
PEM_PASS="$(openssl rand -hex 8)"
mkdir -p "$WORK/keys" "$WORK/certs" "$WORK/local"
ssh-keygen -q -t ed25519 -N '' -f "$WORK/ed" -C separe-live
ssh-keygen -q -t rsa -b 2048 -m PEM -N "$PEM_PASS" -f "$WORK/rsa" -C separe-live
cp "$WORK/ed.pub" "$WORK/keys/ed.pub"; cp "$WORK/rsa.pub" "$WORK/keys/rsa.pub"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' -keyout "$WORK/certs/key.pem" -out "$WORK/certs/cert.pem" 2>/dev/null
cat > "$WORK/s3.json" <<JSON
{ "identities": [{ "name": "separe", "credentials": [{ "accessKey": "$S3_KEY", "secretKey": "$S3_SECRET" }], "actions": ["Admin", "Read", "Write", "List", "Tagging"] }] }
JSON
chmod -R a+rX "$WORK"

start() { local name="$1"; shift; docker run -d --name "$name" --label separe.live-targets="$RUN" "$@" >/dev/null; CONTAINERS+=("$name"); }
start "$RUN-sftp" -p 127.0.0.1:2222:22 -v "$WORK/keys:/home/bk/.ssh/keys:ro" "$SFTP_IMAGE" "bk:$PASSWORD:1001::backups"
start "$RUN-ftp" -p 127.0.0.1:2121:21 -p 127.0.0.1:21000-21010:21000-21010 -e "USERS=bk|$PASSWORD" -e ADDRESS=127.0.0.1 \
  -e MIN_PORT=21000 -e MAX_PORT=21010 -e TLS_CERT=/certs/cert.pem -e TLS_KEY=/certs/key.pem -v "$WORK/certs:/certs:ro" "$FTP_IMAGE"
start "$RUN-s3" -p 127.0.0.1:18333:8333 -v "$WORK/s3.json:/etc/seaweedfs/s3.json:ro" "$S3_IMAGE" \
  server -dir=/data -s3 -s3.port=8333 -s3.config=/etc/seaweedfs/s3.json -master.volumeSizeLimitMB=64 -volume.max=8

wait_port() { for _ in $(seq 1 60); do nc -z 127.0.0.1 "$1" 2>/dev/null && return 0; sleep 1; done; echo "port $1 did not open" >&2; docker logs "$2" | tail -20 >&2; exit 1; }
wait_port 2222 "$RUN-sftp"; wait_port 2121 "$RUN-ftp"; wait_port 18333 "$RUN-s3"

# The rclone config of the rclone kind: a local remote and an SFTP remote (the same SFTP server).
cat > "$WORK/rclone.conf" <<CONF
[t531local]
type = local

[t531sftp]
type = sftp
host = 127.0.0.1
port = 2222
user = bk
pass = $("$RCLONE" obscure "$PASSWORD")
CONF
# The bucket (SeaweedFS takes a few seconds before its S3 API answers).
export RCLONE_CONFIG_LIVES3_TYPE=s3 RCLONE_CONFIG_LIVES3_PROVIDER=SeaweedFS RCLONE_CONFIG_LIVES3_ENDPOINT=http://127.0.0.1:18333 \
  RCLONE_CONFIG_LIVES3_ACCESS_KEY_ID="$S3_KEY" RCLONE_CONFIG_LIVES3_SECRET_ACCESS_KEY="$S3_SECRET"
for i in $(seq 1 30); do "$RCLONE" --config /dev/null mkdir lives3:separe-live 2>/dev/null && break; sleep 2; [[ $i == 30 ]] && { echo "the S3 bucket could not be created" >&2; exit 1; }; done
unset RCLONE_CONFIG_LIVES3_TYPE RCLONE_CONFIG_LIVES3_PROVIDER RCLONE_CONFIG_LIVES3_ENDPOINT RCLONE_CONFIG_LIVES3_ACCESS_KEY_ID RCLONE_CONFIG_LIVES3_SECRET_ACCESS_KEY

PATH="$(dirname "$RCLONE"):$PATH" SEPARE_LIVE_TARGETS=1 SEPARE_LIVE_PASSWORD="$PASSWORD" \
  SEPARE_LIVE_SSH_KEY="$WORK/ed" SEPARE_LIVE_SSH_PEM_KEY="$WORK/rsa" SEPARE_LIVE_SSH_PEM_PASSPHRASE="$PEM_PASS" \
  SEPARE_LIVE_S3_ACCESS_KEY="$S3_KEY" SEPARE_LIVE_S3_SECRET_KEY="$S3_SECRET" \
  SEPARE_LIVE_RCLONE_CONFIG="$WORK/rclone.conf" SEPARE_LIVE_RCLONE_LOCAL="$WORK/local" \
  node --test --test-concurrency=1 --test-name-pattern="$ONLY" test/backup-targets-live.test.ts
