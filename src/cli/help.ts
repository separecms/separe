// TES-814: help pages in the server CLI. The renderer and the client commands' pages live in sdk/cli/ (the separe
// package); the server-only pages join them here, so a command module in src/ imports helpText from this file.
import { registerHelpPages } from '../../sdk/cli/help.ts'
import { SERVER_HELP_PAGES } from './help-pages.ts'

registerHelpPages(SERVER_HELP_PAGES)

export { helpText } from '../../sdk/cli/help.ts'
