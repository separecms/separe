// 0.44 (TES-414): the JSX runtime of share card templates: `/** @jsxImportSource separe/og */` (or
// "jsxImportSource": "separe/og" in tsconfig) turns JSX into the plain element data defineOgTemplate() takes.
import { Fragment, h } from './og.js'

export { Fragment }
export const jsx = (type, props) => h(type, props)
export const jsxs = jsx
export const jsxDEV = jsx
