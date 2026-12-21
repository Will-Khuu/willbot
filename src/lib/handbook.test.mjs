import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addVersion, currentHandbook, DEFAULT_HOW_WE_WORK, handbookPrompt, MAX_HANDBOOK_VERSIONS, restoreVersion } from './handbook.ts'

const at = new Date('2026-12-01T10:00:00Z')
const first = { howWeWork: 'Ship small.', aboutMe: [{ date: '2026-12-01', text: 'Lives in Toronto.' }] }
const second = { howWeWork: 'Ship small. Test first.', aboutMe: [] }

test('an empty history reads as the default handbook with no facts', () => {
  assert.deepEqual(currentHandbook([]), { howWeWork: DEFAULT_HOW_WE_WORK, aboutMe: [] })
})

test('each save adds the next version and the newest is current', () => {
  const v1 = addVersion([], first, 'user', at)
  assert.deepEqual(v1.map((v) => v.version), [1])
  const v2 = addVersion(v1, second, 'chief', at)
  assert.deepEqual(v2.map((v) => v.version), [1, 2])
  assert.equal(v2[1].by, 'chief')
  assert.equal(v2[1].savedAt, at.toISOString())
  assert.deepEqual(currentHandbook(v2), second)
})

test('saving an unchanged handbook adds no version', () => {
  const v1 = addVersion([], first, 'user', at)
  const again = addVersion(v1, { ...first, howWeWork: '  Ship small.\n' }, 'user', at)
  assert.equal(again.length, 1)
})

test('restoring an old version adds it as the newest, and a missing version throws', () => {
  const v2 = addVersion(addVersion([], first, 'user', at), second, 'user', at)
  const v3 = restoreVersion(v2, 1, at)
  assert.equal(v3.length, 3)
  assert.equal(v3[2].version, 3)
  assert.equal(v3[2].restoredFrom, 1)
  assert.equal(v3[2].by, 'user')
  assert.deepEqual(currentHandbook(v3), first)
  assert.throws(() => restoreVersion(v3, 9, at), /No such version/)
})

test('history keeps only the newest versions', () => {
  let versions = []
  for (let i = 1; i <= MAX_HANDBOOK_VERSIONS + 5; i++) versions = addVersion(versions, { howWeWork: `rule ${i}`, aboutMe: [] }, 'user', at)
  assert.equal(versions.length, MAX_HANDBOOK_VERSIONS)
  assert.equal(versions[0].version, 6)
  assert.equal(versions.at(-1).version, MAX_HANDBOOK_VERSIONS + 5)
  assert.equal(currentHandbook(versions).howWeWork, `rule ${MAX_HANDBOOK_VERSIONS + 5}`)
})

test('the prompt carries the methodology and every fact', () => {
  const prompt = handbookPrompt({ howWeWork: 'Line one.\nLine two.', aboutMe: [{ date: '2026-12-01', text: 'Lives in Toronto.' }, { date: '2026-12-02', text: 'Prefers short replies.' }] }, 'the user').join('\n')
  assert.match(prompt, /Line one\.\nLine two\./)
  assert.match(prompt, /- Lives in Toronto\./)
  assert.match(prompt, /- Prefers short replies\./)
  assert.match(prompt, /## About the user/)
  assert.doesNotMatch(prompt, /nothing saved yet/)
  assert.match(handbookPrompt({ howWeWork: 'x', aboutMe: [] }, 'the user').join('\n'), /\(nothing saved yet\)/)
})
