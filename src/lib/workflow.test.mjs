import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const dir = new URL('.', import.meta.url).href
const sdk = 'export const query = () => {}; export const resolveSettings = () => {}; export const filterEscalatingDefaultMode = () => {}'
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@anthropic-ai/claude-agent-sdk') return { url: 'data:text/javascript,' + encodeURIComponent(sdk), shortCircuit: true }
    const local = context.parentURL?.startsWith(dir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
const { firstDraft, nextActions, openFailures, recoverHelp, refuseDelegation, withHelp } = await import('./workflow.ts')
const { checkDraft, count, describeRules, parseCriteria, parseRules, sectionOf } = await import('./checks.ts')
const nextAction = (...args) => nextActions(...args)[0]
const { HelpResultSchema } = await import('./runs.ts')
const { missedFigures, quoted, readReview } = await import('./judge.ts')
const { stepDenies } = await import('./step.ts')
hooks.deregister()

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-step-')))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const plan = { maxAttempts: 3, budgetUsd: 5, brief: { criteria: [{ id: 'clear', title: 'Clear', text: '' }] } }
let n = 0
const step = (node, attempt, result, over = {}) => ({ id: `s${++n}`, node, attempt, status: 'done', costUsd: 0, context: [], result, ...over })
const draft = (attempt, sha256 = `sha${attempt}`) => step('draft', attempt, { kind: 'draft', artifact: { name: 'a.md', path: '/a.md', sha256, bytes: 1 }, summary: '' })
const verdict = (id, pass, findings = 1, score = pass ? 3 : 1) => ({ id, title: id, by: 'reviewer', score, pass, evidence: '', findings: Array(pass ? 0 : findings).fill({ quote: '', problem: 'p', fix: 'f' }) })
const evaluated = (node, attempt, ...verdicts) => step(node, attempt, { kind: 'evaluation', evaluation: { pass: verdicts.every((v) => v.pass), verdicts } })
const ok = (attempt) => evaluated('check', attempt, verdict('file', true))
const next = (...steps) => nextAction(plan, steps)

test('each result leads to one next step', () => {
  assert.equal(next().do, 'draft')
  assert.equal(next(draft(1)).do, 'check')
  assert.equal(next(draft(1), ok(1)).do, 'review')
  assert.deepEqual(next(draft(1), ok(1), evaluated('review', 1, verdict('clear', true))), { do: 'finish', status: 'succeeded', reason: 'passed' })
  assert.equal(nextAction({ ...plan, brief: { criteria: [] } }, [draft(1), ok(1)]).do, 'finish')
})

test('a draft that fails a code check goes back without a review', () => {
  const action = next(draft(1), evaluated('check', 1, verdict('words', false)))
  assert.equal(action.do, 'draft')
  assert.equal(action.attempt, 2)
  assert.deepEqual(action.revision.failures.map((f) => f.title), ['words'])
})

test('a revision counts as progress when one old failure is gone, even if a new one appears', () => {
  const first = [draft(1), ok(1), evaluated('review', 1, verdict('a', false), verdict('b', true))]
  assert.equal(next(...first, draft(2), ok(2), evaluated('review', 2, verdict('a', true), verdict('b', false))).do, 'draft')
  assert.deepEqual(next(...first, draft(2), ok(2), evaluated('review', 2, verdict('a', false), verdict('b', true))).reason, 'no_improvement')
  const two = [draft(1), ok(1), evaluated('review', 1, verdict('a', false, 2)), draft(2), ok(2)]
  assert.equal(next(...two, evaluated('review', 2, verdict('a', false, 1))).do, 'draft')
})

test('an answer from the user gives a fresh set of drafts, and still an end', () => {
  const steps = []
  for (const attempt of [1, 2, 3]) steps.push(draft(attempt), ok(attempt), evaluated('review', attempt, verdict(`v${attempt}`, false)))
  assert.equal(next(...steps).reason, 'max_attempts')
  steps.push(step('human', 3, { kind: 'human', decision: 'revise', note: 'Shorter', by: 'user' }))
  const again = next(...steps)
  assert.equal(again.attempt, 4)
  assert.deepEqual(again.revision.notes, ['Shorter'])
  for (const attempt of [4, 5, 6]) steps.push(draft(attempt), ok(attempt), evaluated('review', attempt, verdict(`v${attempt}`, false)))
  assert.equal(next(...steps).reason, 'max_attempts')
})

test('broken tries end the run after three, and a plan limit never counts', () => {
  const broken = (status) => step('draft', 1, null, { status })
  assert.equal(next(broken('error'), broken('interrupted')).do, 'draft')
  assert.equal(next(broken('error'), broken('interrupted'), broken('error')).reason, 'fatal_error')
  assert.equal(next(...Array.from({ length: 9 }, () => broken('deferred'))).do, 'draft')
})

test('what is still open in a draft comes from its records, not from how the task ended', () => {
  const given = { ...plan.brief, sources: [], background: [] }
  const open = (...steps) => openFailures({ maxAttempts: 3, brief: given, workflow: null }, steps).map((f) => f.title)
  const accept = step('human', 1, { kind: 'human', decision: 'accept', note: '', by: 'user' })
  const reviewed = (attempt, pass) => evaluated('review', attempt, verdict('clear', pass))
  assert.deepEqual(open(draft(1), ok(1), reviewed(1, true)), [])
  // Accepting work that had passed takes nothing away from it.
  assert.deepEqual(open(draft(1), ok(1), reviewed(1, true), accept), [])
  assert.deepEqual(open(draft(1), ok(1), reviewed(1, false), accept), ['clear'])
  // Its length was fine, but no review of it could be trusted, or the money ran out first.
  assert.deepEqual(open(draft(1), ok(1), step('review', 1, { kind: 'invalid_review', problems: ['x'] }), accept), ['It was never reviewed'])
  assert.deepEqual(open(draft(1), accept), ['It was never reviewed'])
  // The second draft is the same file, so what was wrong with the first still is.
  assert.deepEqual(open(draft(1, 'a'), ok(1), reviewed(1, false), draft(2, 'a'), accept), ['clear'])
  assert.deepEqual(open(draft(1), ok(1), reviewed(1, true), draft(2), accept), ['It was never reviewed'])
  assert.deepEqual(openFailures({ maxAttempts: 3, brief: { ...given, criteria: [] }, workflow: null }, [draft(1), ok(1)]), [])
  // A correction that passed leaves nothing of the old failure, and one nobody judged leaves all of it.
  assert.deepEqual(open(draft(1), ok(1), reviewed(1, false), draft(2), ok(2), reviewed(2, true)), [])
  assert.deepEqual(open(draft(1), ok(1), reviewed(1, false), draft(2), accept), ['clear', 'It was never reviewed'])
  // A review that breaks later takes nothing from one that ended.
  assert.deepEqual(open(draft(1), ok(1), reviewed(1, true), step('review', 1, null, { status: 'error' })), [])
  // Two reviews of the same file each keep their own verdict, until the same one judges it again.
  const by = (nodeId, pass) => ({ ...reviewed(1, pass), nodeId })
  const two = {
    start: ['draft'],
    nodes: {
      draft: { type: 'draft', tries: 3, next: [{ to: ['facts'] }] }, facts: { type: 'review', tries: 3, next: [{ to: ['tone'] }] }, tone: { type: 'review', tries: 3, next: [{ to: ['you'] }] },
      you: { type: 'human', next: [{ when: 'accept', to: ['done'] }, { to: ['facts'] }] }, done: { type: 'end', status: 'succeeded' },
    },
  }
  const both = (...steps) => openFailures({ maxAttempts: 3, brief: given, workflow: two }, steps).map((f) => f.title)
  const again = step('human', 1, { kind: 'human', decision: 'revise', note: '', by: 'user' }, { nodeId: 'you' })
  const yes = { ...accept, nodeId: 'you' }
  assert.deepEqual(both(draft(1), by('facts', false), by('tone', true), yes), ['clear'])
  assert.deepEqual(both(draft(1), by('facts', false), by('tone', true), again, by('facts', true), by('tone', true), yes), [])
  // The money ran out before the second one, and a review that was done once can't be missing.
  assert.deepEqual(both(draft(1), by('facts', true), yes), ['A required review never ran'])
  assert.deepEqual(both(draft(1), by('facts', true)), ['A required review never ran'])
  assert.deepEqual(both(draft(1), by('facts', true), by('tone', true), again, yes), [])
  // A review on a way that was not taken is not missing.
  const fork = { ...two, nodes: { ...two.nodes, facts: { type: 'review', tries: 3, next: [{ when: 'passed', to: ['you'] }, { to: ['tone'] }] } } }
  const forked = (...steps) => openFailures({ maxAttempts: 3, brief: given, workflow: fork }, steps).map((f) => f.title)
  assert.deepEqual(forked(draft(1), by('facts', true), yes), [])
  assert.deepEqual(forked(draft(1), by('facts', false), yes), ['clear', 'A required review never ran'])
  // It passed, but the workflow still had to work on it. A change the user asked for is no such work.
  const polish = { ...two, nodes: { ...two.nodes, facts: { type: 'review', tries: 3, next: [{ to: ['polish'] }] }, polish: { type: 'draft', tries: 3, next: [{ to: ['tone'] }] }, you: { ...two.nodes.you, next: [{ when: 'accept', to: ['done'] }, { to: ['polish'] }] } } }
  const polished = (...steps) => openFailures({ maxAttempts: 3, brief: given, workflow: polish }, steps).map((f) => f.title)
  assert.deepEqual(polished(draft(1), by('facts', true), yes), ['The work on it was stopped early'])
  assert.deepEqual(polished(draft(1), by('facts', true), { ...draft(2), nodeId: 'polish' }, { ...by('tone', true), attempt: 2 }, { ...again, attempt: 2 }, { ...yes, attempt: 2 }), [])
  // Before accepted files were kept apart, a review could take one as proof.
  const bad = { name: 'table.md', path: '/t', sha256: 'bad', bytes: 1 }
  const help = step('child', 1, { kind: 'child', help: { planned: false, employee: 'Ann', status: 'succeeded', artifact: bad, text: '', failed: [{ title: 'Sourced', findings: [] }], notes: [] } })
  const cited = (what) => ({ ...reviewed(1, true), context: [{ what, source: 'table.md', chars: 1, sha256: 'bad', leftOut: false }] })
  assert.deepEqual(open(help, draft(1), ok(1), cited('Source')), ['Its review counted an unproven file as a source'])
  assert.deepEqual(open(help, draft(1), ok(1), cited('Background, not a source')), [])
  const past = { status: 'succeeded', maxAttempts: 3, brief: given, workflow: null }
  const score = (what) => firstDraft(past, [help, draft(1), ok(1), cited(what)])
  assert.equal(score('Background, not a source')?.passed, true)
  assert.notEqual(score('Source')?.passed, true)
  // Yes to going on is no yes to the file. Once it was offered as finished, more work is extra.
  const viaGate = { ...polish, nodes: { ...polish.nodes, facts: { type: 'review', tries: 3, next: [{ to: ['gate'] }] }, gate: { type: 'human', next: [{ when: 'accept', to: ['polish'] }, { to: ['draft'] }] } } }
  const gated = (...steps) => openFailures({ maxAttempts: 3, brief: given, workflow: viaGate }, steps).map((f) => f.title)
  const go = { ...accept, nodeId: 'gate' }
  assert.deepEqual(gated(draft(1), by('facts', true), go, yes), ['The work on it was stopped early'])
  assert.deepEqual(gated(draft(1), by('facts', true), { ...again, nodeId: 'gate' }, yes), ['The work on it was stopped early'])
  const final = [draft(1), by('facts', true), go, { ...draft(2), nodeId: 'polish' }, { ...by('tone', true), attempt: 2 }]
  assert.deepEqual(gated(...final, { ...yes, attempt: 2 }), [])
  assert.deepEqual(gated(...final, { ...again, attempt: 2 }, { ...yes, attempt: 2 }), [])
  // A joined file has its own faults and those of the parts in it.
  const part = step('child', 1, { kind: 'child', help: { planned: true, employee: 'Ann', status: 'succeeded', artifact: { ...bad, name: 'post.md' }, failed: [{ title: 'Sourced', findings: [] }], notes: [] } }, { nodeId: 'post' })
  const joined = { ...draft(1), node: 'combine', nodeId: 'kit' }
  const kit = (parts, ...steps) => openFailures({ maxAttempts: 3, brief: given, workflow: { start: ['post'], nodes: { post: { type: 'task', tries: 1, next: [{ to: ['kit'] }] }, kit: { type: 'combine', parts, tries: 3, next: [{ to: ['check'] }] }, check: { type: 'check', tries: 3, next: [{ to: ['human'] }] }, human: { type: 'human', next: [{ to: ['done'] }] }, done: { type: 'end', status: 'succeeded' } } } }, steps).map((f) => f.title)
  const check = (pass) => evaluated('check', 1, verdict('sections', pass))
  assert.deepEqual(kit(['post'], part, joined, check(false), accept), ['sections', 'post.md: Sourced'])
  // What counts is the part as it was when the file was joined.
  assert.deepEqual(kit(['post'], part, joined, check(true), { ...part, result: { kind: 'child', help: { ...part.result.help, failed: [] } } }), ['post.md: Sourced'])
  assert.deepEqual(kit(['post', 'email'], part, joined, check(true)), ['The part "email" is missing', 'post.md: Sourced'])
})

test('help from before this was kept still reads, and files never share a name', () => {
  const file = { name: 'a.md', path: '/a.md', sha256: 'x', bytes: 1 }
  const old = HelpResultSchema.parse({ runId: 'r', employee: 'Ann', goal: 'g', status: 'succeeded', artifact: file, text: '' })
  // It doesn't say how it ended, and that is no pass.
  assert.deepEqual([old.failed, old.notes], [null, []])
  assert.equal(withHelp({ brief: { sources: [], background: [] } }, [old]).brief.sources.length, 0)
  const passed = { ...old, failed: [] }
  const { brief } = withHelp({ brief: { sources: [file], background: [] } }, [passed, { ...old, failed: [{ title: 'Sourced', findings: [] }] }, passed])
  assert.deepEqual(brief.sources.map((s) => s.name), ['a.md', '2-a.md', '4-a.md'])
  assert.deepEqual(brief.background.map((b) => b.file.name), ['3-a.md'])
})

test('the outcome of an old result comes from its own records, never from its words', () => {
  const steps = [draft(1), ok(1), evaluated('review', 1, verdict('clear', true))]
  const child = { status: 'succeeded', reason: 'passed', brief: { ...plan.brief, sources: [], background: [] }, workflow: null }
  const old = { runId: 'r', planned: false, employee: 'Ann', goal: 'g', status: 'succeeded', artifact: steps[0].result.artifact, text: 'You accepted it as it is.', failed: null, notes: [] }
  assert.deepEqual([recoverHelp(old, child, steps).failed, recoverHelp(old, child, steps).text], [[], 'Passed every check.'])
  const lies = { ...old, text: 'Passed every check.' }
  for (const [run, kept] of [[null, []], [child, []], [child, [{ ...draft(1, 'other') }]], [{ ...child, status: 'cancelled' }, steps]]) {
    const { failed, text } = recoverHelp(lies, run, kept)
    assert.deepEqual([failed.length, /not known whether it passed/.test(text)], [1, true])
  }
  assert.deepEqual(recoverHelp({ ...old, artifact: null }, null, []).failed, [])
})

test('a first draft passes only when everything it had to go through ended in a pass', () => {
  const first = (steps, run = {}) => {
    const r = firstDraft({ status: 'waiting_human', maxAttempts: 3, brief: { ...plan.brief, sources: [], background: [] }, workflow: null, ...run }, steps)
    return r && [r.complete, r.passed]
  }
  const review = (attempt, pass) => evaluated('review', attempt, verdict('clear', pass))
  const invalid = step('review', 1, { kind: 'invalid_review', problems: ['x'] })
  assert.deepEqual(first([draft(1), ok(1), review(1, true)]), [true, true])
  assert.deepEqual(first([draft(1), ok(1), invalid, invalid]), [false, false])
  assert.deepEqual(first([draft(1), ok(1), invalid, review(1, true)]), [true, true])
  assert.deepEqual(first([draft(1), ok(1), review(1, false), step('human', 1, { kind: 'human', decision: 'accept', note: '', by: 'user' })]), [true, false])
  assert.deepEqual(first([draft(1), ok(1), review(1, false), draft(2), ok(2), review(2, true)]), [true, false])
  // It never reached the review, and didn't need to.
  assert.deepEqual(first([draft(1), evaluated('check', 1, verdict('words', false))]), [true, false])
  // Nobody asked for a review.
  assert.deepEqual(first([draft(1), ok(1)], { brief: { criteria: [], sources: [], background: [] } }), [true, true])
  const codeOnly = { start: ['draft'], nodes: { draft: { type: 'draft', tries: 3, next: [{ to: ['check'] }] }, check: { type: 'check', tries: 3, next: [{ to: ['done'] }] }, done: { type: 'end', status: 'succeeded' } } }
  assert.deepEqual(first([draft(1), ok(1)], { workflow: codeOnly }), [true, true])
  // Still at it, or stopped by the user.
  assert.equal(first([draft(1), ok(1)], { status: 'running' }), null)
  assert.equal(first([draft(1), ok(1)], { status: 'cancelled' }), null)
  // A question or help before it doesn't make it a later draft, and a delivery without a file is one that failed.
  const asked = step('draft', 1, { kind: 'missing', questions: ['q'] })
  const said = step('human', 1, { kind: 'human', decision: 'revise', note: 'x', by: 'user' })
  assert.deepEqual(first([asked, said, draft(2), ok(2), review(2, true)]), [true, true])
  const empty = step('draft', 1, { kind: 'draft', artifact: null, summary: '' })
  assert.deepEqual(first([empty, evaluated('check', 1, verdict('file', false)), draft(2), ok(2), review(2, true)]), [true, false])
  // The user looks at it before its review: waiting for them it is undecided, sent back it did not pass.
  const gated = {
    start: ['draft'],
    nodes: {
      draft: { type: 'draft', tries: 3, next: [{ to: ['gate'] }] }, gate: { type: 'human', next: [{ when: 'accept', to: ['review'] }, { to: ['draft'] }] },
      review: { type: 'review', tries: 3, next: [{ to: ['done'] }] }, done: { type: 'end', status: 'succeeded' },
    },
  }
  const at = (decision) => ({ ...step('human', 1, { kind: 'human', decision, note: '', by: 'user' }), nodeId: 'gate' })
  assert.equal(first([draft(1)], { workflow: gated }), null)
  assert.deepEqual(first([draft(1), at('accept'), review(1, true)], { workflow: gated }), [true, true])
  assert.deepEqual(first([draft(1), at('revise'), draft(2), { ...at('accept'), attempt: 2 }, review(2, true)], { workflow: gated }), [false, false])
  // Its format was fine, but the user sent it back before the review it was on its way to.
  const checkFirst = { ...gated, nodes: { ...gated.nodes, draft: { type: 'draft', tries: 3, next: [{ to: ['check'] }] }, check: { type: 'check', tries: 3, next: [{ to: ['gate'] }] } } }
  const again = [draft(2), ok(2), { ...at('accept'), attempt: 2 }, review(2, true)]
  assert.deepEqual(first([draft(1), ok(1), at('revise'), ...again], { workflow: checkFirst }), [false, false])
  assert.deepEqual(first([draft(1), ok(1), at('accept'), review(1, true)], { workflow: checkFirst }), [true, true])
  // Nobody has decided yet, or the user stopped there.
  assert.equal(first([draft(1), ok(1)], { workflow: checkFirst }), null)
  assert.equal(first([draft(1), ok(1), at('cancel')], { workflow: checkFirst, status: 'cancelled' }), null)
  // What its check found still counts.
  assert.deepEqual(first([draft(1), evaluated('check', 1, verdict('words', false)), at('revise'), ...again], { workflow: checkFirst }), [true, false])
  // A joined file goes by the parts it was made from, not by what a later one had.
  const kitFlow = {
    start: ['post'],
    nodes: {
      post: { type: 'task', tries: 1, next: [{ to: ['kit'] }] }, kit: { type: 'combine', parts: ['post'], tries: 3, next: [{ to: ['check'] }] },
      check: { type: 'check', tries: 3, next: [{ to: ['you'] }] }, you: { type: 'human', next: [{ when: 'accept', to: ['done'] }, { to: ['post'] }] }, done: gated.nodes.done,
    },
  }
  const post = (attempt, artifact, failed = []) => step('child', attempt, { kind: 'child', help: { planned: true, employee: 'Ann', goal: '', status: artifact ? 'succeeded' : 'failed', artifact, text: 'x', failed, notes: [] } }, { nodeId: 'post' })
  const joined = (attempt) => ({ ...draft(attempt), node: 'combine', nodeId: 'kit' })
  const redo = { ...step('human', 1, { kind: 'human', decision: 'revise', note: '', by: 'user' }), nodeId: 'you' }
  const file = { name: 'post.md', path: '/post.md', sha256: 'post', bytes: 1 }
  const kit = (...steps) => first(steps, { workflow: kitFlow })
  assert.deepEqual(kit(post(1, file), joined(1), ok(1)), [true, true])
  assert.deepEqual(kit(post(1, null), joined(1), ok(1), redo, post(1, file), joined(2), ok(2)), [true, false])
  assert.deepEqual(kit(post(1, file), joined(1), ok(1), redo, post(1, null), joined(2), ok(2)), [true, true])
  assert.deepEqual(kit(post(1, file, [{ title: 'Sourced', findings: [] }]), joined(1), ok(1)), [true, false])
  // Nothing in this workflow judges a draft, so there is no score.
  assert.equal(first([draft(1)], { status: 'succeeded', workflow: { start: ['draft'], nodes: { draft: { type: 'draft', tries: 3, next: [{ to: ['done'] }] }, done: gated.nodes.done } } }), null)
})

test('live tests count a draft somebody accepted apart from one that passed', async () => {
  const { endedAs, tally } = await import('../../scripts/ended.mjs')
  const open = [{ title: 'Sourced', findings: [] }]
  const endings = [
    endedAs({ status: 'succeeded', reason: 'passed' }, []), endedAs({ status: 'succeeded', reason: 'accepted' }, open),
    endedAs({ status: 'succeeded', reason: 'passed' }, open), endedAs({ status: 'waiting_human', reason: 'max_attempts' }, []),
  ]
  assert.equal(tally(endings), '1 passed by itself, 2 accepted by a person, 1 did not pass')
  const { firstDraftTotals, firstDraftWords } = await import('../../scripts/ended.mjs')
  const v = (id, pass) => ({ id, pass, score: pass ? 3 : 0 })
  const passed = { complete: true, passed: true, verdicts: [v('words', true), v('clear', true)], problems: [] }
  const failed = { ...passed, passed: false, verdicts: [v('words', true), v('clear', false)] }
  const invalid = { complete: false, passed: false, verdicts: [v('words', true)], problems: ['It left out "40%".'] }
  assert.equal(firstDraftWords({ ...passed, passed: false, problems: ['The part "post" is missing.'] }), 'The part "post" is missing.')
  assert.deepEqual([passed, failed, invalid, null].map(firstDraftWords),
    ['passed', 'failed clear', 'not fully checked, the review was invalid: It left out "40%".', 'no first draft was judged'])
  assert.equal(firstDraftTotals([passed, failed, invalid]), 'First drafts passed 1/3, 1 not fully checked. 9/12 points in the 2 fully checked.')
  assert.equal(firstDraftTotals([invalid]), 'First drafts passed 0/1, 1 not fully checked. No points, because none was fully checked.')
})

test('who may pass a task on', () => {
  assert.equal(refuseDelegation(['chief'], 'writer'), null)
  assert.match(refuseDelegation(['chief'], 'chief'), /itself/)
  assert.match(refuseDelegation(['chief', 'writer'], 'chief'), /circle/)
  assert.match(refuseDelegation(['a', 'b', 'c', 'd'], 'e'), /at most/)
  // A workflow may keep a part with whoever runs it, but not give it to someone who waits.
  assert.equal(refuseDelegation(['chief', 'writer'], 'writer', true), null)
  assert.match(refuseDelegation(['chief', 'writer'], 'chief', true), /circle/)
})

const post = (words, extra = '') => `# LinkedIn post\n\n## Post\n\n${Array(words).fill('word').join(' ')} ${extra}\n\n## Image\n\nA photo.\n`

test('limits written in a playbook are checked in the section they name', () => {
  const rules = parseRules('---\nsections: Post, Image\nwords: Post 60-150\nlinks: Post 0-1\nhashtags: Post 0-3\n---\n# x\n')
  assert.equal(describeRules(rules).length, 4)
  const failing = (text) => checkDraft(text, 'a.md', rules).verdicts.filter((v) => !v.pass).map((v) => v.id)
  assert.deepEqual(failing(post(100, 'https://example.com/a #one #two #three')), [])
  assert.deepEqual(failing(post(151)), ['words-post'])
  assert.deepEqual(failing(post(100, 'https://example.com/a and www.example.org')), ['links-post'])
  assert.deepEqual(failing(post(100, '#a1 #b1 #c1 #d1')), ['hashtags-post'])
  assert.deepEqual(failing('## Post\n\nhi'), ['sections', 'words-post'])
  assert.deepEqual(failing(null), ['file-exists'])
  assert.throws(() => parseRules('---\nwords: about 100\n---\n'), /should look like/)
})

test('counting ignores what a reader never sees', () => {
  assert.equal(count('words', 'Find **any** part [CONFIRM: Scott/Adam] - [here](https://example.com/x) #cmms'), 4)
  assert.equal(count('links', '[a](https://example.com/x/) and https://www.example.com/x.'), 1)
  assert.equal(sectionOf('## A\none\n### B\ntwo\n## C\nthree', 'a'), 'one\n### B\ntwo')
})

test("criteria come from the numbered list in the shipped verify.md", () => {
  const { guide, criteria } = parseCriteria(fs.readFileSync(new URL('../../marketplace/ams-marketing/skills/playbooks/verify.md', import.meta.url), 'utf8'))
  assert.equal(criteria.length, 11)
  assert.equal(criteria[0].id, 'sourced')
  assert.match(criteria[0].text, /Every claim about AMS/)
  assert.match(guide, /copy-editing/)
  assert.equal(new Set(criteria.map((c) => c.id)).size, 11)
})

const brief = { criteria: [{ id: 'clear', title: 'Clear', text: '' }] }
const sources = [{ name: 'facts.md', text: 'PartFinder searches the parts list by **photo**.' }]
const DRAFT = 'PartFinder searches by photo. It halves downtime.'
const review = (over = {}) => ({
  claims: [{ quote: 'PartFinder searches by photo', source: 'facts.md', source_quote: 'searches the parts list by photo', supported: true }],
  criteria: [{ id: 'clear', evidence: '', findings: [], score: 3 }],
  ...over,
})
const read = (over) => readReview(review(over), brief, DRAFT, sources)

test('a review counts only when its quotes are real and every criterion is scored once', () => {
  assert.equal(read().evaluation.pass, true)
  const problems = (over) => read(over).problems.join(' ')
  assert.match(problems({ criteria: [] }), /exactly once/)
  assert.match(problems({ criteria: [{ id: 'clear', evidence: '', findings: [], score: 1 }] }), /without a finding/)
  assert.match(problems({ criteria: [{ id: 'clear', evidence: '', score: 1, findings: [{ quote: 'never written', problem: 'p', fix: 'f' }] }] }), /not in the draft/)
  assert.match(problems({ claims: [{ quote: 'PartFinder searches by photo', source: 'facts.md', source_quote: 'saves money', supported: true }] }), /not in facts\.md/)
  assert.equal(readReview('PASS', brief, DRAFT, sources).ok, false)
})

test('an unsupported claim fails the draft whatever the scores say, unless it is tagged', () => {
  const claim = (quote) => ({ claims: [{ quote, source: 'none', source_quote: '', supported: false }] })
  const { evaluation } = read(claim('It halves downtime.'))
  assert.equal(evaluation.pass, false)
  assert.equal(evaluation.verdicts[0].id, 'claims-supported')
  const tagged = readReview(review(claim('It halves downtime [CONFIRM: Scott]')), brief, 'It halves downtime [CONFIRM: Scott].', sources)
  assert.equal(tagged.evaluation.pass, true)
})

test('a review that leaves out a percentage, an amount or a multiple is sent back', () => {
  const facts = [{ name: 'facts.md', text: 'In the trial PartFinder cut searching by 40%.' }]
  const good = { quote: 'PartFinder cuts searching by 40%', source: 'facts.md', source_quote: 'cut searching by 40%', supported: true }
  const of = (draft, claims) => readReview(review({ claims }), brief, draft, facts)
  assert.equal(of('PartFinder cuts searching by 40%.', [good]).evaluation.pass, true)
  assert.equal(of('PartFinder finds parts by photo.', []).evaluation.pass, true)
  assert.match(of('PartFinder cuts searching by 40%.', []).problems.join(), /says "40%", and none of your claims covers it/)
  // One is caught, the other is not.
  const two = 'PartFinder cuts searching by 40%. It saves $5,000 a year.'
  assert.deepEqual(of(two, [good]).problems.length, 1)
  assert.match(of(two, [good]).problems[0], /\$5,000/)
  const none = { quote: 'It saves $5,000 a year', source: 'none', source_quote: '', supported: false }
  assert.deepEqual(of(two, [good, none]).evaluation.verdicts[0].findings.map((f) => f.quote), ['It saves $5,000 a year'])
  // A claim that isn't in the draft covers nothing.
  assert.match(of('It cuts cost by 30%.', [{ ...none, quote: 'Sales grew 30%' }]).problems.join(), /says "30%"/)
})

test('figures are found however they are written, and nothing else is', () => {
  const missed = (text, ...claims) => missedFigures(text, claims)
  assert.deepEqual(missed('**40**% less, 12.5 percent, $1.2 million, €900, USD 5,000, 300 dollars, 3x, 4×, 5-fold, 6 times faster'),
    ['40%', '12.5 percent', '$1.2 million', '€900', 'USD 5,000', '300 dollars', '3x', '4×', '5-fold', '6 times'])
  assert.deepEqual(missed('30–40% less for $5k', '40 percent less', 'only $5K'), [])
  assert.deepEqual(missed('$5 million', '$5'), ['$5 million'])
  assert.deepEqual(missed('Release 9.2 on 2027-01-15, 12 parts, 3 times a week, 1920x1080, a 3 x 5 card, https://example.com/a%20b?p=40%'), [])
  // A tag speaks for the figure before it, not for the whole paragraph.
  assert.deepEqual(missed('It saves 40% [CONFIRM: Scott]. [CONFIRM: is it 30%?]'), [])
  assert.deepEqual(missed('It saves 40%. It costs $5 [CONFIRM].'), ['40%'])
})

test('a customer email has a short subject and no blank part', () => {
  const rules = parseRules(fs.readFileSync(new URL('../../marketplace/ams-marketing/skills/playbooks/playbooks/customer-email.md', import.meta.url), 'utf8'))
  const failing = ({ subject = 's'.repeat(49), words = 149, plain = 'Hello.', to = 'All customers' }) => {
    const text = `## Send to\n\n${to}\n\n## Subject\n\n${subject}\n\n## Email\n\n${'word '.repeat(words)}\n\n## Plain text\n\n${plain}\n`
    return checkDraft(text, 'email.md', rules).verdicts.filter((v) => !v.pass).map((v) => `${v.id}: ${v.evidence}`)
  }
  assert.deepEqual(failing({}), [])
  assert.deepEqual(failing({ subject: 's'.repeat(50) }), ['characters-subject: 50 characters, allowed 1 to 49.'])
  assert.deepEqual(failing({ words: 150 }), ['words-email: 150 words, allowed 1 to 149.'])
  assert.deepEqual(failing({ plain: '' }), ['sections: Empty: Plain text.'])
  assert.deepEqual(failing({ plain: '<!-- to do -->' }), ['sections: Empty: Plain text.'])
  assert.deepEqual(failing({ to: ' ' }), ['sections: Empty: Send to.'])
  assert.equal(failing({ subject: '' }).length, 2)
  // Three ideas and a choice are not a subject line.
  assert.match(failing({ subject: '1. Find parts by photo\n2. Photo in, part out\n\n**Chosen:** Photo in, part out' })[0], /characters-subject/)
  assert.equal(count('characters', '**Find parts by photo** [CONFIRM: Scott]\n'), 19)
})

test('quotes match on words, not on marks or part of a word', () => {
  assert.equal(quoted('searches the parts list by photo', sources[0].text), true)
  assert.equal(quoted('PartFinder … photo', sources[0].text), true)
  assert.equal(quoted('art', sources[0].text), false)
  assert.equal(quoted('…', sources[0].text), false)
})

test('a step reads its own folders and writes only its work folder', () => {
  const cwd = path.join(tmp, 'employee')
  const work = path.join(tmp, 'work')
  fs.mkdirSync(cwd)
  fs.mkdirSync(work)
  fs.writeFileSync(path.join(tmp, 'secret.md'), 'x')
  fs.symlinkSync(tmp, path.join(cwd, 'out'))
  const denies = (tool, input) => stepDenies(tool, input, cwd, ['Read', 'Glob', 'Grep', 'Skill', 'Write'], { read: [cwd], write: [work] })
  assert.equal(denies('Read', { file_path: 'notes.md' }), null)
  assert.equal(denies('Write', { file_path: path.join(work, 'post.md') }), null)
  assert.equal(denies('Glob', { pattern: '**/*.md' }), null)
  assert.match(denies('Write', { file_path: 'post.md' }), /may write only/)
  assert.match(denies('Write', { file_path: path.join(work, '..', 'x.md') }), /may write only/)
  assert.match(denies('Read', { file_path: path.join(tmp, 'secret.md') }), /outside this task/)
  assert.match(denies('Read', { file_path: 'out/secret.md' }), /outside this task/)
  assert.match(denies('Glob', { pattern: '../*.md' }), /pattern inside/)
  assert.match(denies('Bash', { command: 'ls' }), /not available/)
  assert.match(denies('mcp__gmail__send', {}), /not available/)
})
