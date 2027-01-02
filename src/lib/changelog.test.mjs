import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { notesFor } from './changelog.ts'

const LOG = '# Changelog\n\n## 0.3.0\n\n- Newer\n\n## 0.2.0\n\nIntro line.\n\n- First\n- Second\n\n## 0.1.0\n\n- Oldest\n'

test("a version's notes are only its own bullets", () => {
  assert.deepEqual(notesFor(LOG, '0.2.0'), ['First', 'Second'])
  assert.deepEqual(notesFor(LOG, '0.1.0'), ['Oldest'])
})

test('notes are plain text', () => assert.deepEqual(notesFor('## 1.0.0\n\n- **Dr Egg** hides\n', '1.0.0'), ['Dr Egg hides']))

test('a version with no entry has no notes', () => {
  assert.deepEqual(notesFor(LOG, '0.2'), [])
  assert.deepEqual(notesFor('', '0.2.0'), [])
})

test('the current version has notes to show', () => {
  const root = new URL('../../', import.meta.url)
  const { version } = JSON.parse(fs.readFileSync(new URL('package.json', root), 'utf8'))
  assert.notEqual(notesFor(fs.readFileSync(new URL('CHANGELOG.md', root), 'utf8'), version).length, 0)
})
