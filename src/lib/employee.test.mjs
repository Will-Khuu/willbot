import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { contractLines, contractOf, managerOf, managerProblem } = await loadLib('employee.ts')
const { applySort, refreshNotes, skillsNamed } = await loadLib('taskContext.ts')

const bot = (id, managerId = null) => ({ id, name: id, builtin: id === 'chief' ? 'chief' : null, managerId })
const team = [bot('chief'), bot('lead'), bot('writer', 'lead'), bot('lost', 'deleted')]
const [chief, lead, writer, lost] = team

test('everyone reports to the Chief unless told otherwise, and also when their manager is gone', () => {
  assert.deepEqual(team.map((b) => managerOf(team, b)), [null, 'chief', 'lead', 'chief'])
})

test('a manager must exist and can never end up reporting to themself', () => {
  assert.equal(managerProblem(team, writer, 'lead'), null)
  assert.equal(managerProblem(team, writer, null), null)
  assert.match(managerProblem(team, lead, 'writer'), /reporting to themself/)
  assert.match(managerProblem(team, lead, 'lead'), /reporting to themself/)
  assert.match(managerProblem(team, writer, 'nobody'), /no employee/)
  assert.match(managerProblem(team, chief, 'lead'), /reports to you/)
})

test('an employee with no contract gets no extra prompt lines', () => {
  const lines = (b, entry) => contractLines(b, contractOf(b, team, entry), (id) => id)
  assert.deepEqual(lines(lead, null), [])
  assert.deepEqual(lines(lost, null), [])
  assert.deepEqual(lines(writer, { responsibilities: ['Posts'], constraints: ['Never publish.'] }), ['You report to "lead".', 'Rules of your job that always hold:', '- Never publish.'])
})

test('the skills a playbook names are found, and look-alikes are not', () => {
  const text = 'Use the `kit:social` skill, then `copy-edit`. See https://example.com:8080/a, C:/x and "Status: draft". Plain social is a word. Run pstack:unslop.'
  assert.deepEqual(skillsNamed(text, ['copy-edit', 'social'], 'kit'), ['kit:social', 'pstack:unslop', 'kit:copy-edit'])
  assert.deepEqual(skillsNamed(text, ['copy-edit'], null).at(-1), 'copy-edit')
})

const note = (text, keep = true) => ({ of: 'author', date: '2026-12-01', text, keep })

test('a sorting answer that makes no sense keeps every note', () => {
  const notes = [note('a'), note('b')]
  assert.deepEqual(applySort(notes, { unrelated: [2, 9] }).map((n) => n.keep), [true, false])
  for (const bad of [null, {}, { unrelated: 'all' }, { unrelated: ['1'] }]) assert.deepEqual(applySort(notes, bad).map((n) => n.keep), [true, true])
})

test('doing a past task again uses the notes of today, and still leaves out what was unrelated', () => {
  const now = refreshNotes([note('old', false), note('gone')], [note('old'), note('new')])
  assert.deepEqual(now.map((n) => [n.text, n.keep]), [['old', false], ['new', true]])
  assert.deepEqual(refreshNotes(null, [note('a')]).map((n) => n.keep), [true])
})
