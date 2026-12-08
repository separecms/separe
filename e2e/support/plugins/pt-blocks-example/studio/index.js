// Studio part of the pt-blocks-example plugin: a YouTube preview for the editor and insert-menu metadata.
// Plain browser ES module (no build step); React and @separecms/studio come from the Studio's import map.
import { createElement as h } from 'react'
import { defineStudioPlugin, icons } from '@separecms/studio'

/** The video id of a YouTube URL (watch?v=, youtu.be/, /embed/, /shorts/), or null. */
export function videoId(url) {
  const m = /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([\w-]{11})/.exec(String(url ?? ''))
  return m ? m[1] : null
}

function YouTubePreview({ value, schemaType, onEdit, readOnly }) {
  const id = videoId(value.url)
  return h('div', {
    'data-testid': 'youtube-preview',
    style: { display: 'flex', alignItems: 'center', gap: 12, padding: 12, paddingRight: 112, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--card)' },
  },
    h('button', {
      type: 'button', onClick: onEdit, disabled: readOnly, 'aria-label': `Edit ${schemaType.title}`,
      style: { flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', width: 96, aspectRatio: '16 / 9', borderRadius: 6, border: 0, color: '#fff', background: 'linear-gradient(135deg, #ef4444, #991b1b)', cursor: readOnly ? 'default' : 'pointer' },
    }, h(icons.Youtube, { className: 'size-6' })),
    h('div', { style: { minWidth: 0 } },
      h('p', { className: 'truncate text-sm font-medium' }, value.title || 'Untitled video'),
      h('p', { className: 'truncate text-xs text-muted-foreground' }, id ? `youtube.com · ${id}` : value.url ? 'Not a YouTube link' : 'No video URL yet'),
    ),
  )
}

function BrokenPreview() {
  throw new Error('This preview always fails (fixture)')
}

export default defineStudioPlugin({
  name: 'pt-blocks-example',
  portableTextBlocks: [
    { type: 'youtube', icon: 'Youtube', preview: YouTubePreview, insertMenu: { group: 'media' } },
    { type: 'brokenPreview', icon: 'AlertTriangle', preview: BrokenPreview },
  ],
})
