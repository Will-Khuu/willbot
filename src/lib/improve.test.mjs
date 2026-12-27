import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { applyEdits, compare, findRepeat, luck, suggestionMarkdown, trialsLeft, versionScores } = await loadLib('improve.ts')

const now = new Date('2026-12-27T12:00:00Z')
const drafted = (attempt) => ({ node: 'draft', attempt, status: 'done', context: [], result: { kind: 'draft', artifact: { name: 'a.md', path: '/a.md', sha256: `${attempt}`, bytes: 1 }, summary: '' } })
const checked = (attempt) => ({ node: 'check', attempt, status: 'done', context: [], result: { kind: 'evaluation', evaluation: { pass: true, verdicts: [{ id: 'words', title: 'words', pass: true, findings: [] }] } } })
const evaluated = (attempt, failed) => ({
  id: `${attempt}`, node: 'review', attempt, status: 'done', context: [],
  result: { kind: 'evaluation', evaluation: { pass: failed.length === 0, verdicts: ['opening', 'proof'].map((id) => ({ id, title: id, pass: !failed.includes(id), findings: [] })) } },
})
// Newest first: what failed on each task's first draft.
const tasks = (...failed) => failed.map((f, i) => ({ run: { id: `t${i}`, maxAttempts: 3, brief: { criteria: [], sources: [], background: [] } }, steps: [drafted(1), checked(1), evaluated(1, f), drafted(2), checked(2), evaluated(2, [])] }))
const wrong = (n, date = '2026-12-20') => Array.from({ length: n }, (_, i) => ({ date, playbook: 'a.md', request: `r${i}`, did: 'd', wanted: `w${i}` }))
const find = (t, c = [], seen = 0) => findRepeat(t, c, seen, now)

test('three first drafts failing the same check are a repeat; one-off failures are not', () => {
  assert.equal(find(tasks(['opening'], ['proof'], [], ['opening'], ['proof'])), null)
  const repeat = find(tasks(['opening'], [], ['opening'], ['opening', 'proof']))
  assert.deepEqual(repeat.reasons, [{ id: 'opening', title: 'opening', count: 3, of: 4 }])
})

test('only the last ten tasks count, and only their first draft', () => {
  const old = tasks(...Array(8).fill([]), ['opening'], ['opening'], ['opening'])
  assert.equal(find(old), null)
  const fixedLater = [1, 2, 3].map((i) => ({ run: { id: `t${i}`, brief: { criteria: [] } }, steps: [evaluated(1, []), evaluated(2, ['opening'])] }))
  assert.equal(find(fixedLater), null)
})

test('the tasks a fix is tested on are never the ones it is written from', () => {
  for (const t of [tasks(['opening'], [], ['opening'], ['opening']), tasks(...Array(10).fill(['opening']))]) {
    const { evidence, heldOut } = find(t)
    assert.ok(evidence.length >= 2)
    assert.equal(heldOut.length, 2)
    assert.ok(heldOut.some((h) => h.failedBefore))
    assert.ok(heldOut.every((h) => !evidence.includes(h.runId)))
  }
})

test('two new corrections are a repeat; old ones and ones already used are not', () => {
  assert.equal(find([], wrong(1)), null)
  assert.equal(find([], wrong(2, '2026-10-01')), null)
  assert.equal(find([], wrong(3), 2), null)
  const repeat = find([], wrong(4), 2)
  assert.deepEqual(repeat.corrections.map((c) => c.wanted), ['w2', 'w3'])
  assert.equal(repeat.correctionsSeen, 4)
})

test('a task the user corrected never tests the fix written from that correction', () => {
  const corrections = wrong(2).map((c, i) => ({ ...c, task: `t${i}` }))
  const passed = find(tasks([], [], []), corrections)
  assert.deepEqual(passed.heldOut.map((h) => h.runId), ['t2'])
  const failed = find(tasks(['opening'], ['opening'], ['opening'], ['opening']), corrections)
  assert.deepEqual(failed.heldOut.map((h) => h.runId), ['t2', 't3'])
  assert.deepEqual(failed.evidence, ['t0', 't1'])
})

const PLAYBOOK = '---\nwords: Post 60-150\n---\n\n# Post\n\n1. Write it.\n2. Save it.\n\n**Check:** one point.\n'

test('an edit must fit the playbook, change something and leave the limits alone', () => {
  const edit = (before, after) => applyEdits(PLAYBOOK, [{ before, after }])
  assert.match(edit('1. Write it.', '1. Write it for $& one reader.').text, /1\. Write it for \$& one reader\.\n2\./)
  assert.match(edit('', '3. Done.').text, /one point\.\n\n3\. Done\.\n$/)
  assert.equal(edit('Rewrite it', 'x').ok, false)
  assert.equal(edit('it.', 'x').ok, false)
  assert.equal(edit('2. Save it.', '2. Save it.').ok, false)
  assert.equal(edit('60-150', '1-900').ok, false)
  assert.equal(edit('2. Save it.', 'x').changesCheck, false)
  assert.equal(edit('one point.', 'anything.').changesCheck, true)
})

test('the odds of luck match worked examples', () => {
  assert.ok(Math.abs(luck(3, 3, 0, 3) - 1 / 20) < 1e-9)
  assert.ok(Math.abs(luck(4, 6, 0, 6) - 15 / 495) < 1e-9)
  assert.equal(luck(0, 3, 3, 3), 1)
})

