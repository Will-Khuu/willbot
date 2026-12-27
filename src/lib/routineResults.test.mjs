import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { routineStretches } = await loadLib('health.ts')
const { resultOf } = await loadLib('routineResults.ts')

const at = (m) => `2026-12-27T09:${String(m).padStart(2, '0')}:00.000Z`
let n = 0
const item = (kind, m, over = {}) => ({ kind, id: `i${++n}`, at: at(m), text: 'x', ...over })
const sent = (m, routineId = 'r') => [item('routine', m, { routineId, name: 'Weekly report' }), item('user', m)]
const run = (m, over = {}) => ({ at: at(m), outcome: 'ran', manual: false, detail: null, ...over })
const state = (chat, { tasks = [], doing = 'idle', m = 0, id = 'r', over } = {}) => resultOf(id, run(m, over), routineStretches(chat), tasks, doing)
const task = (status, m, reason = null) => ({ status, reason, createdAt: at(m), goal: 'Write the report' })

test('a routine that answered is finished; one that broke, stopped or still works is not', () => {
  assert.equal(state([...sent(0), item('activity', 1), item('assistant', 2)]).state, 'done')
  const failed = state([...sent(0), item('activity', 1), item('error', 2, { text: 'The mail server is down' })])
  assert.deepEqual(failed, { state: 'failed', text: 'Failed: The mail server is down' })
  assert.equal(state([...sent(0), item('activity', 1)], { doing: 'working' }).state, 'working')
  assert.equal(state([...sent(0), item('activity', 1)], { doing: 'asking' }).state, 'needs_you')
  assert.equal(state([...sent(0), item('assistant', 1), item('activity', 2)]).state, 'stopped')
  assert.equal(state(sent(0)).state, 'stopped')
})

test('an answer is not enough while a task it gave out is open or failed', () => {
  const chat = [...sent(0), item('activity', 1), item('assistant', 2)]
  assert.equal(state(chat, { tasks: [task('running', 1)] }).state, 'working')
  assert.match(state(chat, { tasks: [task('waiting_human', 1)] }).text, /task needs you: Write the report/)
  assert.deepEqual(state(chat, { tasks: [task('succeeded', 1), task('failed', 1, 'budget')] }), { state: 'failed', text: 'Its task failed. It reached its budget. Task: Write the report' })
  assert.equal(state(chat, { tasks: [task('cancelled', 1)] }).state, 'failed')
  assert.deepEqual(state(chat, { tasks: [task('succeeded', 1)] }), { state: 'done', text: 'Finished, with its task done' })
})

test("what the user asks for later does not count for the routine", () => {
  const chat = [...sent(0), item('assistant', 2), item('user', 10), item('error', 11)]
  assert.equal(state(chat, { tasks: [task('failed', 11)], doing: 'working' }).state, 'done')
  // Two runs, each with its own result.
  const two = [...sent(0), item('error', 1), ...sent(20), item('assistant', 21)]
  assert.deepEqual([state(two).state, state(two, { m: 20 }).state], ['failed', 'done'])
})

test('it says so when the result cannot be known', () => {
  assert.equal(state([]).state, 'unknown')
  assert.equal(state([...sent(0), item('activity', 1), item('user', 2), item('assistant', 3)]).state, 'unknown')
  assert.equal(state([], { over: { outcome: 'skipped_paused' } }), null)
})
