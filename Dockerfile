# Separe CMS: multi-stage image (TES-003), built from the @separecms/server package (AA 0.21). Build: docker build -t separe .   Run: see docker-compose.yml and
# docs/self-hosting/deployment.md#docker. Multi-arch (linux/amd64, linux/arm64): each platform installs its own sharp binary.
# TES-529: plain Dockerfile syntax, so every builder takes it: BuildKit, the legacy builder, kaniko (DigitalOcean App
# Platform), Railway, CapRover before 1.15. No `# syntax=` line (no frontend image to pull), no `RUN --mount`; each
# `npm ci` comes right after the COPY of its lockfile, so the layer cache skips it until the lockfile changes.
# The base image is pinned to an exact Node.js and Debian release (scripts/check-docker-context.mjs refuses a floating
# tag). Update it with each Node.js 24 security release; pin a digest too with --build-arg NODE_IMAGE=node:<tag>@sha256:<digest>.
ARG NODE_IMAGE=node:24.22.2-bookworm-slim

# ---- Studio: Vite build of admin/ (dev dependencies only live in this stage)
FROM ${NODE_IMAGE} AS studio
WORKDIR /app/admin
COPY admin/package.json admin/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY admin/ ./
# The Studio imports pure server modules through aliases (admin/tsconfig.app.json, admin/vite.config.ts):
# @separecms/permalinks → src/i18n, @separecms/fields → src/schema/fields/shared, @separecms/media-kinds → src/media/kinds.ts,
# @separecms/automations → src/automations/definition/types.ts (types only, TES-281), @separecms/groq-format → src/query/format.ts (TES-358), @separecms/embed → sdk/embed.js (TES-388), @separecms/countries → sdk/countries.js (TES-445),
# @separecms/schema-builder → src/schema/builder.ts (the Schema screen's wizard) with what it imports: src/schema/code.ts, src/lib/json.ts, sdk/forms.js,
# @separecms/type-editor → src/schema/type-editor.ts (TES-480: the type builder's model; it imports builder.ts),
# @separecms/pt-diff → src/content/pt-diff.ts (TES-482 N4: the history's rich-text diff; it imports src/lib/json.ts),
# @separecms/automation-diff → src/automations/definition/diff.ts (TES-774: what changed between automation versions; it imports src/lib/json.ts),
# @separecms/automation-values → src/automations/definition/values.ts (TES-857: placeholders and condition rules of the no-code editor; it imports src/lib/json.ts),
# @separecms/editor-layout → src/editor/layout.ts (the article layout and the editor's panels; it imports type-options.ts, groups.ts and title.ts).
# Keep this list in sync with those aliases; scripts/check-docker-context.mjs fails CI when it drifts.
# The SDK's typings are the plugin API and the schema types (@separecms/studio → sdk/studio.d.ts); they name each other.
COPY sdk /app/sdk
# The names of the optional modules (@separecms/module-names, types only).
COPY src/module-names.ts /app/src/module-names.ts
COPY src/i18n /app/src/i18n
COPY src/schema/fields/shared /app/src/schema/fields/shared
COPY src/media/kinds.ts /app/src/media/kinds.ts
COPY src/automations/definition/types.ts /app/src/automations/definition/types.ts
COPY src/automations/definition/diff.ts /app/src/automations/definition/diff.ts
COPY src/automations/definition/values.ts /app/src/automations/definition/values.ts
COPY src/query/format.ts /app/src/query/format.ts
COPY src/query/filter-ops.ts /app/src/query/filter-ops.ts
COPY src/ai/goals/rules.ts /app/src/ai/goals/rules.ts
COPY src/schema/builder.ts /app/src/schema/builder.ts
COPY src/schema/byline.ts /app/src/schema/byline.ts
# Types only: byline.ts and type-editor.ts name the schema's types, which name these (the Studio's tsc needs the files).
COPY src/schema/types.ts /app/src/schema/types.ts
COPY src/forms/types.ts /app/src/forms/types.ts
COPY src/editor/expand.ts /app/src/editor/expand.ts
COPY src/schema/type-editor.ts /app/src/schema/type-editor.ts
# The editor layout (the alias @separecms/editor-layout; the type builder's model imports it and its checks).
COPY src/schema/type-editor-layout.ts /app/src/schema/type-editor-layout.ts
COPY src/editor/layout.ts /app/src/editor/layout.ts
# TES-1004: which field names a type's documents (permalinks.ts, layout.ts and the Studio's lib/title-field.ts import it).
COPY src/schema/title.ts /app/src/schema/title.ts
COPY src/editor/meta-layout.ts /app/src/editor/meta-layout.ts
# TES-858, TES-859: a field's tabs and its privacy (the alias @separecms/groups; type-editor.ts and diff-type.ts import it).
COPY src/schema/groups.ts /app/src/schema/groups.ts
# TES-758: the type builder counts its changes with the save review's comparison.
COPY src/schema/diff-type.ts /app/src/schema/diff-type.ts
# TES-750: the type builder reads Required, the featured image and the corrections log by the server's own rules.
COPY src/schema/rules.ts /app/src/schema/rules.ts
COPY src/schema/type-options.ts /app/src/schema/type-options.ts
COPY src/lib/names.ts /app/src/lib/names.ts
COPY src/schema/pagebuilder.ts /app/src/schema/pagebuilder.ts
COPY src/content/pt-diff.ts /app/src/content/pt-diff.ts
COPY src/schema/code.ts /app/src/schema/code.ts
COPY src/lib/json.ts /app/src/lib/json.ts
RUN npm run build

