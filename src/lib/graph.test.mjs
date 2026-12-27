import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { loadLib } from './testing.mjs'

const { parseWorkflow, STANDARD, workflowProblems, WorkflowSchema } = await loadLib('graph.ts')
const { nextActions } = await loadLib('workflow.ts')
const { checkEntry } = await loadLib('catalogCheck.ts')

const KIT = JSON.parse(fs.readFileSync(new URL('../../scripts/fixtures/workflow/launch-kit.json', import.meta.url), 'utf8'))
const task = (next, over = {}) => ({ type: 'task', goal: 'Make it', deliverable: 'x.md', playbook: null, next, ...over })
const END = { type: 'end', status: 'succeeded' }
// The kit or the standard workflow with some nodes changed; undefined removes one.
const problems = (base, nodes, start = base.start) => {
  const parsed = parseWorkflow(JSON.stringify({ start, nodes: { ...base.nodes, ...nodes } }))
  return parsed.ok ? '' : parsed.problems.join(' ')
}
const simple = { start: 'draft', nodes: {
  draft: { type: 'draft', next: 'check' },
  check: { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: 'no' }] },
  done: END, no: { type: 'end', status: 'failed' },
} }

test('the workflow every task follows by default, and the example, are sound', () => {
  assert.deepEqual(workflowProblems(STANDARD), [])
  // As a run keeps it.
  assert.deepEqual(WorkflowSchema.parse(JSON.parse(JSON.stringify(STANDARD))), STANDARD)
  assert.equal(problems(KIT, {}), '')
  assert.equal(problems(simple, {}), '')
})

test('a workflow that leads nowhere is refused', () => {
  assert.match(problems(simple, { draft: { type: 'draft', next: 'chekc' } }), /"draft" goes to "chekc", which does not exist/)
  assert.match(problems(simple, {}, 'begin'), /starts at "begin", which does not exist/)
  assert.match(problems(simple, { spare: { type: 'draft', next: 'check' } }), /Nothing leads to "spare"/)
  assert.match(problems(simple, { check: { type: 'check', next: 'draft' } }), /From "draft" there is no way to an end/)
  assert.match(problems(simple, { check: { type: 'check', next: [{ when: 'passed', to: 'done' }] } }), /nowhere to go when it is "failed"/)
  assert.match(problems(simple, { check: { type: 'check', next: [{ when: 'approved', to: 'done' }] } }), /nodes\.check/)
  assert.match(problems(simple, { draft: { type: 'draft', next: [{ when: 'passed', to: 'check' }, { to: 'check' }] } }), /can never be "passed"/)
  assert.match(parseWorkflow('{').problems[0], /isn't valid JSON/)
})

test('a loop needs a limit that really stops it', () => {
  const back = (atMost) => ({ check: { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: 'draft', ...(atMost && { atMost }) }, { to: 'no' }] } })
  assert.match(problems(simple, back()), /no limit: draft -> check -> draft/)
  assert.equal(problems(simple, back('drafts')), '')
  assert.equal(problems(simple, back(2)), '')
  // Nothing in this loop makes a draft, so a limit on drafts never stops it.
  const aside = (atMost) => ({ check: { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: 'more', atMost }, { to: 'no' }] }, more: task('check') })
  assert.match(problems(simple, aside('drafts')), /no limit: check -> more -> check/)
  assert.equal(problems(simple, aside(2)), '')
  // A person decides each time.
  assert.equal(problems(simple, { check: { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: 'you' }] }, you: { type: 'human', next: [{ when: 'accept', to: 'done' }, { to: 'draft' }] }, no: undefined }), '')
})

test('success needs a check, a review or the user', () => {
  assert.match(problems(simple, { draft: { type: 'draft', next: 'done' } }), /"draft" goes to "done" without proof/)
  assert.match(problems(simple, { check: { type: 'check', next: 'done' }, no: undefined }), /without proof/)
  assert.match(problems(simple, { first: { type: 'check', next: [{ to: 'draft' }] } }, 'first'), /before there is a document/)
})

