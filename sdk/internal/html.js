// SPDX-License-Identifier: MIT
// Small HTML helpers shared by the SDK's renderers (audio, video), so they escape and check URLs one way.

/** Escape text for HTML element content and double-quoted attributes. */
export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** An http(s) URL or a root-relative path; anything else (javascript:, data:, protocol-relative) becomes ''. */
export function safeUrl(u) {
  const s = typeof u === 'string' ? u.trim() : ''
  return /^https?:\/\//i.test(s) || /^\/(?!\/)/.test(s) ? s : ''
}
