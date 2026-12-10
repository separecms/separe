// WS-O (onboarding): imported first by src/cli.ts, so every `separe` command sees the .env that `separe init`
// wrote (in the current directory, or SEPARE_ENV_FILE; `SEPARE_ENV_FILE=none` turns it off) before any module reads
// the environment. Variables already set in the environment win. `separe init` reads no .env (it writes one).
// TES-746: a website-side command (schema, typegen, documents, login, …; the commands the client CLI runs) reads
// ./.env.local first, as the client CLI does, so `npx separe …` in a server directory finds the same SEPARE_TOKEN.
import { loadEnvFile } from './env-file.ts'
import { loadSiteEnvFiles } from '../../sdk/cli/env-file.ts'
import { readsSiteEnv } from '../../sdk/cli/commands.ts'
import { rememberEnvFile } from './env-origin.ts'

const cmd = process.argv[2] ?? 'help'
export const loadedEnv = cmd === 'init' || cmd === 'help' || cmd === '--help' || cmd === '-h' ? null
  : readsSiteEnv(process.argv.slice(2)) ? loadSiteEnvFiles() : loadEnvFile()
rememberEnvFile(loadedEnv) // TES-758: the setup wizard says whether its token came from this file
