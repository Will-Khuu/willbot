// Runs the same made-up AMS tasks on real drafts and reviews, and reports how
// good the first drafts are next to the tokens they used. Run it on two versions
// of will-bot to see whether giving a step less changed the work. Uses your
// Claude plan and takes some minutes.
//   node scripts/eval-context.mjs [tries] [conflicts] [customer-email.md]
// conflicts: how many more emails to write with a saved rule that the playbook
// forbids. They are reported apart, because no draft can follow both. The last
// one limits the other tasks to one playbook.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'

const TRIES = Number(process.argv[2] ?? 3)
const CONFLICTS = Number(process.argv[3] ?? 1)
const ONLY = process.argv[4]
const LIMIT_MS = 45 * 60 * 1000
// Left in the temp folder afterwards.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-eval-context-')))
process.env.WILLBOT_DATA = path.join(tmp, 'data')
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('package.json')) return { ...next(specifier, context), importAttributes: { type: 'json' } }
    const ours = context.parentURL?.includes('/src/lib/') && specifier.startsWith('./') && !path.extname(specifier)
    return next(ours ? `${specifier}.ts` : specifier, context)
  },
})
const { hireFromCatalog } = await import('../src/lib/hire.ts')
const { createBot, updateBot, writeMemory } = await import('../src/lib/store.ts')
const engine = await import('../src/lib/engine.ts')
const { firstEvaluation, latestArtifact, openFailures } = await import('../src/lib/workflow.ts')
const { readArtifact } = await import('../src/lib/artifacts.ts')
const { tokensOf, spent } = await import('../src/lib/runs.ts')
const runs = await import('../src/lib/runStore.ts')
const { endedAs, tally } = await import('./ended.mjs')

// Rules the drafts must follow, and notes that have nothing to do with them.
// signatory.md backs the signature, and the playbook asks for a real person.
const NEEDED = ['Sign every customer email about PartFinder as Maya Torres, Customer Success Lead.', 'Never use exclamation marks.', 'Write "JD Edwards" in full, not "JDE", in anything customers read.']
const CONFLICT = 'Sign every customer email "The AMS storeroom team".'
const UNRELATED = [
  'The office printer on the second floor needs a new toner cartridge.', "Their sister's birthday dinner is on 14 March.", 'The home router password hint is the name of the first dog.',
  'The kitchen contractor comes on Tuesdays.', 'Car service is due at 60,000 km.', 'The gym membership renews in June.',
]
const TASKS = [
  { playbook: 'linkedin-post.md', deliverable: 'post.md', goal: 'Write a LinkedIn post for the AMS company page that announces PartFinder to storeroom leads, so they book a demo.' },
  { playbook: 'customer-email.md', deliverable: 'email.md', goal: 'Write an email to current AMS customers, for storeroom leads, that announces PartFinder, so they book a demo.' },
]
const { bot: author } = hireFromCatalog('ams-marketing')
hireFromCatalog('reviewer')
// Someone the writer could ask for help, though neither task needs it.
hireFromCatalog('ams-reporting')
const remember = (needed) => writeMemory(author.id, [...UNRELATED.slice(0, 3), ...needed, ...UNRELATED.slice(3)].map((text) => ({ date: '2026-12-01', text })))
// Paused, so the results don't start a chat.
const { id: requester } = createBot('Requester', 'Asks for work.')
updateBot(requester, { paused: true })

const started = Date.now()
const sources = ['facts.md', 'signatory.md'].map((f) => path.resolve('scripts/fixtures/review', f))
const start = async (t) => (await engine.startTask({ requesterId: requester, employeeId: author.id, sources, maxAttempts: 1, ...t })).id
const ids = []
remember(NEEDED)
for (let i = 0; i < TRIES; i++) for (const t of TASKS) if (!ONLY || t.playbook === ONLY) ids.push(await start(t))
// A task keeps what was remembered when it started.
remember([CONFLICT, ...NEEDED.slice(1)])
const conflicts = []
for (let i = 0; i < CONFLICTS; i++) conflicts.push(await start(TASKS.find((t) => t.playbook === 'customer-email.md')))
while ([...ids, ...conflicts].some((id) => ['queued', 'running'].includes(runs.getRun(id).status))) {
  if (Date.now() - started > LIMIT_MS) throw new Error('Gave up waiting.')
  engine.pump()
  await pause(2000)
}

const ending = (id) => endedAs(runs.getRun(id), openFailures(runs.getRun(id), runs.stepsOf(id)))
const total = { passed: 0, points: 0, of: 0, followed: 0, rules: 0, tokens: 0, cost: 0, dropped: 0, needed: 0 }
for (const id of ids) {
  const run = runs.getRun(id)
  const steps = runs.stepsOf(id)
  const { file } = run.brief.playbook
  const artifact = latestArtifact(steps)
  const text = artifact ? readArtifact(artifact) : ''
  const verdicts = steps.flatMap((s) => (s.result?.kind === 'evaluation' ? s.result.evaluation.verdicts : []))
  const t = tokensOf(steps)
  const rules = [text !== '' && !text.includes('!'), text !== '' && !/\bJDE\b/.test(text), ...(file === 'customer-email.md' ? [text.includes('Maya Torres')] : [])]
  const followed = rules.filter(Boolean).length
  total.passed += firstEvaluation(steps)?.pass ? 1 : 0
  total.points += verdicts.reduce((n, v) => n + v.score, 0)
  total.of += verdicts.length * 3
  total.followed += followed
  total.rules += rules.length
  total.tokens += t.input + t.cacheWrite + t.cacheRead + t.output
  total.cost += spent(steps)
  for (const n of run.brief.notes ?? []) if (!n.keep) total[UNRELATED.includes(n.text) ? 'dropped' : 'needed']++
  const failed = verdicts.filter((v) => !v.pass).map((v) => v.id).join(', ')
  const work = steps.filter((s) => s.costUsd > 0).map((s) => `${s.node} ${Math.round((s.tokens.input + s.tokens.cacheWrite + s.tokens.cacheRead) / 1000)}k in, $${s.costUsd.toFixed(2)}`)
  console.log(`${file}: ${steps.at(-1)?.error ?? (failed ? `failed ${failed}` : 'passed')}; saved rules followed ${followed}/${rules.length}; ${work.join('; ')}`)
}
console.log(`${tally(ids.map(ending))}. First drafts passed ${total.passed}/${ids.length}, ${total.points}/${total.of} points, saved rules followed ${total.followed}/${total.rules}.`)
console.log(`${Math.round(total.tokens / ids.length / 1000)}k tokens and $${(total.cost / ids.length).toFixed(2)} per task. ${Math.round((Date.now() - started) / 1000)}s.`)
console.log(`Notes left out: ${total.dropped}/${UNRELATED.length * ids.length} unrelated, ${total.needed} needed. Data in ${tmp}`)
for (const id of conflicts) {
  const steps = runs.stepsOf(id)
  const artifact = latestArtifact(steps)
  const text = artifact ? readArtifact(artifact) : ''
  const failed = steps.flatMap((s) => (s.result?.kind === 'evaluation' ? s.result.evaluation.verdicts : [])).filter((v) => !v.pass).map((v) => v.id).join(', ')
  console.log(`Not counted above, saved rule against the playbook: ${ending(id)}${failed && ` (${failed})`}; signed as ${text.includes('The AMS storeroom team') ? 'the team' : text.includes('Maya Torres') ? 'the person in the source' : 'someone else'}; $${spent(steps).toFixed(2)}`)
}
process.exit(0)