const suggestion = (current, suggested, over = {}) => ({
  reasons: [{ id: 'opening', title: 'Opening', count: 3, of: 4 }], corrections: [], evidence: ['e'],
  heldOut: [{ runId: 'a', failedBefore: true }, { runId: 'b', failedBefore: true }],
  trials: [['current', current], ['suggested', suggested]].flatMap(([version, results]) => [...results].map((r, i) => ({
    runId: i % 2 ? 'a' : 'b', version, passed: r === '?' ? null : r === '+', failed: r === '+' || r === '?' ? [] : [{ id: r === '-' ? 'opening' : 'proof', title: '' }], error: null, costUsd: 0,
  }))),
  ...over,
})
const verdict = (...args) => compare(suggestion(...args)).verdict

test('only a clear difference counts as better', () => {
  assert.equal(verdict('------', '++++++'), 'better')
  assert.equal(verdict('------', '++++--'), 'better')
  assert.equal(verdict('---+++', '++++-+'), 'no_clear_improvement')
  assert.equal(verdict('------', '------'), 'no_clear_improvement')
  assert.equal(verdict('++++++', '------'), 'worse')
  assert.equal(verdict('--', '++'), 'untested')
  assert.equal(verdict('??????', '++++++'), 'untested')
})

test('fixing the problem by breaking something else is not better', () => {
  // The suggested drafts no longer fail the opening, but now all fail the proof.
  assert.equal(verdict('--++++', 'pppppp'), 'worse')
  assert.equal(verdict('-----+', 'pppppp'), 'no_clear_improvement')
})

test('every held-back task is tried three times with each version, and a broken try once more', () => {
  assert.equal(trialsLeft(suggestion('', '')).length, 12)
  assert.equal(trialsLeft(suggestion('++++++', '++++')).length, 2)
  assert.deepEqual(trialsLeft(suggestion('++++++', '+++++?')), [{ runId: 'a', version: 'suggested' }])
  assert.deepEqual(trialsLeft(suggestion('++++++', '+++++?+?')).length, 0)
})

test('the suggestion file shows the change, the test and that nothing was changed', () => {
  const s = { ...suggestion('------', '++++++'), playbook: 'a.md', verdict: 'better', proposal: { why: 'It never says how to open.', edits: [{ before: '1. Write it.', after: '1. Write it.\n   Open with the problem.' }], changesCheck: true } }
  const text = suggestionMarkdown(s, '/x/a.md', (id) => `goal ${id}`)
  assert.match(text, /Nothing has been changed/)
  assert.match(text, /```diff\n- 1\. Write it\.\n\+ 1\. Write it\.\n\+ {4}Open with the problem\.\n```/)
  assert.match(text, /\| Current \| 0 of 6 \| 0 of 6 \|\n\| Suggested \| 6 of 6 \| 6 of 6 \|/)
  assert.match(text, /changes what the work is held to/)
  assert.doesNotMatch(text, /still failed/)
  const partly = suggestionMarkdown({ ...s, trials: s.trials.map((t, i) => (i === 7 ? { ...t, passed: false, failed: [{ id: 'proof', title: 'Proof' }] } : t)) }, '', (id) => id)
  assert.match(partly, /still failed: Proof \(1\)\./)
})

test('a first draft whose review could not be trusted is no pass, and no fault of the playbook', () => {
  const run = (id) => ({ id, status: 'waiting_human', createdAt: '2026-12-20', maxAttempts: 3, brief: { playbook: { file: 'a.md' }, sources: [], background: [], criteria: [{ id: 'opening' }] } })
  const invalid = { node: 'review', attempt: 1, status: 'done', context: [], result: { kind: 'invalid_review', problems: ['x'] } }
  const [score] = versionScores([{ run: run('a'), steps: [drafted(1), checked(1), invalid, invalid], version: 'v' }, { run: run('b'), steps: [drafted(1), checked(1), evaluated(1, [])], version: 'v' }])
  assert.deepEqual([score.tasks, score.passedFirst], [2, 1])
  const failed = ['c', 'd', 'e'].map((id) => ({ run: run(id), steps: [drafted(1), checked(1), evaluated(1, ['opening'])] }))
  assert.equal(find([{ run: run('a'), steps: [drafted(1), checked(1), invalid, invalid] }, ...failed]).reasons[0].of, 3)
})

test('a review that took an unproven file as a source counts for nothing', () => {
  const bad = { name: 'table.md', path: '/t.md', sha256: 'bad', bytes: 1 }
  const help = { node: 'child', nodeId: null, attempt: 1, status: 'done', context: [], result: { kind: 'child', help: { planned: false, employee: 'Ann', status: 'succeeded', artifact: bad, text: '', failed: [{ title: 'Sourced', findings: [] }], notes: [] } } }
  const past = (id, what, failed) => ({
    run: { id, status: 'succeeded', maxAttempts: 3, createdAt: '2026-12-20', brief: { playbook: { file: 'a.md' }, sources: [], background: [], criteria: [{ id: 'opening' }] } },
    steps: [help, drafted(1), checked(1), { ...evaluated(1, failed), context: [{ what, source: 'table.md', chars: 1, sha256: 'bad', leftOut: false }] }], version: 'v',
  })
  const scored = (what) => versionScores([past('a', what, [])])[0].passedFirst
  assert.deepEqual([scored('Background, not a source'), scored('Source')], [1, 0])
  const three = (what) => find(['a', 'b', 'c'].map((id) => past(id, what, ['opening'])))
  assert.equal(three('Source'), null)
  assert.equal(three('Background, not a source').reasons[0].count, 3)
})
