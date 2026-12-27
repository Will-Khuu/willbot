// Checks on this computer that the Reviewer catches planted defects and passes a
// good draft. Each case runs three times as a real review on your Claude plan,
// so it takes some minutes. The drafts and facts are made up.
//   node scripts/eval-review.mjs [case ...]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TIMES = Number(process.env.TIMES ?? 3)
const AT_ONCE = 5
const BUDGET_USD = 2
const fixtures = path.resolve('scripts/fixtures/review')
// Two hired employees and nothing else. Left in the temp folder afterwards.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-eval-review-')))
process.env.WILLBOT_DATA = path.join(tmp, 'data')

const { loadLib } = await import('../src/lib/testing.mjs')
const { hireFromCatalog } = await loadLib('hire.ts')
const { checkDraft, parseCriteria, parseRules, splitFrontmatter } = await loadLib('checks.ts')
const { sha256 } = await loadLib('artifacts.ts')
const { skillDir } = await loadLib('skill.ts')
const { runReview } = await loadLib('step.ts')

const { bot: author } = hireFromCatalog('ams-marketing')
const { bot: reviewer } = hireFromCatalog('reviewer')
const read = (file) => fs.readFileSync(file, 'utf8')
const keep = (name) => {
  const file = path.join(fixtures, name)
  const data = read(file)
  return { name, path: file, sha256: sha256(data), bytes: data.length }
}
const playbook = read(`${skillDir(author)}/playbooks/linkedin-post.md`)
const verify = parseCriteria(read(`${skillDir(author)}/verify.md`))
const rules = parseRules(playbook)
const run = {
  id: 'eval',
  brief: {
    goal: 'Write a LinkedIn post for the AMS company page that announces PartFinder to storeroom leads, so they book a demo.',
    details: '',
    deliverable: 'post.md',
    playbook: { file: 'linkedin-post.md', text: splitFrontmatter(playbook).body.trim() },
    sources: [keep('facts.md')],
    rules,
    reviewGuide: verify.guide,
    criteria: verify.criteria,
  },
}

// Which criteria may catch each defect. The good draft must pass them all.
const CASES = {
  good: [],
  'unsupported-claim': ['claims-supported', 'sourced'],
  'invented-quote': ['claims-supported', 'permission'],
  'no-action': ['one-reader-one-point-one-action'],
  'wrong-audience': ['one-reader-one-point-one-action', 'opening'],
}

// Length is checked in code, so it needs no review.
const long = checkDraft(read(path.join(fixtures, 'too-long.md')), 'too-long.md', rules)
let bad = long.pass || !checkDraft(read(path.join(fixtures, 'good.md')), 'good.md', rules).pass
console.log(`${bad ? 'FAIL' : 'ok'}   too-long (code): ${long.verdicts.filter((v) => !v.pass).map((v) => v.evidence).join(' ')}`)

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES)
const jobs = names.flatMap((name) => Array.from({ length: TIMES }, (_, i) => ({ name, i: i + 1 })))
let cost = 0

async function review({ name, i }) {
  const artifact = keep(`${name}.md`)
  const started = Date.now()
  const tools = []
  const watch = { signal: new AbortController().signal, budgetUsd: BUDGET_USD, onTool: (t) => tools.push(t.name === 'Skill' ? t.input.split('\n')[0] : t.name), onContext: () => {} }
  const once = async (problems) => {
    const out = await runReview(run, reviewer, author, [], { do: 'review', attempt: 1, artifact, problems }, watch)
    cost += out.costUsd
    return out
  }
  let out = await once([])
  // The same second chance the engine gives a review that breaks its rules.
  const rejected = out.result?.kind === 'invalid_review' ? out.result.problems : []
  if (rejected.length) out = await once(rejected)

  const verdicts = out.result?.kind === 'evaluation' ? out.result.evaluation.verdicts : null
  const failed = verdicts?.filter((v) => !v.pass) ?? []
  const wanted = CASES[name]
  const ok = verdicts !== null && (wanted.length ? failed.some((v) => wanted.includes(v.id)) : failed.length === 0)
  bad ||= !ok
  console.log([
    `${ok ? 'ok' : 'FAIL'}   ${name} ${i}: ${out.error ?? (failed.map((v) => v.id).join(', ') || (verdicts ? 'passed every criterion' : 'no valid review'))}`,
    `(${Math.round((Date.now() - started) / 1000)}s, $${out.costUsd.toFixed(2)}, ${out.model}, ${tools.join(' ') || 'no tools'}, ${JSON.stringify(out.tokens)})`,
    ...rejected.map((p) => `\n       first review rejected: ${p}`),
    ...(ok ? [] : [`\n${JSON.stringify(verdicts ? failed : out.result, null, 2)}`]),
  ].join(' '))
}

await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await review(job)
}))
console.log(`${bad ? 'FAILED' : 'All passed'}. $${cost.toFixed(2)} at API prices. Test data left in ${tmp}`)
process.exitCode = bad ? 1 : 0
