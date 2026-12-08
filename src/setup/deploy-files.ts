// WS-O (onboarding): deployment files `separe init --with docker,caddy,nginx,systemd` writes next to the .env, with safe defaults:
// loopback-only ports, a TLS reverse proxy, a sandboxed systemd unit. Guide: docs/self-hosting/install-and-configure.md#deployment-files
// and docs/self-hosting/deployment.md.
import { relative, resolve } from 'node:path'

export type DeployKind = 'docker' | 'systemd' | 'caddy' | 'nginx'
export const DEPLOY_KINDS: DeployKind[] = ['docker', 'systemd', 'caddy', 'nginx']

export interface DeployInput {
  /** Directory the files are written to (the project directory with the .env). */
  dir: string
  /** The Separe installation (a checkout, or node_modules/@separecms/server): systemd runs its CLI. */
  separeRoot: string
  /** AA (0.21): the server CLI module systemd starts (default `<separeRoot>/src/cli.ts`; src/cli.js in @separecms/server). */
  cli?: string
  /** AA (0.21): Compose builds the image from separeRoot (a checkout has the Dockerfile; default true). */
  dockerfile?: boolean
  port: number
  publicUrl: string
  /** Hostname for TLS (Caddy, nginx); from the public URL when it is https. */
  domain?: string
  /** Docker Compose: include a Postgres service (SEPARE_DATABASE_URL then points at it). */
  postgres?: boolean
  /** TES-450: the server runs in Docker Compose, so a proxy on the host reaches it from a private address. */
  docker?: boolean
  /** systemd: the data directory and the user the service runs as. */
  dataDir: string
  user?: string
}

export function domainOf(publicUrl: string): string | undefined {
  try { const u = new URL(publicUrl); return u.protocol === 'https:' ? u.hostname : undefined } catch { return undefined }
}

