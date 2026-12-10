// AA (0.21): the server side of the CLI (see sdk/cli/local-backend.ts). Importing this module registers the server
// modules that commands use without --url, and the engine (typegen, schema code) that the MIT
// client CLI must not contain; src/cli.ts imports it first. Tests that drive a command module in local mode import it
// too. Never import this from a module the client CLI (sdk/cli/client.ts) reaches: scripts/pack.mjs fails on it.
import { registerLocalServer } from '../../sdk/cli/local-backend.ts'
import * as self from './local-server.ts'

export { App } from '../server/context.ts'
export { loadConfig } from '../config.ts'
export { createHttpApp } from '../server/http.ts'
export { callApi } from '../mcp/dispatch.ts'
export { resolveAccess } from '../auth/permissions.ts'
export { systemCtx } from '../dataops/core.ts'
export { structureService } from '../structure/service.ts'
export { Dashboards, projectPlace } from '../dashboards/service.ts' // TES-725 (0.135): `dashboard` of separe schema deploy
export { systemAccess } from '../dataops/core.ts'
export { schemaJsonSchema } from '../schema/jsonschema.ts'
export { firewall } from '../firewall/index.ts'
export { block as blockClient, unblock as unblockClient, blockInput, allBans } from '../security/block.ts' // TES-767: separe firewall block | unblock | bans
export { localProjectId } from './local.ts'
// The engine: AGPL code the client CLI reaches only through localServer() or localEngine() (LICENSING.md).
export { generateTypes } from '../schema/typegen.ts'
export { generateQueryTypes } from '../query/typegen.ts'
export { schemaToCode } from '../schema/code.ts'
export { resolvePluginEntry } from '../plugins/config.ts'
export { importAcfCli } from './acf.ts'

registerLocalServer(self)
