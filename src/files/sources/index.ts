// TES-587: the built-in file sources register themselves on import (src/files/registry.ts). Order is the order of the
// source filter and of storage breakdowns. Discussions (TES-585) and Notes (TES-586) add one import each.
import './comments.ts'
import './discussions.ts' // TES-585
import './private-assets.ts'
