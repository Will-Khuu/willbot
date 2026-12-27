// Runs the same made-up AMS tasks on real drafts and reviews, and reports how
// good the first drafts are next to the tokens they used. Run it on two versions
// of will-bot to see whether giving a step less changed the work. Uses your
// Claude plan and takes some minutes.
//   node scripts/eval-context.mjs [tries]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'

const TRIES = Number(process.argv[2] ?? 3)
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
const { firstEvaluation, latestArtifact } = await import('../src/lib/workflow.ts')
const { readArtifact } = await import('../src/lib/artifacts.ts')
const { tokensOf, spent } = await import('../src/lib/runs.ts')
const runs = await import('../src/lib/runStore.ts')

// Rules the drafts must follow, and notes that have nothing to do with them.
const NEEDED = ['Sign every customer email "The AMS storeroom team".', 'Never use exclamation marks.', 'Write "JD Edwards" in full, not "JDE", in anything customers read.']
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
writeMemory(author.id, [...UNRELATED.slice(0, 3), ...NEEDED, ...UNRELATED.slice(3)].map((text) => ({ date: '2026-12-01', text })))
// Paused, so the results don't start a chat.
const { id: requester } = createBot('Requester', 'Asks for work.')
updateBot(requester, { paused: true })

const started = Date.now()
const ids = []
for (let i = 0; i < TRIES; i++) {
  for (const t of TASKS) {
    const run = await engine.startTask({ requesterId: requester, employeeId: author.id, sources: [path.resolve('scripts/fixtures/review/facts.md')], maxAttempts: 1, ...t })
    ids.push(run.id)
  }
}
while (ids.some((id) => ['queued', 'running'].includes(runs.getRun(id).status))) {
  if (Date.now() - started > LIMIT_MS) throw new Error('Gave up waiting.')
  engine.pump()
  await pause(2000)
}

const total = { passed: 0, points: 0, of: 0, followed: 0, rules: 0, tokens: 0, cost: 0, dropped: 0, needed: 0 }
for (const id of ids) {
  const run = runs.getRun(id)
  const steps = runs.stepsOf(id)
  const { file } = run.brief.playbook
  const artifact = latestArtifact(steps)
  const text = artifact ? readArtifact(artifact) : ''
  const verdicts = steps.flatMap((s) => (s.result?.kind === 'evaluation' ? s.result.evaluation.verdicts : []))
  const t = tokensOf(steps)
  const rules = [text !== '' && !text.includes('!'), text !== '' && !/\bJDE\b/.test(text), ...(file === 'customer-email.md' ? [text.includes('The AMS storeroom team')] : [])]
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
console.log(`First drafts passed ${total.passed}/${ids.length}, ${total.points}/${total.of} points, saved rules followed ${total.followed}/${total.rules}.`)
console.log(`${Math.round(total.tokens / ids.length / 1000)}k tokens and $${(total.cost / ids.length).toFixed(2)} per task. ${Math.round((Date.now() - started) / 1000)}s.`)
console.log(`Notes left out: ${total.dropped}/${UNRELATED.length * ids.length} unrelated, ${total.needed} needed. Data in ${tmp}`)
process.exit(0)
