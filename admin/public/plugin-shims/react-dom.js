// Separe Studio shared module for runtime-loaded plugins (see the import map in index.html). Do not bundle React into plugins.
const M = globalThis.__SEPARE_STUDIO__?.reactDom
if (!M) throw new Error("Separe Studio shared modules are not initialised yet")
export default M
export const { createPortal, flushSync, preconnect, prefetchDNS, preinit, preinitModule, preload, preloadModule, requestFormReset, useFormState, useFormStatus, version } = M