export function dockerCompose(i: DeployInput): string {
  const build = relative(resolve(i.dir), resolve(i.separeRoot)) || '.'
  const services: string[] = []
  // Without a checkout (@separecms/server from npm) there is no Dockerfile here: build the image from a Separe checkout
  // (docker build -t separe:local <checkout>) or set SEPARE_IMAGE to an image you built.
  services.push(`  separe:
    image: \${SEPARE_IMAGE:-separe:local}${i.dockerfile === false ? '            # build it in a Separe checkout: docker build -t separe:local .' : `
    build: ${JSON.stringify(build)}             # the Separe repository; or set SEPARE_IMAGE and use --no-build`}
    restart: unless-stopped
    init: true
    # The image starts as root and switches to node itself; here it is node from the start (no capabilities needed).
    user: "1000:1000"
    env_file:
      - path: .env
        required: true
    environment:
      SEPARE_PUBLIC_URL: \${SEPARE_PUBLIC_URL:-http://localhost:${i.port}}
      # Fixed inside the container, whatever .env says.
      SEPARE_HOST: 0.0.0.0
      SEPARE_PORT: "4400"
      SEPARE_DATA_DIR: /data
      # Docker starts Separe again after it exits (restart: unless-stopped): a restore from the Studio restarts it (TES-441).
      SEPARE_SUPERVISED: docker
    ports:
      # Loopback only: put a TLS reverse proxy in front (Caddyfile / nginx.conf from separe init --with caddy or nginx).
      - "127.0.0.1:\${SEPARE_HOST_PORT:-${i.port}}:4400"
    volumes:
      - separe-data:/data
    # Hardening: read-only root filesystem (writes go to /data and /tmp), no Linux capabilities, no privilege gain.
    read_only: true
    tmpfs:
      - /tmp:size=256m,mode=1777
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    logging: *logging
    stop_grace_period: 20s${i.postgres ? `
    depends_on:
      postgres:
        condition: service_healthy` : ''}`)
  if (i.postgres) services.push(`  postgres:
    image: postgres:17.11
    restart: unless-stopped
    environment:
      POSTGRES_USER: separe
      POSTGRES_PASSWORD: \${SEPARE_POSTGRES_PASSWORD:?set SEPARE_POSTGRES_PASSWORD in .env}
      POSTGRES_DB: separe
    volumes:
      - postgres-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U separe -d separe"]
      interval: 5s
      timeout: 3s
      retries: 20
    # The entrypoint fixes the data directory's owner and switches to the postgres user: these capabilities only.
    cap_drop: [ALL]
    cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID]
    security_opt: ["no-new-privileges:true"]
    logging: *logging
    # Not published on the host: Separe reaches it as postgres:5432.`)
  const volumes = ['  separe-data:', ...(i.postgres ? ['  postgres-data:'] : [])]
  return `# Separe with Docker Compose, written by \`separe init\`. Guide: docs/self-hosting/deployment.md#docker
#
#   docker compose up -d --build      # build the image from the Separe repository and start
#   docker compose logs separe       # first-run messages (the setup token is in .env, not in the log)
#   separe doctor                    # check the configuration
name: separe

x-logging: &logging
  driver: json-file
  options:
    max-size: "10m"
    max-file: "5"

services:
${services.join('\n\n')}

volumes:
${volumes.join('\n')}
`
}

export function systemdUnit(i: DeployInput): string {
  const root = resolve(i.separeRoot)
  const user = i.user ?? 'separe'
  return `# Separe as a systemd service, written by \`separe init\`. Guide: docs/self-hosting/deployment.md#systemd
#   sudo cp separe.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now separe
#   journalctl -u separe -f
[Unit]
Description=Separe CMS
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${user}
Group=${user}
WorkingDirectory=${resolve(i.dir)}
# Variables come from .env in the working directory (mode 0600, readable by ${user} only).
EnvironmentFile=${resolve(i.dir, '.env')}
Environment=NODE_ENV=production
Environment=SEPARE_HOST=127.0.0.1
# Restart=on-failure below starts Separe again after it exits with code 75: a restore from the Studio uses that (TES-441).
Environment=SEPARE_SUPERVISED=systemd
ExecStart=/usr/bin/env node --disable-warning=ExperimentalWarning ${i.cli ? resolve(i.cli) : `${root}/src/cli.ts`} serve
Restart=on-failure
RestartSec=5
TimeoutStopSec=20

# Sandboxing: read-only system, private /tmp, writes only to the data directory.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=${resolve(i.dataDir)}
UMask=0077

[Install]
WantedBy=multi-user.target
`
}

/** What `separe init` writes as SEPARE_TRUSTED_PROXIES behind a proxy: Docker's port forward arrives from the bridge gateway. */
const trustedProxies = (i: DeployInput) => (i.docker ? 'private' : 'loopback')

export function caddyfile(i: DeployInput): string {
  const domain = i.domain ?? domainOf(i.publicUrl) ?? 'cms.example.com'
  return `# Caddy in front of Separe, written by \`separe init\`: automatic HTTPS for ${domain}.
# Set SEPARE_PUBLIC_URL=https://${domain} and SEPARE_TRUSTED_PROXIES=${trustedProxies(i)} in .env. Guide: docs/self-hosting/deployment.md
${domain} {
	encode zstd gzip
	# Uploads up to the media limits (SEPARE_MAX_FILE_MB, default 200).
	request_body {
		max_size 256MB
	}
	reverse_proxy 127.0.0.1:${i.port} {
		# Live updates and the MCP endpoint stream responses.
		flush_interval -1
	}
}
`
}

export function nginxConf(i: DeployInput): string {
  const domain = i.domain ?? domainOf(i.publicUrl) ?? 'cms.example.com'
  return `# nginx in front of Separe, written by \`separe init\`. Certificates: certbot --nginx -d ${domain}
# Set SEPARE_PUBLIC_URL=https://${domain} and SEPARE_TRUSTED_PROXIES=${trustedProxies(i)} in .env. Guide: docs/self-hosting/deployment.md
server {
    listen 80;
    listen [::]:80;
    server_name ${domain};
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name ${domain};

    ssl_certificate     /etc/letsencrypt/live/${domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${domain}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    client_max_body_size 256m;

    location / {
        proxy_pass http://127.0.0.1:${i.port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # Live updates (Server-Sent Events) and MCP stream: no buffering, long reads.
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
`
}

export function deployFiles(kinds: DeployKind[], i: DeployInput): { file: string; content: string; description: string }[] {
  const out: { file: string; content: string; description: string }[] = []
  i = { ...i, docker: i.docker ?? kinds.includes('docker') }
  if (kinds.includes('docker')) out.push({ file: 'docker-compose.yml', content: dockerCompose(i), description: `Docker Compose: Separe${i.postgres ? ' + Postgres' : ''}, port ${i.port} on 127.0.0.1` })
  if (kinds.includes('systemd')) out.push({ file: 'separe.service', content: systemdUnit(i), description: 'systemd unit (sandboxed, runs as user separe)' })
  if (kinds.includes('caddy')) out.push({ file: 'Caddyfile', content: caddyfile(i), description: `Caddy reverse proxy with automatic HTTPS for ${i.domain ?? domainOf(i.publicUrl) ?? 'cms.example.com'}` })
  if (kinds.includes('nginx')) out.push({ file: 'nginx.conf', content: nginxConf(i), description: `nginx reverse proxy for ${i.domain ?? domainOf(i.publicUrl) ?? 'cms.example.com'}` })
  return out
}
