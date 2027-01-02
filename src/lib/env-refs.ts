// Settings that name a variable of the server: the refusal everybody but an instance admin gets. A file of its own, so the
// settings of every area can import it without the content model.
import { SepareError } from './errors.ts'

export const envReferenceForbidden = (paths: string[]) => new SepareError(403, 'env_reference_forbidden', `Only an instance admin may set environment references (${paths.slice(0, 5).join(', ')})`, {
  details: { paths }, hint: 'Ask an instance admin to set them (they name variables of the server, whose values the project then sends out). Leave them as they are, or out of the change, to save the rest',
})
