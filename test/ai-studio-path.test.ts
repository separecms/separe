// The Studio path of an assistant citation (src/ai/knowledge.ts studioPath): documents open in the desk, images and files
// on their media page (2026-11-24: a cited image opened "separe.imageAsset is not in the desk").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { studioPath } from '../src/ai/knowledge.ts'

test('a cited document opens in the desk, without the drafts. prefix', () => {
  assert.equal(studioPath('p1', 'production', 'post', 'drafts.abc'), '/p/p1/production/content/post/abc')
})

test('a cited image or file opens on its media page', () => {
  assert.equal(studioPath('p1', 'production', 'separe.imageAsset', 'image-ab12-240x160-jpg'), '/p/p1/production/media/image-ab12-240x160-jpg')
  assert.equal(studioPath('p1', 'production', 'separe.fileAsset', 'file-cd34-pdf'), '/p/p1/production/media/file-cd34-pdf')
})
