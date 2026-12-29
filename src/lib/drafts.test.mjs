import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asideCount, assignText, draftOf, dropDrafts, editDraft, landUpload, restoreDraft, sentDraft } from './drafts.ts'

const uploading = (key) => ({ key, name: `${key}.txt`, state: 'uploading' })
const ready = (key) => ({ key, name: `${key}.txt`, state: 'ready', upload: { id: key, name: `${key}.txt`, path: key, mime: 'text/plain', size: 1 } })
const typed = (text, files = []) => editDraft({}, 'a', { text, files })

test('each employee keeps their own draft', () => {
  const drafts = editDraft(typed('for a'), 'b', { text: 'for b' })
  assert.equal(draftOf(drafts, 'a').text, 'for a')
  assert.equal(draftOf(drafts, 'b').text, 'for b')
  assert.deepEqual(draftOf(drafts, 'c'), { text: '', files: [] })
  const gone = dropDrafts(drafts, 'a')
  assert.equal(draftOf(gone, 'a').text, '')
  assert.equal(draftOf(gone, 'b').text, 'for b')
})

test('assigned text fills an empty composer without setting anything aside', () => {
  const drafts = assignText(typed('  '), 'a', 'remind')
  assert.equal(draftOf(drafts, 'a').text, 'remind')
  assert.equal(asideCount(drafts, 'a'), 0)
})

test('assigned text sets an unsent draft aside with its files, and sending brings it back', () => {
  const before = typed('mine', [ready('f')])
  const drafts = assignText(before, 'a', 'remind')
  assert.deepEqual(draftOf(drafts, 'a'), { text: 'remind', files: [] })
  assert.equal(asideCount(drafts, 'a'), 1)
  const after = sentDraft(drafts, 'a')
  assert.deepEqual(draftOf(after, 'a'), draftOf(before, 'a'))
  assert.equal(asideCount(after, 'a'), 0)
  assert.deepEqual(draftOf(sentDraft(after, 'a'), 'a'), { text: '', files: [] })
})

test('a draft with only a file still counts as unsent', () => {
  assert.equal(asideCount(assignText(typed('', [uploading('f')]), 'a', 'remind'), 'a'), 1)
})

test('assigning twice loses neither draft, and the same text twice changes nothing', () => {
  const one = assignText(typed('mine'), 'a', 'first')
  assert.equal(assignText(one, 'a', 'first'), one)
  let drafts = assignText(one, 'a', 'second')
  const seen = []
  for (let i = 0; i < 3; i++) {
    seen.push(draftOf(drafts, 'a').text)
    drafts = sentDraft(drafts, 'a')
  }
  assert.deepEqual(seen, ['second', 'first', 'mine'])
})

test('bringing drafts back goes through all of them and drops an emptied one', () => {
  let drafts = assignText(assignText(typed('mine'), 'a', 'first'), 'a', 'second')
  const seen = []
  for (let i = 0; i < 4; i++) {
    seen.push(draftOf(drafts, 'a').text)
    drafts = restoreDraft(drafts, 'a')
  }
  assert.deepEqual(seen, ['second', 'first', 'mine', 'second'])
  const cleared = editDraft(assignText(typed('mine'), 'a', 'first'), 'a', { text: '' })
  const back = restoreDraft(cleared, 'a')
  assert.equal(draftOf(back, 'a').text, 'mine')
  assert.equal(asideCount(back, 'a'), 0)
  assert.equal(restoreDraft(back, 'a'), back)
})

test('an upload lands in its own draft after switching employee or being set aside', () => {
  let drafts = assignText(typed('mine', [uploading('f')]), 'a', 'remind')
  drafts = editDraft(drafts, 'b', { text: 'other', files: [uploading('g')] })
  drafts = landUpload(drafts, ready('f'))
  assert.deepEqual(draftOf(drafts, 'a').files, [])
  assert.equal(draftOf(drafts, 'b').files[0].state, 'uploading')
  assert.equal(draftOf(sentDraft(drafts, 'a'), 'a').files[0].state, 'ready')
})

test('an upload whose file was removed lands nowhere', () => {
  const drafts = typed('mine')
  assert.equal(landUpload(drafts, ready('f')), drafts)
})
