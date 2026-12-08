// Separe Studio shared module for runtime-loaded plugins (see the import map in index.html). Do not bundle React into plugins.
const M = globalThis.__SEPARE_STUDIO__?.react
if (!M) throw new Error("Separe Studio shared modules are not initialised yet")
export default M
export const { Activity, Children, Component, Fragment, Profiler, PureComponent, StrictMode, Suspense, ViewTransition, addTransitionType, cache, cacheSignal, captureOwnerStack, cloneElement, createContext, createElement, createRef, forwardRef, isValidElement, lazy, memo, startTransition, use, useActionState, useCallback, useContext, useDebugValue, useDeferredValue, useEffect, useEffectEvent, useId, useImperativeHandle, useInsertionEffect, useLayoutEffect, useMemo, useOptimistic, useReducer, useRef, useState, useSyncExternalStore, useTransition, version } = M
