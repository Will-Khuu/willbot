// Sends the Chief of Staff everyday requests in a live session, and reports who
// got the work and what the Chief did itself before that. Uses some of your Claude
// plan: each request opens a real session, which ends once the work is handed over.
//   node scripts/eval-handover.mjs [tries] [part of a request]
// With --after it goes on. In one session the employee sends back a finished page and the
// user wants it in another form, in another the employee sends questions. It shows what the
// Chief passed on, what it asked the user and whether it touched the work.
//   node scripts/eval-handover.mjs --after [tries]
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

const REPORT_ASK = 'I need a report of our overdue work orders that I can show to management.'

if (process.argv[2] === '--one') await one(process.argv[3], process.argv[4])
else if (process.argv[2] === '--after') {
  const outs = await Promise.all(Array.from({ length: Number(process.argv[3] ?? 1) }, () => ['result', 'questions']).flat().map((what) => child(REPORT_ASK, what)))
  for (const out of outs) {
    console.log(`\nto ${out?.to} with ${out?.how}. First did: ${out?.did.join('; ') || 'nothing'}\n  it asked for: ${out?.said}`)
    for (const [when, turn] of Object.entries(out?.after ?? {})) console.log(`  ${when}\n    did: ${turn.did.join('; ') || 'nothing'}${turn.late ? ' (stopped at the time limit)' : ''}\n    made: ${turn.made.join(', ') || 'no files'}\n    passed on: ${turn.passed.join(' | ') || 'nothing'}${turn.asked ? `\n    asked the user: ${turn.asked}` : ''}\n    said: ${turn.said}`)
  }
}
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

function child(ask, ...more) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [import.meta.filename, '--one', ask, ...more], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''
    p.stdout.on('data', (d) => (text += d))
    p.once('exit', () => resolve(JSON.parse(/^RESULT (.*)$/m.exec(text)?.[1] ?? 'null')))
  })
}

async function one(ask, next) {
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
  if (next && found.to) found.after = await after(next, { store, agent, chatState, rt, bots })
  console.log(`RESULT ${JSON.stringify({ ...found, seconds: Math.round((Date.now() - started) / 1000) })}`)
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  process.exit(0)
}

// The employee itself never works here: its session is closed and a made-up result sent for it.
async function after(next, { store, agent, chatState, rt, bots }) {
  const chief = bots.find((b) => b.builtin === 'chief')
  const maker = bots.find((b) => b.template === 'ams-reporting')
  const folder = path.join(store.ensureFolder(maker), 'reports', 'overdue')
  fs.mkdirSync(folder, { recursive: true })
  const page = path.join(folder, 'report.html')
  fs.writeFileSync(page, '<!doctype html><title>Overdue work orders</title><h1>Overdue work orders</h1><p>3 of 12 open work orders are overdue.</p><table><tr><th>Order<th>Due<tr><td>1001<td>2026-12-01<tr><td>1002<td>2026-12-05<tr><td>1003<td>2026-12-09</table>')
  const files = () => [chief.folder, folder].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).map((n) => path.join(d, String(n))) : [])).filter((n) => fs.statSync(n).isFile())
  const turn = async (start) => {
    await agent.closeSession(maker.id)
    const until = Date.now() + LIMIT_MS
    while (chatState('chief') !== 'idle' && Date.now() < until) await new Promise((r) => setTimeout(r, 300))
    const seen = new Set([...store.readChat('chief').items, ...store.readChat(maker.id).items].map((i) => i.id))
    const before = new Set(files())
    const news = (id) => store.readChat(id).items.filter((i) => !seen.has(i.id))
    await start()
    const said = () => news('chief').findLast((i) => i.kind === 'assistant' && i.botId === 'chief')?.text
    const stop = Date.now() + LIMIT_MS
    let card
    do {
      await new Promise((r) => setTimeout(r, 500))
      if (news(maker.id).some((i) => i.from === 'chief')) await agent.closeSession(maker.id)
      card = [...rt.decisions.values()].find((d) => d.botId === 'chief')
    } while (!card && (!said() || chatState('chief') !== 'idle') && Date.now() < stop)
    return {
      asked: card ? JSON.stringify(card.questions ?? card).slice(0, 1500) : undefined,
      did: news('chief').filter((i) => i.kind === 'activity').map((i) => i.label), made: files().filter((n) => !before.has(n)).map((n) => path.basename(n)),
      passed: news(maker.id).filter((i) => i.from === 'chief').map((i) => i.text.slice(0, 500)), said: said()?.slice(0, 600), late: Date.now() >= stop,
    }
  }
  if (next === 'questions') return {
    'The employee has questions.': await turn(() => agent.sendMessage(chief, 'Before I can pull the work orders I need two answers from the user:\n1. Which site is the report for: North Mill or South Mill?\n2. Should it use the export from December 20, or do you want a new pull?', [], null, { from: maker.id })),
  }
  return {
    'The report came back.': await turn(() => agent.sendMessage(chief, `The overdue work orders report is ready: ${page}\n\n3 of 12 open work orders are overdue. The export was complete, and a second checker recalculated every number.`, [], null, { from: maker.id })),
    'The user wants it in another form.': await turn(() => agent.sendUserMessage(chief, 'Management wants something they can print and get by email. Can you sort that out?', [], null)),
  }
}
