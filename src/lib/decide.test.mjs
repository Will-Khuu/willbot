import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { approveWords, cancelWords, changesOf, dueWords, exceptionsOf, isBlockedReport, offersOf, permitWords, safeLink, staleWords, versionOf } = await loadLib('decide.ts')

const KIT = JSON.parse(fs.readFileSync(new URL('../../scripts/fixtures/workflow/launch-kit.json', import.meta.url), 'utf8'))
const { WorkflowSchema } = await loadLib('graph.ts')

const TEAM = [
  { id: 'w1', name: 'Writer', template: 'writer', folder: '/work/writer' },
  { id: 'r1', name: 'Reviewer', template: 'reviewer', folder: '/work/reviewer' },
]
let n = 0
const step = (node, attempt, result, over = {}) => ({
  id: `s${++n}`, runId: 'run', node, nodeId: node, attempt, status: 'done', context: [], result, error: null, costUsd: 0,
  startedAt: '2026-01-05T09:00:00.000Z', endedAt: '2026-01-05T09:01:00.000Z', ...over,
})
const draft = (attempt) => step('draft', attempt, { kind: 'draft', artifact: { name: 'invite.md', path: '/x', sha256: `sha${attempt}`, bytes: 1 }, summary: '' })
const verdict = (id, pass) => ({ id, title: `Rule ${id}`, by: 'reviewer', score: pass ? 3 : 1, pass, evidence: '', findings: pass ? [] : [{ quote: '', problem: `${id} is wrong.`, fix: 'f' }] })
const judged = (node, attempt, ...verdicts) => step(node, attempt, { kind: 'evaluation', evaluation: { pass: verdicts.every((v) => v.pass), verdicts } })
const human = (attempt, decision, note = '') => step('human', attempt, { kind: 'human', decision, note, by: 'user' })
const missing = (attempt) => step('draft', attempt, { kind: 'missing', questions: ['Which week?'] })
const view = ({ steps = [], events = [], text = null, brief = {}, ...run }) => ({
  run: {
    id: 'run', employeeId: 'w1', reviewerId: 'r1', requesterId: null, parentRunId: null, status: 'waiting_human', reason: 'max_attempts', workflow: null, maxAttempts: 1, budgetUsd: 5,
    ...run, brief: { goal: 'Write an invitation', criteria: [{ id: 'a', title: 'A', text: '' }], sources: [], background: [], report: null, ...brief },
  },
  steps, events, children: [], draft: text, problems: [],
})
const failedOnce = () => [draft(1), judged('check', 1, verdict('file', true)), judged('review', 1, verdict('a', false))]
const report = { kind: 'work-order-backlog', pull: 'P', environment: 'E', site: 'S', cutoff: '2026-01-05', rules: '1' }
const held = (usable) => [{ id: 1, type: 'export_checked', data: { usable } }]

test('a draft that did not pass can be approved, changed or cancelled, and says what it fails', () => {
  const v = view({ steps: failedOnce(), text: 'Hello' })
  assert.deepEqual(offersOf(v), { approve: 'draft', note: 'revise', cancel: true })
  assert.deepEqual(exceptionsOf(v).map((f) => f.title), ['Rule a'])
})

test('without a draft there is nothing to approve, and questions ask for an answer', () => {
  assert.deepEqual(offersOf(view({ steps: [missing(1)], reason: 'missing_information' })), { approve: null, note: 'answer', cancel: true })
})

test('a draft that is withheld can not be approved', () => {
  assert.equal(offersOf(view({ steps: failedOnce(), brief: { report } })).approve, null)
})

test('a report whose export can not be used offers only cancelling', () => {
  const steps = [missing(1)]
  for (const events of [[], held(false)]) {
    const v = view({ steps, events, reason: 'missing_information', brief: { report }, text: 'old draft' })
    assert.equal(isBlockedReport(v), true)
    assert.deepEqual(offersOf(v), { approve: null, note: null, cancel: true })
  }
  // The export was fine and the employee asks something: an answer does help.
  assert.equal(offersOf(view({ steps, events: held(true), reason: 'missing_information', brief: { report } })).note, 'answer')
})

test('a task that is not waiting for the user offers nothing', () => {
  for (const status of ['queued', 'running', 'waiting_child', 'succeeded', 'failed', 'cancelled']) {
    assert.deepEqual(offersOf(view({ status, steps: failedOnce(), text: 'x' })), { approve: null, note: null, cancel: false })
  }
})

test('approving the last step says that no email is sent and where the file goes', () => {
  const v = view({ steps: failedOnce(), text: 'x' })
  assert.equal(approveWords(v, TEAM), 'This approves the draft. No email will be sent. invite.md is saved in Writer\'s drafts folder, with a number added if that name is taken.')
  // Whoever asked for it goes on in a chat, which this can't promise anything about.
  const asked = approveWords(view({ steps: failedOnce(), text: 'x', requesterId: 'r1' }), TEAM)
  assert.match(asked, /Approving sends no email\..*Reviewer gets the result and tells you\.$/)
  assert.doesNotMatch(asked, /No email will be sent/)
  assert.match(approveWords(view({ steps: failedOnce(), text: 'x', parentRunId: 'p' }), TEAM), /The task it is a part of then goes on\.$/)
  assert.match(approveWords(v, []), /employee was deleted, so the file is not saved/)
})

