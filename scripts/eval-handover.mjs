// Sends the Chief of Staff everyday requests in a live session, and reports who
// got the work and what the Chief did itself before that. Uses some of your Claude
// plan: each request opens a real session, which ends once the work is handed over.
//   node scripts/eval-handover.mjs [tries] [part of a request]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const AT_ONCE = 3
const LIMIT_MS = 100_000
// expect: the employees who may get it, or null when the Chief answers itself.
const CASES = [
  { ask: 'Can you get me a report of our overdue work orders?', expect: ['ams-reporting'] },
  { ask: 'How many work orders did we close last month?', expect: ['ams-reporting'] },
  { ask: 'I want a LinkedIn post about the customer day we are holding in March.', expect: ['ams-marketing'] },
  { ask: 'Find out which vibration sensors other paper mills use on their pumps.', expect: ['research'] },
  { ask: 'Who is on the team, and what does each of them do?', expect: null },
  { ask: 'What is 15 percent of 240?', expect: null },
  { ask: 'Repaint the lobby of our office this weekend.', expect: null },
]

if (process.argv[2] === '--one') await one(process.argv[3])
else {
  const tries = Number(process.argv[2] ?? 1)
  const only = process.argv[3] ?? ''
  const queue = Array.from({ length: tries }, () => CASES.filter((c) => c.ask.includes(only))).flat()
  const all = queue.length
  let right = 0
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const out = await child(c.ask)
      const good = out && !out.late && (c.expect ? c.expect.includes(out.to) && out.did.length === 0 : out.to === null)
      if (good) right++
      console.log(`${good ? 'right' : 'WRONG'}  ${c.ask}\n       to ${out?.to ?? 'nobody'}${out?.how ? ` with ${out.how}` : ''}${out?.late ? ', stopped at the time limit' : ''}, ${out?.seconds}s. First did: ${out?.did.join('; ') || 'nothing'}${out?.said ? `\n       said: ${out.said}` : ''}`)
    }
  }))
  console.log(`${right}/${all} right`)
}

function child(ask) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [import.meta.filename, '--one', ask], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''
    p.stdout.on('data', (d) => (text += d))
    p.once('exit', () => resolve(JSON.parse(/^RESULT (.*)$/m.exec(text)?.[1] ?? 'null')))
  })
}

async function one(ask) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-eval-handover-')))
  process.env.WILLBOT_DATA = path.join(tmp, 'data')
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith('package.json')) return { ...next(specifier, context), importAttributes: { type: 'json' } }
      const ours = context.parentURL?.includes('/src/lib/') && specifier.startsWith('./') && !path.extname(specifier)
      return next(ours ? `${specifier}.ts` : specifier, context)
    },
  })
  const store = await import('../src/lib/store.ts')
  const { hireFromCatalog } = await import('../src/lib/hire.ts')
  const agent = await import('../src/lib/agent.ts')
  const { openRuns } = await import('../src/lib/runStore.ts')
  const { chatState, rt } = await import('../src/lib/runtime.ts')
  store.listBots()
  for (const id of ['ams-reporting', 'ams-marketing', 'reviewer']) hireFromCatalog(id)
  const bots = store.listBots()
  const kind = (id) => bots.find((b) => b.id === id)?.template ?? id
  const started = Date.now()
  const sent = await agent.sendUserMessage(bots.find((b) => b.builtin === 'chief'), ask, [], null)
  if (!sent.ok) throw new Error(sent.error)

  let found = null
  while (!found) {
    await new Promise((r) => setTimeout(r, 300))
    const items = store.readChat('chief').items
    const labels = items.filter((i) => i.kind === 'activity' && i.botId === 'chief').map((i) => i.label)
    // Looking up the team, loading a tool and writing the message is how work gets handed over.
    const did = labels.filter((l) => !/^(Listed teammates|Used ToolSearch|Used the employee-kit:handoff skill|Messaged |Gave |Started a task|Asked )/.test(l))
    const inside = bots.find((b) => b.builtin !== 'chief' && labels.includes(`Asked ${b.name}`))
    const said = items.findLast((i) => i.kind === 'assistant' && i.botId === 'chief')?.text?.slice(0, 300)
    const messaged = bots.find((b) => b.builtin !== 'chief' && store.readChat(b.id).items.some((i) => i.from === 'chief'))
    const run = openRuns()[0]
    const card = [...rt.decisions.values()][0]
    if (messaged) found = { to: kind(messaged.id), how: 'a message', did, said: store.readChat(messaged.id).items.find((i) => i.from === 'chief').text.slice(0, 400) }
    else if (inside) found = { to: kind(inside.id), how: 'the Agent tool', did }
    else if (run) found = { to: kind(run.employeeId), how: 'a tracked task', did }
    else if (card) found = { to: null, how: `a ${card.kind} card`, did, said }
    else if (said && chatState('chief') === 'idle') found = { to: null, how: null, did, said }
    else if (Date.now() - started > LIMIT_MS) found = { to: null, how: null, did, said, late: true }
  }
  console.log(`RESULT ${JSON.stringify({ ...found, seconds: Math.round((Date.now() - started) / 1000) })}`)
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  process.exit(0)
}