test('branches hold only tasks and meet in one join', () => {
  assert.match(problems(KIT, { email: { type: 'draft', next: 'both' }, kit: { ...KIT.nodes.kit, parts: ['post'] } }), /"email" is in a parallel branch. Only tasks can be/)
  assert.match(problems(KIT, { email: task('both2'), both2: { type: 'join', next: 'approve' } }), /must meet in one join/)
  assert.match(problems(KIT, { post: task('email') }), /in two branches at once/)
  assert.match(problems(KIT, { gap: { type: 'human', next: [{ when: 'accept', to: 'kit' }, { to: 'email' }] } }), /into the middle of a branch, to "email"/)
  assert.match(problems(KIT, { gap: { type: 'human', next: [{ when: 'accept', to: 'kit' }, { to: ['post', 'extra'] }] }, extra: task('both') }), /same branches every time/)
  assert.match(problems(KIT, { post: { ...KIT.nodes.post, uses: ['email'] } }), /"post" needs the file of "email", which may not have run yet/)
  assert.match(problems(KIT, { post: { ...KIT.nodes.post, playbook: undefined } }), /same employee, so it needs a playbook/)
  // Only when the first try failed does the second one run.
  const spare = { post: task([{ when: 'succeeded', to: 'both' }, { to: 'post2' }]), post2: task('both') }
  assert.equal(problems(KIT, spare), '')
  assert.match(problems(KIT, { ...spare, kit: { ...KIT.nodes.kit, parts: ['post', 'post2'] } }), /"kit" needs the file of "post2", which may not have run yet/)
})

let n = 0
const step = (nodeId, node, result, over = {}) => ({ id: `s${++n}`, nodeId, node, attempt: 1, status: 'done', costUsd: 0, result, ...over })
const part = (nodeId, status = 'succeeded') => step(nodeId, 'child', { kind: 'child', help: { status, artifact: null } })
const answer = (nodeId, decision) => step(nodeId, 'human', { kind: 'human', decision, note: '', by: 'user' })
const after_ = (...steps) => nextActions({ maxAttempts: 3, budgetUsd: 5, brief: { criteria: [] }, workflow: WorkflowSchema.parse(KIT) }, steps).map((a) => a.nodeId ?? a.status)

test('the join waits for every branch, in any order, and goes on once', () => {
  assert.deepEqual(after_(), ['post', 'email'])
  assert.deepEqual(after_(part('email')), ['post'])
  assert.deepEqual(after_(part('email'), part('post')), ['approve'])
  // Two tries each: the first failure starts it again.
  assert.deepEqual(after_(part('post', 'failed'), part('email')), ['post'])
  assert.deepEqual(after_(part('post', 'failed'), part('email'), part('post', 'failed')), ['gap'])
  // What the user cancelled is not started again.
  assert.deepEqual(after_(part('post', 'cancelled'), part('email')), ['gap'])
  assert.deepEqual(after_(part('email'), part('post'), answer('approve', 'accept')), ['kit'])
  assert.deepEqual(after_(part('email'), part('post'), answer('approve', 'revise')), ['post', 'email'])
})

test('a numbered limit holds over many drafts', () => {
  const workflow = WorkflowSchema.parse({ ...simple, nodes: { ...simple.nodes, check: { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: 'draft', atMost: 2 }, { to: 'no' }] } } })
  const steps = []
  for (let attempt = 1; attempt <= 10; attempt++) {
    const [action] = nextActions({ maxAttempts: 9, budgetUsd: 5, brief: { criteria: [] }, workflow }, steps)
    if (action.do === 'finish') return assert.deepEqual([attempt, action.status, action.reason], [4, 'failed', 'max_attempts'])
    steps.push(step('draft', 'draft', { kind: 'draft', artifact: { sha256: `${attempt}` }, summary: '' }, { attempt }), step('check', 'check', { kind: 'evaluation', evaluation: { pass: false, verdicts: [] } }, { attempt }))
  }
  assert.fail('it never ended')
})

const broken = (status = 'error') => step('draft', 'draft', null, { status })
const withDraft = (next, tries = 1) => ({ maxAttempts: 3, budgetUsd: 5, brief: { criteria: [] }, workflow: WorkflowSchema.parse({ ...simple, nodes: { ...simple.nodes, draft: { type: 'draft', tries, next } } }) })
const goes = (run, steps) => nextActions(run, steps)[0]

