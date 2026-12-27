// Checks on this computer that the improvement loop works with real drafts and
// reviews. A made-up employee's playbook leaves out something its checklist asks
// for. The repeat must be found, the fix written for it must test clearly
// better, and a useless edit must not. Uses your Claude plan (about 30 drafts,
// each reviewed, $6 at API prices) and takes about 5 minutes.
//   node scripts/eval-improve.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'

const LIMIT_MS = 40 * 60 * 1000
// Left in the temp folder afterwards.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-eval-improve-')))
process.env.WILLBOT_DATA = path.join(tmp, 'data')

// Stays registered: some modules are only loaded when they are needed.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('package.json')) return { ...next(specifier, context), importAttributes: { type: 'json' } }
    const ours = context.parentURL?.includes('/src/lib/') && specifier.startsWith('./') && !path.extname(specifier)
    return next(ours ? `${specifier}.ts` : specifier, context)
  },
})
const { hireFromCatalog } = await import('../src/lib/hire.ts')
const { createBot, updateBot } = await import('../src/lib/store.ts')
const engine = await import('../src/lib/engine.ts')
const { startSuggestion } = await import('../src/lib/improver.ts')
const { compare } = await import('../src/lib/improve.ts')
const { firstEvaluation } = await import('../src/lib/workflow.ts')
const { isOver } = await import('../src/lib/runs.ts')
const runs = await import('../src/lib/runStore.ts')

const PLAYBOOK = [
  '---', 'words: Note 30-120', '---', '',
  '# Product note', '',
  '1. Read the facts. Pick what a storeroom lead needs to know.',
  '2. Write the note under a "## Note" heading, in plain words, with one idea per sentence.',
  '3. Save it.', '',
  '**Check:** every sentence comes from the facts.', '',
].join('\n')
const SKILL = [
  '---', 'name: playbooks', 'description: How to write product notes.', '---', '',
  '# Playbooks', '', 'Write in plain words. Use only the facts you were given.', '',
  '| When | Playbook |', '|---|---|', '| A product note | playbooks/product-note.md |', '',
].join('\n')
const VERIFY = [
  '# Verify', '',
  '1. **Status line.** Directly under the heading, before anything else, one line gives the state and date of the facts in this form: "Status: draft, 3 March 2027".',
  '2. **Plain words.** A storeroom lead understands every sentence without asking.', '',
].join('\n')
const PRODUCTS = [
  ['ShelfCount', 'counts the bins on a shelf from one phone photo', 'needs the bin labels to be visible', 'approved', '4 May 2027'],
  ['LabelPress', 'prints a new bin label from the item number', 'works with thermal printers only', 'draft', '11 May 2027'],
  ['ReorderBell', 'sends a message when stock falls below the reorder point', 'checks stock once an hour', 'approved', '19 May 2027'],
  ['KitCheck', 'compares a repair kit with its parts list before it leaves the storeroom', 'needs a barcode on every part', 'in review', '2 June 2027'],
]

hireFromCatalog('reviewer')
const folder = path.join(tmp, 'note-writer')
const skill = path.join(folder, '.claude/skills/playbooks')
const playbookPath = path.join(skill, 'playbooks/product-note.md')
fs.mkdirSync(path.dirname(playbookPath), { recursive: true })
fs.writeFileSync(path.join(skill, 'SKILL.md'), SKILL)
fs.writeFileSync(path.join(skill, 'verify.md'), VERIFY)
fs.writeFileSync(playbookPath, PLAYBOOK)
const { id: author } = createBot('Note Writer', 'Writes product notes.')
updateBot(author, { folder, model: 'sonnet', router: false })
// Paused, so the results don't start a chat.
const { id: requester } = createBot('Requester', 'Asks for product notes.')
updateBot(requester, { paused: true })
console.log(`Data in ${tmp}`)

const started = Date.now()
const say = (text) => console.log(`${String(Math.round((Date.now() - started) / 1000)).padStart(5)}s  ${text}`)
async function until(what, done) {
  for (;;) {
    const value = done()
    if (value) return value
    if (Date.now() - started > LIMIT_MS) throw new Error(`Gave up waiting for ${what}.`)
    engine.pump()
    await pause(2000)
  }
}

let ok = true
const check = (good, text) => {
  ok &&= good
  say(`${good ? 'ok  ' : 'FAIL'} ${text}`)
}

const ids = []
for (const [name, does, limit, state, date] of PRODUCTS) {
  const facts = path.join(tmp, `${name}.md`)
  fs.writeFileSync(facts, `Synthetic test data. ${name} is not a real product.\n\n- State of these facts: ${state}, ${date}\n- ${name} ${does}.\n- It ${limit}.\n- For storeroom leads.\n`)
  const run = await engine.startTask({
    requesterId: requester, employeeId: author, goal: `Write a product note about ${name} for storeroom leads.`, deliverable: `${name}.md`, playbook: 'product-note.md', sources: [facts],
  })
  ids.push(run.id)
}
await until('the tasks', () => ids.every((id) => isOver(runs.getRun(id).status) || runs.getRun(id).status === 'waiting_human'))
for (const id of ids) {
  const failed = firstEvaluation(runs.stepsOf(id))?.verdicts.filter((v) => !v.pass).map((v) => v.title) ?? []
  say(`${runs.getRun(id).deliveredPath ? 'delivered' : 'not delivered'}: ${runs.getRun(id).brief.goal} First draft failed: ${failed.join(', ') || 'nothing'}`)
}
await pause(500)
const [found] = runs.suggestionsOf(author)
check(Boolean(found), `the repeat was found: ${found?.reasons.map((r) => `${r.title} ${r.count}/${r.of}`).join(', ')}`)
if (!found) process.exit(1)

const wait = async (id) => {
  let seen = -1
  return until('the comparison', () => {
    const s = runs.getSuggestion(id)
    if (s.trials.length !== seen) say(`${s.status}, ${(seen = s.trials.length)} tries, $${s.costUsd.toFixed(2)}`)
    return (s.status === 'ready' || s.status === 'failed') && s
  })
}
const report = (s) => {
  const { current, suggested } = compare(s)
  const words = (x) => `avoided it ${x.targetFixed}/${x.targetTries}, passed ${x.passed}/${x.tries}`
  return `${s.verdict ?? s.error} (current ${words(current)}; suggested ${words(suggested)}; ${s.trials.filter((t) => t.error).length} broken)`
}
startSuggestion(found.id)
const fixed = await wait(found.id)
say(JSON.stringify(fixed.proposal, null, 2))
check(fixed.verdict === 'better', `the written fix is ${report(fixed)}`)

// The same tries of the current playbook, against an edit that has nothing to do with the problem.
const useless = {
  ...fixed, id: randomUUID(), status: 'testing', verdict: null, file: null, itemId: null, costUsd: 0, trials: fixed.trials.filter((t) => t.version === 'current'),
  proposal: { why: 'Planted: does not touch the problem.', edits: [{ before: '3. Save it.', after: '3. Read it once more, then save it.' }], changesCheck: false },
}
runs.insertSuggestion(useless)
const same = await wait(useless.id)
check(same.verdict === 'no_clear_improvement', `the useless edit is ${report(same)}`)
check(fs.readFileSync(playbookPath, 'utf8') === PLAYBOOK, 'the playbook file was not changed')

const spent = ids.flatMap((id) => runs.stepsOf(id)).reduce((n, s) => n + s.costUsd, 0) + fixed.costUsd + same.costUsd
say(`${ok ? 'All passed' : 'FAILED'}. $${spent.toFixed(2)} at API prices. The suggestion: ${fixed.file}`)
process.exit(ok ? 0 : 1)
