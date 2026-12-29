// A real workflow with two branches: AMS Marketing writes a post and an email
// side by side, then the user is asked. Shows whether the branches overlapped
// and what each made. Parts that can't pass are accepted, as the user could,
// and are counted apart from the ones that passed.
// Stops at the approval; open the data folder in will-bot to go on from there.
// Uses your Claude plan and takes some minutes.
//   node scripts/eval-workflow.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'

const LIMIT_MS = 15 * 60 * 1000
// Left in the temp folder afterwards.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-eval-workflow-')))
process.env.WILLBOT_DATA = path.join(tmp, 'data')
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
const { spent, isOver } = await import('../src/lib/runs.ts')
const runs = await import('../src/lib/runStore.ts')
const { openFailures } = await import('../src/lib/workflow.ts')
const { endedAs, tally } = await import('./ended.mjs')

const facts = path.join(tmp, 'partfinder-facts.md')
fs.writeFileSync(facts, `# PartFinder facts (made up for testing)

- PartFinder is a new feature of the AMS mobile app. It is available from 2027-01-15.
- A technician takes a photo of a part, and PartFinder shows matching items from the parts list in JD Edwards.
- It works with JD Edwards EnterpriseOne 9.2 and needs a network connection.
- It is included in the current licence. There is no extra charge.
- Customers turn it on by asking their AMS contact.
- Emails to customers about it are signed by Maya Torres, Customer Success Lead at AMS.
`)
hireFromCatalog('ams-marketing')
hireFromCatalog('reviewer')
const lead = createBot('Launch Lead', 'Puts launch kits together.', { router: false })
const { id: requester } = createBot('Requester', 'Asks for work.')
updateBot(requester, { paused: true })
const skill = path.join(lead.folder, '.claude/skills/playbooks')
fs.mkdirSync(path.join(skill, 'playbooks'), { recursive: true })
fs.mkdirSync(path.join(skill, 'workflows'), { recursive: true })
fs.writeFileSync(path.join(skill, 'playbooks/launch-kit.md'), '---\nworkflow: launch-kit.json\nsections: Post, Email\n---\n# Launch kit\n\nA post and an email about the same feature, in one file.\n')
const kit = JSON.parse(fs.readFileSync(new URL('./fixtures/workflow/launch-kit.json', import.meta.url), 'utf8'))
for (const node of [kit.nodes.post, kit.nodes.email]) node.employee = 'ams-marketing'
fs.writeFileSync(path.join(skill, 'workflows/launch-kit.json'), JSON.stringify(kit, null, 2))

const started = Date.now()
const { id } = await engine.startTask({
  requesterId: requester, employeeId: lead.id, playbook: 'launch-kit.md', deliverable: 'launch-kit.md', sources: [facts],
  goal: 'Make the launch kit for PartFinder, for maintenance managers who already use the AMS mobile app.', details: 'Today is 2026-12-27.',
})
while (!isOver(runs.getRun(id).status) && runs.getRun(id).status !== 'waiting_human' && Date.now() - started < LIMIT_MS) {
  for (const c of runs.childrenOf(id)) {
    if (c.status !== 'waiting_human') continue
    const asks = c.reason === 'missing_information'
    console.log(`${c.brief.deliverable} needs the user: ${c.reason}. ${asks ? 'Answering.' : 'This script accepts it, which is not a pass.'}`)
    if (asks) engine.decideRun(c.id, c.ask.id, 'revise', 'Use only the facts file and tag anything else [CONFIRM].', 'user')
    else engine.decideRun(c.id, c.ask.id, 'accept', '', 'user')
  }
  engine.pump()
  await pause(1000)
}
const at = (iso) => Math.round((Date.parse(iso) - started) / 1000)
const run = runs.getRun(id)
console.log(`${run.status} ${run.reason ?? ''}, $${spent(runs.stepsOf(id)).toFixed(2)}, ${Math.round((Date.now() - started) / 1000)}s`)
const ending = (c) => endedAs(c, openFailures(c, runs.stepsOf(c.id)))
console.log(`Parts: ${tally(runs.childrenOf(id).map(ending))}`)
for (const c of runs.childrenOf(id)) {
  console.log(`  ${c.brief.deliverable} by ${c.employeeId}: ${ending(c)} (${c.status} ${c.reason}), budget $${c.budgetUsd.toFixed(2)}`)
  for (const s of runs.stepsOf(c.id)) console.log(`    ${s.node}${s.attempt} ${s.status} ${at(s.startedAt)}-${s.endedAt ? at(s.endedAt) : ''}s $${s.costUsd.toFixed(2)} ${s.error ?? ''}`)
}
console.log(`Data in ${tmp}`)
process.exit(0)
