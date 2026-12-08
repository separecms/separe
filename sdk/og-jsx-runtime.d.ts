// 0.44 (TES-414): the JSX runtime of share card templates (`jsxImportSource: 'separe/og'`).
import type { OgElement, OgNode, OgStyle } from './og.js'

export declare const Fragment: unique symbol
export declare function jsx(type: unknown, props: Record<string, unknown>, key?: unknown): OgElement
export declare const jsxs: typeof jsx
export declare const jsxDEV: typeof jsx

export declare namespace JSX {
  type Element = OgElement
  interface ElementChildrenAttribute { children: {} }
  interface BaseProps { style?: OgStyle; children?: OgNode | OgNode[]; $if?: string; $unless?: string }
  interface IntrinsicElements {
    div: BaseProps
    span: BaseProps
    p: BaseProps
    img: { src: string; width?: number; height?: number; alt?: string; style?: OgStyle; $if?: string; $unless?: string }
  }
}
