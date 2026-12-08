// Importing this file turns every optional module on by default for the apps a test file creates. The product default
// is `ai`, `forms`, `discussions` and `type_locks` (src/modules.ts DEFAULT_ON); a stored instance setting still wins over this default.
import { MODULES, setModuleDefaults } from '../src/modules.ts'

setModuleDefaults([...MODULES])