# ---- Packages (AA 0.21): compile the server and the client to JavaScript and pack them, exactly as for npm
# (scripts/pack.mjs). The image then runs the @separecms/server package, not the repository sources.
# The COPY lines are pack.mjs INPUTS; scripts/check-docker-context.mjs fails when they drift.
FROM ${NODE_IMAGE} AS pack
WORKDIR /repo
COPY package.json package-lock.json ./
# Dev dependencies too: tsc compiles the TypeScript (the native compiler of this platform comes from the lockfile).
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY tsconfig.json tsconfig.build.json LICENSE LICENSING.md TRADEMARKS.md CLA.md THIRD-PARTY-NOTICES.md README.md CHANGELOG.md CONTRIBUTING.md SECURITY.md AGENTS.md ./
COPY packages ./packages
COPY scripts/pack.mjs ./scripts/pack.mjs
COPY src ./src
COPY sdk ./sdk
COPY plugins ./plugins
COPY docs ./docs
COPY skills ./skills
COPY brand ./brand
COPY --from=studio /app/admin/dist ./admin/dist
RUN node scripts/pack.mjs --out /pack

# ---- Server: @separecms/server and separe from those tarballs, production dependencies only (hono, @hono/node-server,
# graphql, oauth4webapi, sharp with its prebuilt libvips for this platform), plus the optional Postgres driver `pg` (not a dependency of the
# package; loaded only with SEPARE_DATABASE_URL, docs/self-hosting/storage.md) and the share card renderer `satori`
# (a dependency of the built-in SEO plugin, plugins/seo/package.json; imported on the first share image only; its source maps, 20 MB, stay out)
FROM ${NODE_IMAGE} AS deps
ARG PG_VERSION=8.16.3
# The version plugins/seo/cards/render.js names (SATORI_VERSION), exactly
ARG SATORI_VERSION=0.67.1
WORKDIR /app
COPY --from=pack /pack/*.tgz /pack/
RUN echo '{ "name": "separe-image", "private": true, "type": "module" }' > package.json \
 && npm install --omit=dev --no-audit --no-fund /pack/separe-[0-9]*.tgz /pack/separe-server-*.tgz pg@${PG_VERSION} satori@${SATORI_VERSION} \
 && find node_modules/satori -name '*.map' -delete \
 && node -e "require('sharp'); require('pg'); require('satori')" \
 && test -f node_modules/@separecms/server/src/cli.js # fail the build if sharp has no binary for this platform or pg is missing

# ---- rclone (TES-442): the engine of the SFTP, FTP/FTPS, WebDAV, SMB and rclone backup targets. The official release
# package for this platform (BuildKit sets TARGETARCH), checked against the SHA-256 the rclone project publishes in
# https://downloads.rclone.org/v<version>/SHA256SUMS; only the static binary goes into the image. The ARGs avoid the
# RCLONE_ prefix, which rclone reads as flags. To update: set the version and both sums from that file (and
# RCLONE_IMAGE_VERSION in src/dataops/targets/rclone.ts), build, and run `docker run --rm --entrypoint rclone <image> version`.
# rclone (Go) verifies TLS (FTPS, WebDAV over HTTPS) with /etc/ssl/certs/ca-certificates.crt: written here from the
# Mozilla roots Node.js ships, instead of the ca-certificates package (which brings OpenSSL, 9 MB).
FROM ${NODE_IMAGE} AS rclone
ARG PINNED_RCLONE_VERSION=1.75.2
ARG PINNED_RCLONE_SHA256_AMD64=efbfe852181f7191eb3c9043ed1ab49c9b2d0ba045c61c926a5da111c939ec5c
ARG PINNED_RCLONE_SHA256_ARM64=b8ba161d5c837206fad79ff1aabf0a81aa02a5fb164cdbc0ff5db4160aecd278
ARG TARGETARCH
WORKDIR /rclone
RUN arch="${TARGETARCH:-$(dpkg --print-architecture)}" \
 && case "$arch" in amd64) sum="$PINNED_RCLONE_SHA256_AMD64" ;; arm64) sum="$PINNED_RCLONE_SHA256_ARM64" ;; *) echo "rclone: no release pinned for $arch" >&2; exit 1 ;; esac \
 && node -e "fetch(process.argv[1]).then(async (r) => { if (!r.ok) throw new Error(r.status + ' ' + r.url); require('node:fs').writeFileSync('rclone.deb', Buffer.from(await r.arrayBuffer())) })" \
      "https://downloads.rclone.org/v${PINNED_RCLONE_VERSION}/rclone-v${PINNED_RCLONE_VERSION}-linux-${arch}.deb" \
 && echo "$sum  rclone.deb" | sha256sum -c - \
 && dpkg-deb -x rclone.deb pkg \
 && install -m 0755 pkg/usr/bin/rclone /rclone/rclone \
 && rm -rf pkg rclone.deb \
 && /rclone/rclone version \
 && node -p "require('node:tls').rootCertificates.join('\\n')" > /rclone/ca-certificates.crt

# ---- Runtime: the installed packages only (node_modules/@separecms/server, node_modules/separe and their dependencies)
# TES-529: no SEPARE_PORT here, so a platform's PORT works (Render, Railway, Heroku): SEPARE_PORT, else PORT, else 4400.
# SEPARE_RUN_AS: the process starts as root and switches to node (1000:1000) before anything else runs (src/setup/run-as.ts).
# XDG_CACHE_HOME (TES-745): sharp's own fontconfig does not use the system cache built below and writes its cache to
# $XDG_CACHE_HOME/fontconfig. Under $HOME on the read-only root filesystem it printed "Fontconfig error: No writable
# cache directories" on every start and every `docker compose run`; /tmp is a writable tmpfs in docker-compose.yml.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    SEPARE_HOST=0.0.0.0 \
    SEPARE_DATA_DIR=/data \
    SEPARE_RUN_AS=1000:1000 \
    HOME=/home/node \
    XDG_CACHE_HOME=/tmp/.cache \
    PATH=/app/node_modules/.bin:$PATH
WORKDIR /app
# A font and a fontconfig setup for sharp's SVG rasterizer (the demo's images and section previews contain text); the font
# cache is built here, so a read-only root filesystem works. npm, npx, corepack and yarn are removed: the server never runs
# them, and they are the largest source of scanner findings in the base image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./package.json
COPY --from=rclone /rclone/rclone /usr/local/bin/rclone
COPY --from=rclone /rclone/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# /data holds separe.db, blobs/, cache/ and (without SEPARE_SECRET_KEY) secret.key; owned by the unprivileged "node"
# user (uid 1000, gid 1000) of the base image, mode 0700. A new named volume copies this ownership. TES-529: a volume
# that belongs to someone else (Railway and Easypanel mount them as root, a bind mount of a root-owned directory) is
# given to node at the start, as long as the container starts as root. Everything else in the image belongs to root
# and is read-only for the server.
# No USER line: the container starts as root, and the server switches to SEPARE_RUN_AS on its first line. Run it as
# node from the start with `--user 1000:1000` (the Compose file does, with no capabilities); then /data must be node's.
# No VOLUME line (TES-529: Railway refuses it, Heroku ignores it): Compose and the platforms declare the volume.
RUN mkdir -p /data && chown node:node /data && chmod 0700 /data
EXPOSE 4400
# /healthz answers {ok, mode, database, version}: no secrets, no paths. The probe prints nothing.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.SEPARE_PORT||process.env.PORT||4400)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Node is PID 1 and handles SIGTERM itself (src/cli.ts: stops the workers, closes the database, exits 0). Compose adds
# `init: true` so child processes are reaped as well.
STOPSIGNAL SIGTERM
# Any CLI command works: docker run --rm -v separe-data:/data <image> demo | backup create …; inside a running
# container `separe-server <command>` (and `separe`, which hands over to it) are on the PATH.
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "/app/node_modules/@separecms/server/src/cli.js"]
CMD ["serve"]
