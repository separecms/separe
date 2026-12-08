// SPDX-License-Identifier: MIT
// Types of the blocks-kit website module. The value types match `separe typegen` for the plugin's types (KitCallToAction,
// KitPricingTable), so a site can pass its generated types straight in.
import type { ReactElement } from 'react'

export interface KitCallToActionValue {
  _type?: 'kitCallToAction'
  _key?: string
  heading?: string
  text?: string
  buttonLabel?: string
  /** A full URL or a site path (/contact). */
  link?: string
  tone?: 'brand' | 'subtle' | 'dark'
}

export interface KitPlanValue {
  _type?: 'kitPlan'
  _key?: string
  name?: string
  /** Empty: "Contact us"; 0: "Free". */
  price?: number
  period?: 'month' | 'year' | 'once'
  description?: string
  features?: string[]
  featured?: boolean
  buttonLabel?: string
  link?: string
}

export interface KitPricingTableValue {
  _type?: 'kitPricingTable'
  _key?: string
  variant?: 'cards' | 'compact'
  heading?: string
  intro?: string
  /** An ISO 4217 code (EUR, USD). */
  currency?: string
  plans?: KitPlanValue[]
}

/** "€49", "Free", or "Contact us" without a price. */
export declare function priceLabel(price: number | null | undefined, currency?: string, locale?: string): string

export declare function CallToAction(props: { value: KitCallToActionValue | null | undefined; className?: string; [prop: string]: unknown }): ReactElement | null
export declare function PricingTable(props: { value: KitPricingTableValue | null | undefined; className?: string; locale?: string; [prop: string]: unknown }): ReactElement | null

/** One component per `_type` of the plugin, for `blockComponents()` and `<Sections>` from separe/react. */
export declare const components: {
  kitCallToAction: typeof CallToAction
  kitPricingTable: typeof PricingTable
}
