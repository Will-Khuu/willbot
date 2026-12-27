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
const { nextActions, openFailures, refuseDelegation, withHelp } = await import('./workflow.ts')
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
const step = (node, attempt, result, over = {}) => ({ id: `s${++n}`, node, attempt, status: 'done', costUsd: 0, result, ...over })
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
  const open = (...steps) => openFailures({ brief: plan.brief, workflow: null }, steps).map((f) => f.title)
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
  assert.deepEqual(openFailures({ brief: { criteria: [] }, workflow: null }, [draft(1), ok(1)]), [])
  // A joined file has its own faults and those of the parts in it.
  const part = step('child', 1, { kind: 'child', help: { planned: true, status: 'succeeded', artifact: { name: 'post.md' }, failed: [{ title: 'Sourced', findings: [] }] } }, { nodeId: 'post' })
  const joined = { ...draft(1), node: 'combine' }
  assert.deepEqual(open(part, joined, evaluated('check', 1, verdict('sections', false)), accept), ['sections', 'post.md: Sourced'])
})

test('help from before this was kept still reads, and files never share a name', () => {
  const file = { name: 'a.md', path: '/a.md', sha256: 'x', bytes: 1 }
  const old = HelpResultSchema.parse({ runId: 'r', employee: 'Ann', goal: 'g', status: 'succeeded', artifact: file, text: '' })
  assert.deepEqual([old.failed, old.notes], [[], []])
  const { brief } = withHelp({ brief: { sources: [file], background: [] } }, [old, { ...old, failed: [{ title: 'Sourced', findings: [] }] }, old])
  assert.deepEqual(brief.sources.map((s) => s.name), ['a.md', '2-a.md', '4-a.md'])
  assert.deepEqual(brief.background.map((b) => b.file.name), ['3-a.md'])
})

test('live tests count a draft somebody accepted apart from one that passed', async () => {
  const { endedAs, tally } = await import('../../scripts/ended.mjs')
  const open = [{ title: 'Sourced', findings: [] }]
  const endings = [
    endedAs({ status: 'succeeded', reason: 'passed' }, []), endedAs({ status: 'succeeded', reason: 'accepted' }, open),
    endedAs({ status: 'succeeded', reason: 'passed' }, open), endedAs({ status: 'waiting_human', reason: 'max_attempts' }, []),
  ]
  assert.equal(tally(endings), '1 passed by itself, 2 accepted by a person, 1 did not pass')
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