test('approving a step in the middle describes the next step and does not call it the draft', () => {
  const workflow = WorkflowSchema.parse(KIT)
  const part = (nodeId) => step('child', 1, { kind: 'child', help: { runId: nodeId, planned: true, employee: 'Writer', goal: 'g', status: 'succeeded', artifact: { name: `${nodeId}.md`, path: '/x', sha256: nodeId, bytes: 1 }, text: '', failed: [], notes: [] } }, { nodeId })
  const v = view({ workflow, reason: 'approval', steps: [part('post'), part('email')] })
  assert.deepEqual(offersOf(v), { approve: 'step', note: 'revise', cancel: true })
  assert.deepEqual(exceptionsOf(v), [])
  assert.equal(approveWords(v, TEAM), 'This lets the task go on. Next: will-bot joins the parts into one file. No email will be sent.')
})

test('a gate before the review names who reviews next', () => {
  const workflow = WorkflowSchema.parse({ start: 'draft', nodes: {
    draft: { type: 'draft', next: 'human' }, human: { type: 'human', next: [{ when: 'accept', to: 'review' }, { to: 'draft' }] },
    review: { type: 'review', next: [{ when: 'passed', to: 'done' }, { to: 'human' }] }, done: { type: 'end', status: 'succeeded' },
  } })
  const v = view({ workflow, reason: 'approval', steps: [draft(1)], text: 'x' })
  assert.equal(offersOf(v).approve, 'step')
  assert.match(approveWords(v, TEAM), /Next: Reviewer reviews the draft\./)
})

test('a decision is stale once the task has moved, and not before', () => {
  const steps = failedOnce()
  const seen = view({ steps, text: 'x', ask: { id: 'first' } })
  assert.equal(staleWords(seen, view({ steps: [...steps], text: 'x', ask: { id: 'first' } })), null)
  assert.match(staleWords(seen, view({ steps: [...steps, human(1, 'revise', 'Shorter'), draft(2)], text: 'y', ask: { id: 'second' } })), /changed after you opened it/)
  assert.match(staleWords(seen, view({ steps, text: null, ask: { id: 'first' } })), /changed after you opened it/)
  assert.match(staleWords(seen, view({ steps, text: 'x', status: 'cancelled' })), /was cancelled/)
  assert.match(staleWords(seen, view({ steps, text: 'x', status: 'queued' })), /already answered/)
})

test('what changed holds only the request of the user and what the checks say was fixed', () => {
  const first = failedOnce()
  assert.equal(changesOf(first), null)
  const steps = [...first, human(1, 'revise', 'Drop the date'), draft(2), judged('check', 2, verdict('file', true)), judged('review', 2, verdict('a', true), verdict('b', false))]
  assert.deepEqual(changesOf(steps), { request: 'Drop the date', fixed: ['Rule a'] })
  const { number, verdicts } = versionOf(steps)
  assert.deepEqual([number, verdicts.map((v) => v.id)], [2, ['file', 'a', 'b']])
  assert.equal(changesOf([...first, draft(2)]), null)
  // An answer to a question is not the request, and an old request is not about a later draft.
  const answered = [...first, human(1, 'revise', 'Name the week'), missing(2), human(2, 'revise', 'Week 3'), draft(2)]
  assert.equal(changesOf(answered).request, 'Name the week')
  assert.equal(changesOf([...answered, judged('check', 2, verdict('file', false)), draft(3)]), null)
})

test('cancelling a part says that the larger task goes on', () => {
  assert.doesNotMatch(cancelWords(view({})), /goes on without it/)
  assert.match(cancelWords(view({ parentRunId: 'p' })), /goes on without it/)
})

test('a permission says how far it reaches', () => {
  assert.match(permitWords({ plan: false, body: '{}' }, 'Writer'), /this one action, once/)
  assert.match(permitWords({ plan: true, body: 'Plan' }, 'Writer'), /start carrying out this plan/)
  // A routine's command runs again without asking.
  assert.doesNotMatch(permitWords({ plan: false, body: null }, 'Writer'), /once/)
})

test('due dates and links', () => {
  const now = new Date(2026, 0, 5, 9)
  assert.equal(dueWords(null, now), null)
  assert.equal(dueWords('2026-01-04', now).overdue, true)
  assert.deepEqual(dueWords('2026-01-05', now), { text: 'Due today', overdue: false })
  assert.equal(safeLink('javascript:alert(1)'), null)
  assert.equal(safeLink('https://example.com/a'), 'https://example.com/a')
})
