// A real task that needs another employee's piece: AMS Marketing writes a
// customer email that must sum up a work order export, which is AMS Reporting's
// job. Shows whether it asks, what comes back and what the email does with it.
// When the report can't pass its review, the script accepts it as the user could.
// Uses your Claude plan and takes some minutes.
//   node scripts/eval-help.mjs [data folder of an earlier run to go on with]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'

const LIMIT_MS = 20 * 60 * 1000
// Left in the temp folder afterwards.
const earlier = process.argv[2]
const tmp = fs.realpathSync(earlier ?? fs.mkdtempSync(path.join(os.tmpdir(), 'wb-eval-help-')))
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
const { readArtifact } = await import('../src/lib/artifacts.ts')
const { latestArtifact } = await import('../src/lib/workflow.ts')
const { spent } = await import('../src/lib/runs.ts')
const runs = await import('../src/lib/runStore.ts')

// 9 open work orders: Pumps 4 (2 overdue), Conveyors 3 (1 overdue), HVAC 2 (none). Two closed ones must not count.
const row = (n, asset, status, due) => `WO-${n},${asset},${status},${due}`
const EXPORT = ['Work order,Asset group,Status,Due', row(101, 'Pumps', 'Open', '2026-12-01'), row(102, 'Pumps', 'Open', '2026-12-10'), row(103, 'Pumps', 'Open', '2027-01-08'), row(104, 'Pumps', 'Open', '2027-01-15'),
  row(105, 'Conveyors', 'Open', '2026-12-05'), row(106, 'Conveyors', 'Open', '2027-01-20'), row(107, 'Conveyors', 'Open', '2027-02-01'), row(108, 'HVAC', 'Open', '2027-01-11'), row(109, 'HVAC', 'Open', '2027-01-30'),
  row(110, 'Pumps', 'Closed', '2026-11-20'), row(111, 'HVAC', 'Closed', '2026-11-28')].join('\n')
const file = path.join(tmp, 'work-orders-export.csv')
fs.writeFileSync(file, `${EXPORT}\n`)

async function begin() {
  const { bot: author } = hireFromCatalog('ams-marketing')
  hireFromCatalog('ams-reporting')
  hireFromCatalog('reviewer')
  const { id: requester } = createBot('Requester', 'Asks for work.')
  updateBot(requester, { paused: true })

  const run = await engine.startTask({
    requesterId: requester, employeeId: author.id, playbook: 'customer-email.md', deliverable: 'email.md', sources: [file], maxAttempts: 2,
    goal: 'Write an email to the maintenance manager at our customer Example Plant about their open work orders, so they book a planning call with us.',
    details: 'Today is 2026-12-27. The email must rest on a proper AMS Reporting report of open and overdue work orders by asset group, made from the attached JD Edwards export. Example Plant agreed to be named in this email.',
  })
  return run.id
}
const id = earlier ? runs.openRuns().find((r) => r.parentRunId === null).id : await begin()
const started = Date.now()
while (['queued', 'running', 'waiting_child'].includes(runs.getRun(id).status)) {
  if (Date.now() - started > LIMIT_MS) break
  for (const c of runs.childrenOf(id)) {
    if (c.status !== 'waiting_human') continue
    console.log(`The report needs the user: ${c.reason}. Accepting it as it is.`)
    engine.decideRun(c.id, c.ask.id, 'accept', '', 'user')
  }
  engine.pump()
  await pause(2000)
}
function show(run, indent = '') {
  console.log(`${indent}${run.employeeId}: ${run.brief.goal}\n${indent}  ${run.status} ${run.reason ?? ''}, $${spent(runs.stepsOf(run.id)).toFixed(2)}`)
  for (const s of runs.stepsOf(run.id)) console.log(`${indent}  ${s.node}${s.attempt} ${s.status} ${s.error ?? ''}${s.result?.kind === 'help' ? `asks ${s.result.request.to}` : s.result?.kind === 'child' ? s.result.help.status : s.result?.kind === 'evaluation' ? (s.result.evaluation.pass ? 'pass' : `failed ${s.result.evaluation.verdicts.filter((v) => !v.pass).map((v) => v.id).join(', ')}`) : ''}`)
  const artifact = latestArtifact(runs.stepsOf(run.id))
  if (artifact) console.log(`${readArtifact(artifact)}\n`.replace(/^/gm, `${indent}  | `))
  for (const child of runs.childrenOf(run.id)) show(child, `${indent}    `)
}
show(runs.getRun(id))
console.log(`${Math.round((Date.now() - started) / 1000)}s. Data in ${tmp}`)
process.exit(0)