test('a limited error edge cannot send the same step back forever', () => {
  const run = withDraft([{ when: 'error', atMost: 1, to: 'draft' }, { to: 'check' }])
  for (const kinds of [['error'], ['interrupted'], ['error', 'interrupted']]) {
    const failures = (n) => Array.from({ length: n }, (_, i) => broken(kinds[i % kinds.length]))
    assert.equal(goes(run, failures(1)).do, 'draft')
    for (const n of [2, 3, 50]) assert.deepEqual(goes(run, failures(n)), { do: 'finish', status: 'failed', reason: 'fatal_error' })
  }
  // Tries inside a step come on top: two tries, once more through the arrow, two tries.
  const twice = withDraft([{ when: 'error', atMost: 1, to: 'draft' }, { to: 'check' }], 2)
  assert.deepEqual([1, 2, 3, 4].map((n) => goes(twice, Array.from({ length: n }, () => broken())).do), ['draft', 'draft', 'draft', 'finish'])
})

test('an error edge hands over when its limit is used up, and work that got done starts the count again', () => {
  const run = withDraft([{ when: 'error', atMost: 1, to: 'draft' }, { when: 'error', to: 'no' }, { to: 'check' }])
  assert.equal(goes(run, [broken()]).nodeId, 'draft')
  assert.deepEqual(goes(run, [broken(), broken()]), { do: 'finish', status: 'failed', reason: 'fatal_error' })
  const back = withDraft([{ when: 'error', atMost: 1, to: 'draft' }, { to: 'check' }])
  back.workflow.nodes.check.next.splice(1, 0, { when: 'failed', atMost: 'drafts', to: ['draft'] })
  const done = [broken(), step('draft', 'draft', { kind: 'draft', artifact: { sha256: 'a' }, summary: '' }), step('check', 'check', { kind: 'evaluation', evaluation: { pass: false, verdicts: [] } })]
  assert.equal(goes(back, [...done, broken()]).nodeId, 'draft')
  assert.equal(goes(back, [...done, broken(), broken()]).do, 'finish')
})

test('a limit on drafts is refused where a broken step never makes one', () => {
  const retry = (atMost) => problems(simple, { draft: { type: 'draft', next: [{ when: 'error', atMost, to: 'draft' }, { to: 'check' }] } })
  assert.match(retry('drafts'), /no limit: draft -> draft\..*a step that breaks does not/)
  assert.equal(retry(1), '')
  // Round through the check, still without a draft.
  const check = { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: 'draft', atMost: 'drafts' }, { to: 'no' }] }
  assert.match(problems(simple, { draft: { type: 'draft', next: [{ when: 'error', to: 'check' }, { to: 'check' }] }, check }), /no limit/)
  // Here each round does make a draft: the check is what broke.
  assert.equal(problems(simple, { check: { type: 'check', next: [{ when: 'passed', to: 'done' }, { when: 'error', to: 'draft', atMost: 'drafts' }, { to: 'no' }] } }), '')
})

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-graph-'))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

test('a marketplace employee with a broken workflow cannot be published', () => {
  const root = path.join(tmp, 'marketplace')
  fs.cpSync(new URL('../../marketplace', import.meta.url), root, { recursive: true })
  const skill = path.join(root, 'ams-marketing/skills/playbooks')
  fs.mkdirSync(path.join(skill, 'workflows'))
  const save = (kit) => fs.writeFileSync(path.join(skill, 'workflows/kit.json'), JSON.stringify(kit))
  save(KIT)
  assert.match(checkEntry(root, 'ams-marketing').join(), /no playbook names the workflow kit.json/)
  const book = path.join(skill, 'playbooks/linkedin-post.md')
  fs.writeFileSync(book, fs.readFileSync(book, 'utf8').replace(/^---\r?\n/, '---\nworkflow: kit.json\n'))
  assert.deepEqual(checkEntry(root, 'ams-marketing'), [])
  save({ ...KIT, nodes: { ...KIT.nodes, email: { ...KIT.nodes.email, employee: 'nobody', next: 'nowhere' } } })
  assert.match(checkEntry(root, 'ams-marketing').join(), /kit.json: "email" goes to "nowhere"/)
  save({ ...KIT, nodes: { ...KIT.nodes, email: { ...KIT.nodes.email, employee: 'nobody' } } })
  assert.match(checkEntry(root, 'ams-marketing').join(), /"nobody", who is not in the marketplace/)
})
