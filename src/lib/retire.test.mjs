import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, beforeEach, test } from 'node:test'

// The store, engine, routes, database and files are real, as in
// dashboard.test.mjs. Only Claude is a stand-in.

const repo = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-retire-'))
const lib = new URL('.', import.meta.url).href
const app = new URL('../app/', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__retireSdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (...args) => args
  `,
  './env': 'export const billingOverride = async () => null; export const sdkEnv = () => ({})',
  './notify': 'export const notify = async () => {}',
  // Routines would keep the computer awake for real.
  './keepAwake': 'export const syncKeepAwake = () => {}',
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.json')) return { ...nextResolve(specifier, context), importAttributes: { type: 'json' } }
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    if (specifier.startsWith('@/lib/')) return nextResolve(`${lib}${specifier.slice('@/lib/'.length)}.ts`, context)
    const local = context.parentURL?.startsWith(lib) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
for (const dir of ['marketplace', 'employee-kit', 'report-pages']) fs.symlinkSync(path.join(repo, dir), path.join(tmp, dir))
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const { AsyncQueue, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const runStore = await import('./runStore.ts')
const engine = await import('./engine.ts')
const improver = await import('./improver.ts')
const scheduler = await import('./scheduler.ts')
const { runEvals } = await import('./evalRunner.ts')
const { guardToolCall } = await import('./guard.ts')
const { hireFromCatalog } = await import('./hire.ts')
const { newItem } = await import('./items.ts')
const { readDashboard } = await import('./dashboardData.ts')
const { checkTrace } = await import('./trace.ts')
const route = async (name) => import(`${app}api/${name}/route.ts`)
const routes = {
  team: await route('bots'), bot: await route('bots/[id]'), duties: await route('bots/[id]/retire'), restore: await route('bots/[id]/restore'), purge: await route('bots/[id]/purge'),
  run: await route('runs/[id]'), runs: await route('runs'), chat: await route('chat'), chats: await route('chats/[id]'), memory: await route('memory/[id]'),
}
process.chdir(repo)

const SOURCE = path.join(tmp, 'facts.md')
fs.writeFileSync(SOURCE, 'The part search works by photo.')

// How often a model was called, by what for. A chat keeps its prompt open.
let calls
let writer
let reviewer
globalThis.__retireSdk = ({ prompt, options }) => {
  const events = new AsyncQueue()
  if (typeof prompt !== 'string') {
    void (async () => {
      for await (const { message } of prompt) {
        calls.push({ role: 'chat', prompt: message.content })
        events.push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, session_id: 'chat', parent_tool_use_id: null })
        events.push({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: 'chat' })
      }
    })()
    return {
      initializationResult: async () => ({}), mcpServerStatus: async () => [{ scope: 'claudeai', status: 'connected' }],
      setPermissionMode: async () => {}, setModel: async () => {}, applyFlagSettings: async () => {}, interrupt: async () => ({ still_queued: [] }),
      close: () => events.close(), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
    }
  }
  options.abortController?.signal.addEventListener('abort', () => events.close())
  events.push({ type: 'system', subtype: 'init' })
  const { criteria, unrelated } = options.outputFormat?.schema.properties ?? {}
  const role = unrelated ? 'sort' : criteria ? 'review' : 'draft'
  calls.push({ role, prompt })
  void (async () => {
    const answer = role === 'sort' ? { unrelated: [] } : role === 'review' ? await reviewer(criteria.items.properties.id.enum) : await writer({ prompt, folder: options.additionalDirectories?.[0] })
    events.push({ type: 'result', subtype: 'success', is_error: false, session_id: 's', result: '', total_cost_usd: 0.1, modelUsage: {}, structured_output: answer })
    events.close()
  })()
  return { close: () => events.close(), getContextUsage: async () => ({ memoryFiles: [], skills: null }), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator]() }
}

const writes = (text) => ({ folder }) => {
  fs.writeFileSync(path.join(folder, 'post.md'), text)
  return { status: 'delivered', summary: 'Wrote it.', questions: [] }
}
const scoring = (score) => (ids) => ({ claims: [], criteria: ids.map((id, i) => ({ id, evidence: 'ok', findings: score || i ? [] : [{ quote: '', problem: 'Unclear.', fix: 'Clarify.' }], score: i ? 3 : score })) })
const never = () => new Promise(() => {})

async function until(what, ready) {
  for (let i = 0; i < 3000; i++) {
    const got = ready()
    if (got) return got
    await pause(1)
  }
  assert.fail(`Timed out waiting: ${what}`)
}
const told = (id) => until('the task to stop and be told', () => {
  const run = runStore.getRun(id)
  return !['queued', 'running', 'waiting_child'].includes(run.status) && run.reported === run.status && run
})

let planner
let writerBot
let reviewerBot
const task = (over = {}) => ({ requesterId: planner.id, employeeId: writerBot.id, goal: 'Write a post', deliverable: 'post.md', sources: [SOURCE], playbook: null, maxAttempts: 1, ...over })
const start = async (over) => (await engine.startTask(task(over))).id
const working = (id) => until('the step to start', () => runStore.stepsOf(id).some((s) => s.status === 'running'))
const inStep = (id, node) => until(`the ${node} to start`, () => runStore.stepsOf(id).some((s) => s.status === 'running' && s.node === node))
const decide = (id, decision, note = '') => engine.decideRun(id, runStore.getRun(id).ask?.id ?? null, decision, note, 'user')
const decisionsNow = () => readDashboard().decisions.map((d) => d.id)
const chatCalls = () => calls.filter((c) => c.role === 'chat').length
const problems = (id) => checkTrace(runStore.traceOf(id), (a, b) => a === b)

const params = (id) => ({ params: Promise.resolve({ id }) })
const send = (method, body) => new Request('http://127.0.0.1/', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const read = async (r, id, status = 200) => {
  const response = await r.GET(new Request(`http://127.0.0.1/?botId=${id}`), params(id))
  assert.equal(response.status, status)
  return response.json()
}
const retire = async (id) => assert.equal((await routes.bot.DELETE(send('DELETE', {}), params(id))).status, 204)
const restore = (id) => routes.restore.POST(send('POST', {}), params(id))
const purge = (id, preview) => routes.purge.POST(send('POST', { preview }), params(id))

async function reset() {
  for (const r of runStore.openRuns()) engine.cancelRun(r.id)
  for (const id of [...rt.sessions.keys()]) await agent.closeSession(id)
  runStore.closeRunStore()
  fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true })
}

beforeEach(async () => {
  calls = []
  await reset()
  store.listBots()
  store.updateBot('chief', { router: false })
  reviewerBot = store.createBot('Reviewer', 'Reviews drafts.', { template: 'reviewer', router: false })
  writerBot = store.createBot('Writer', 'Writes posts.', { router: false })
  planner = store.createBot('Planner', 'Asks for work.', { router: false })
  rt.hops.clear()
  writer = writes('A post.')
  reviewer = scoring(3)
})
after(async () => {
  await reset()
  hooks.deregister()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const ROUTINE = { name: 'Morning', prompt: 'Look.', schedule: { kind: 'every', hours: 1 }, precheck: null }

test('a retired planner leaves the finished task, its evidence and its file readable', async () => {
  const done = await told(await start())
  store.appendMemory(planner.id, 'Prefers short posts.')
  const chat = await read(routes.chats, planner.id)
  assert.ok(chat.items.length > 0 && rt.sessions.has(planner.id))
  await retire(planner.id)
  assert.ok(!rt.sessions.has(planner.id))

  const trace = await read(routes.run, done.id)
  assert.deepEqual([trace.run.status, trace.run.requesterId, trace.draft, trace.problems], ['succeeded', planner.id, 'A post.', []])
  assert.ok(trace.steps.length >= 3 && trace.events.length > 0)
  for (const file of [trace.run.brief.sources[0].path, done.deliveredPath]) assert.ok(fs.existsSync(file), file)
  assert.equal((await read(routes.runs, writerBot.id))[0].requester, 'Planner')
  assert.deepEqual((await read(routes.chats, planner.id)).items, chat.items)
  assert.equal((await read(routes.memory, planner.id))[0].text, 'Prefers short posts.')
  assert.equal(store.getBot(writerBot.id).retiredAt, null)
})

test('a retired employee cannot start work in any way', async () => {
  const mine = store.createRoutine(planner.id, ROUTINE)
  store.saveItems([newItem(planner.id, { title: 'Reply', status: 'waiting' }, new Date(Date.now() - 9 * 86_400_000))])
  store.updateEvals(planner.id, (f) => ({ ...f, tests: [{ id: 't', input: 'Hi', expectPlaybook: null, lookFor: 'x', createdAt: '', runId: null }] }))
  await retire(planner.id)
  calls = []

  const refused = await routes.chat.POST(send('POST', { botId: planner.id, message: 'Hello' }))
  assert.equal(refused.status, 409)
  assert.equal((await agent.sendUserMessage(store.getBot(planner.id), 'Hello', [], null, undefined, { phone: true })).ok, false)
  // From a teammate, or a message that was already on its way.
  agent.sendMessage(store.getBot(planner.id), 'Hello', [], null, { from: writerBot.id })
  await assert.rejects(engine.startTask(task()), /Planner is retired/)
  await assert.rejects(engine.startTask(task({ requesterId: null, employeeId: planner.id })), /Planner is retired/)
  await assert.rejects(runEvals(planner.id), /retired/)
  assert.ok(!store.listBots().some((b) => b.id === planner.id))

  // A tool call of its own, and the Chief handing it work inside its session.
  const call = { ownerId: planner.id, team: new Set(), agentId: undefined, agentType: undefined, toolName: 'Read', input: {} }
  assert.match(guardToolCall(call, store.getBot), /Planner/)
  assert.match(guardToolCall({ ...call, ownerId: 'chief', team: new Set([planner.id]), toolName: 'Agent', input: { subagent_type: planner.id } }, store.getBot), /Planner/)

  // Neither the pause button nor any other setting brings it back.
  assert.equal((await routes.bot.PATCH(send('PATCH', { paused: false }), params(planner.id))).status, 409)
  store.updateBot(planner.id, { paused: false })
  assert.equal(store.getBot(planner.id).paused, true)

  assert.deepEqual([store.readRoutines()[0].enabled, store.readRoutines()[0].nextRunAt], [false, null])
  assert.equal((await scheduler.runNow(mine.id)).lastOutcome, 'skipped_paused')
  // Even one that was turned on again somehow is only skipped, and never lost.
  store.saveRoutines(store.readRoutines().map((r) => ({ ...r, enabled: true, nextRunAt: new Date(Date.now() - 60_000).toISOString() })))
  await scheduler.tick()
  assert.deepEqual(store.readRunHistory(mine.id).map((r) => [r.outcome, r.manual]).sort(), [['skipped_paused', false], ['skipped_paused', true]])
  assert.ok(store.readRoutines().some((r) => r.id === mine.id))
  await pause(30)
  assert.deepEqual(calls, [])
})

test('a fix for a playbook stops with its employee and does not start again by itself', async () => {
  const s = { id: 's1', employeeId: writerBot.id, playbook: 'post.md', version: 'v', status: 'writing', reasons: [], evidence: [], corrections: [], correctionsSeen: 0, heldOut: [], original: null, proposal: null, trials: [], verdict: null, file: null, error: null, costUsd: 0, createdAt: '', itemId: null }
  runStore.insertSuggestion(s)
  await retire(writerBot.id)
  assert.equal(runStore.getSuggestion('s1').status, 'failed')
  // Refused or left waiting, it must not run.
  try {
    improver.startSuggestion('s1')
  } catch {}
  await pause(20)
  assert.equal((await restore(writerBot.id)).status, 200)
  assert.equal(runStore.getSuggestion('s1').status, 'failed')
  assert.deepEqual(calls, [])
})

test('retired while a task is being set up, nobody gets the task', async () => {
  for (const [who, over] of [[writerBot, {}], [planner, {}]]) {
    const starting = engine.startTask(task(over))
    store.setRetired(who.id, new Date().toISOString())
    await assert.rejects(starting, /is retired/)
    store.setRetired(who.id, null)
  }
  assert.deepEqual(runStore.openRuns(), [])
})

test("a retired writer's running task is cancelled and kept, and a waiting draft can still be approved", async () => {
  reviewer = scoring(0)
  const waiting = await told(await start())
  assert.equal(waiting.status, 'waiting_human')
  writer = never
  const running = await start({ goal: 'Still going' })
  await working(running)

  const duties = await read(routes.duties, writerBot.id)
  assert.deepEqual([duties.stops.map((t) => t.id), duties.decisions.map((t) => t.id), duties.asked], [[running], [waiting.id], []])
  await retire(writerBot.id)
  assert.equal(runStore.getRun(running).status, 'cancelled')
  assert.deepEqual(runStore.stepsOf(running).map((s) => s.status), ['cancelled'])
  assert.deepEqual(decisionsNow(), [waiting.id])

  assert.throws(() => decide(waiting.id, 'revise', 'Shorter.'), /Writer is retired.*Approve the draft/)
  assert.equal(runStore.getRun(waiting.id).status, 'waiting_human')
  decide(waiting.id, 'accept')
  const done = await told(waiting.id)
  assert.equal(done.status, 'succeeded')
  assert.equal(fs.readFileSync(done.deliveredPath, 'utf8'), 'A post.')
  assert.deepEqual(problems(waiting.id), [])
})

test('what a retired planner asked for goes on, and its question and result reach the user without a model', async () => {
  let finishDraft
  writer = (call) => new Promise((resolve) => (finishDraft = () => resolve(writes('A post.')(call))))
  reviewer = scoring(0)
  const id = await start()
  await working(id)
  const duties = await read(routes.duties, planner.id)
  assert.deepEqual([duties.asked.map((t) => [t.id, t.employee]), duties.stops], [[[id, 'Writer']], []])
  await retire(planner.id)
  assert.equal(runStore.getRun(id).status, 'running')
  const before = chatCalls()
  finishDraft()
  const asked = await told(id)
  assert.equal(asked.status, 'waiting_human')
  assert.deepEqual(readDashboard().decisions.map((d) => [d.id, d.chatId]), [[id, writerBot.id]])

  decide(id, 'accept')
  const done = await told(id)
  assert.deepEqual(readDashboard().deliverables.map((d) => d.runId), [id])
  const results = store.readChat(writerBot.id).items.filter((i) => i.kind === 'assistant')
  assert.equal(results.length, 1)
  assert.ok(results[0].text.includes(done.deliveredPath))
  await pause(20)
  assert.equal(chatCalls(), before)
  // Restoring it doesn't bring old news either.
  await restore(planner.id)
  engine.pump()
  await pause(20)
  assert.equal(chatCalls(), before)
})

test('a decision that already waited when its requester was retired can still be made', async () => {
  reviewer = scoring(0)
  const waiting = await told(await start())
  assert.deepEqual((await read(routes.duties, planner.id)).decisions.map((t) => t.id), [waiting.id])
  await retire(planner.id)
  assert.deepEqual(decisionsNow(), [waiting.id])
  reviewer = scoring(3)
  const response = await routes.run.POST(send('POST', { ask: runStore.getRun(waiting.id).ask.id, decision: 'revise', note: 'Shorter.' }), params(waiting.id))
  assert.equal(response.status, 200)
  assert.equal((await told(waiting.id)).status, 'succeeded')
})

test('when the Reviewer is retired during a task, the user is asked and nothing is called for it', async () => {
  reviewer = never
  const id = await start()
  await inStep(id, 'review')
  assert.deepEqual((await read(routes.duties, reviewerBot.id)).reviews.map((t) => t.id), [id])
  await retire(reviewerBot.id)
  const waiting = await told(id)
  assert.deepEqual([waiting.status, waiting.reason], ['waiting_human', 'invalid_review'])
  assert.equal(calls.filter((c) => c.role === 'review').length, 1)
  assert.ok(runStore.stepsOf(id).some((s) => s.result?.kind === 'invalid_review' && /Reviewer is retired/.test(s.result.problems[0])))
  assert.deepEqual(problems(id), [])
  await assert.rejects(engine.startTask(task()), /need the Reviewer/)
  decide(id, 'accept')
  assert.equal((await told(id)).status, 'succeeded')
})

test('restoring gives everything back, with the routines still off', async () => {
  store.createRoutine(planner.id, ROUTINE)
  store.updateBot(planner.id, { model: 'opus' })
  await retire(planner.id)
  const views = await (await routes.team.GET()).json()
  assert.deepEqual(views.filter((b) => b.retiredAt).map((b) => [b.id, b.statusLine]), [[planner.id, 'Retired']])
  assert.equal((await restore(planner.id)).status, 200)
  const back = store.getBot(planner.id)
  assert.deepEqual([back.retiredAt, back.paused, back.model], [null, false, 'opus'])
  assert.deepEqual(store.readRoutines().map((r) => [r.name, r.enabled]), [['Morning', false]])
  assert.equal((await told(await start())).status, 'succeeded')
  assert.equal((await restore(planner.id)).status, 409)

  // The user had taken over before. That comes back as it was.
  store.updateBot(planner.id, { paused: true })
  await retire(planner.id)
  await restore(planner.id)
  assert.equal(store.getBot(planner.id).paused, true)
})

test('a retired employee takes no place on the team, and a full team takes nobody back', async () => {
  await retire(planner.id)
  while (store.createBot('Extra', 'Helps.')) ;
  assert.equal(store.listBots().length, store.MAX_BOTS)
  assert.equal((await restore(planner.id)).status, 409)
  assert.throws(() => hireFromCatalog('ams-reporting'), /Retire someone first/)
  store.reorderBots([writerBot.id])
  assert.equal(store.getBot(planner.id).name, 'Planner')
})

test('the Chief can be neither retired nor deleted, and only a retired employee can be deleted', async () => {
  assert.equal((await routes.bot.DELETE(send('DELETE', {}), params('chief'))).status, 400)
  await read(routes.purge, 'chief', 409)
  assert.equal((await purge('chief', 'x')).status, 409)
  await read(routes.purge, writerBot.id, 409)
  assert.equal((await purge(writerBot.id, 'x')).status, 409)
  assert.ok(store.getBot('chief') && store.getBot(writerBot.id))
})

test('deleting for good shows what goes, refuses an old preview, and keeps other records and every delivered file', async () => {
  const asked = await told(await start({ goal: 'For the planner' }))
  const own = await told(await start({ requesterId: null, employeeId: planner.id, goal: 'By the planner' }))
  const part = { ...own, id: 'part', taskId: asked.id, parentRunId: asked.id, requesterId: writerBot.id, goal: 'Part', reported: 'succeeded' }
  runStore.insertRun(part)
  store.createItem(planner.id, { title: 'Call back', status: 'waiting' })
  store.createRoutine(planner.id, ROUTINE)
  store.appendMemory(planner.id, 'Prefers short posts.')
  await retire(planner.id)

  const old = await read(routes.purge, planner.id)
  assert.deepEqual([old.worked, old.requested, old.reviewed, old.items, old.routines, old.chats, old.memory], [2, 1, 0, 1, 1, 1, 1])
  assert.deepEqual([old.delivered, old.tied.map((t) => [t.id, t.employee]), old.problem], [[own.deliveredPath], [[asked.id, 'Writer']], null])
  assert.equal((await read(routes.purge, planner.id)).id, old.id)

  store.updateItem(store.readItems()[0].id, { title: 'Call back soon' }, 'user')
  const stale = await purge(planner.id, old.id)
  assert.equal(stale.status, 409)
  assert.match((await stale.json()).error, /Nothing was deleted/)
  assert.ok(runStore.getRun(own.id) && store.getBot(planner.id))
  assert.equal((await routes.purge.POST(send('POST', {}), params(planner.id))).status, 400)

  assert.equal((await purge(planner.id, (await read(routes.purge, planner.id)).id)).status, 204)
  assert.equal(store.getBot(planner.id), null)
  assert.deepEqual([runStore.getRun(own.id), runStore.getRun('part'), store.readItems(), store.readRoutines()], [null, null, [], []])
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'runs', own.id)), false)
  const kept = await read(routes.run, asked.id)
  assert.deepEqual([kept.draft, kept.run.requesterId], ['A post.', planner.id])
  assert.ok(fs.existsSync(kept.run.brief.sources[0].path))
  for (const file of [own.deliveredPath, asked.deliveredPath]) assert.equal(fs.readFileSync(file, 'utf8'), 'A post.')
  assert.equal((await read(routes.runs, writerBot.id))[0].requester, 'a deleted employee')
})

test('deleting a reviewer for good keeps every task it reviewed', async () => {
  const done = await told(await start())
  await retire(reviewerBot.id)
  const preview = await read(routes.purge, reviewerBot.id)
  assert.deepEqual([preview.worked, preview.requested, preview.reviewed], [0, 0, 1])
  assert.equal((await purge(reviewerBot.id, preview.id)).status, 204)
  assert.equal((await read(routes.run, done.id)).draft, 'A post.')
})

test('an employee whose work is in an unfinished task cannot be deleted yet', async () => {
  const done = await told(await start({ requesterId: null }))
  runStore.insertRun({ ...done, id: 'whole', taskId: 'whole', requesterId: null, employeeId: planner.id, status: 'waiting_human', reported: 'waiting_human' })
  runStore.insertRun({ ...done, id: 'part', taskId: 'whole', parentRunId: 'whole', requesterId: planner.id })
  await retire(writerBot.id)
  const preview = await read(routes.purge, writerBot.id)
  assert.match(preview.problem, /not finished: Write a post/)
  assert.equal((await purge(writerBot.id, preview.id)).status, 409)
  assert.ok(runStore.getRun('part'))
})

test('a task whose requester was deleted for good still reaches the user', async () => {
  let finishDraft
  writer = (call) => new Promise((resolve) => (finishDraft = () => resolve(writes('A post.')(call))))
  const id = await start()
  await working(id)
  await retire(planner.id)
  await purge(planner.id, (await read(routes.purge, planner.id)).id)
  finishDraft()
  assert.equal((await told(id)).status, 'succeeded')
  assert.ok(store.readChat(writerBot.id).items.some((i) => i.id === `result-${id}`))
})

test('everything holds after the app was closed, and older files load as they are', async () => {
  reviewer = scoring(0)
  const waiting = await told(await start())
  await retire(planner.id)
  // As if will-bot had stopped before it could cancel the writer's task.
  writer = never
  const cut = await start({ requesterId: null, goal: 'Cut off' })
  await working(cut)
  store.setRetired(writerBot.id, new Date().toISOString())
  runStore.closeRunStore()
  engine.pump()
  assert.deepEqual(decisionsNow(), [waiting.id])
  assert.ok(store.getBot(planner.id).retiredAt)
  await assert.rejects(engine.startTask(task()), /retired/)
  decide(waiting.id, 'accept')
  assert.equal((await told(waiting.id)).status, 'succeeded')

  const file = path.join(tmp, 'data', 'bots.json')
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).map(({ retiredAt, ...old }) => old)))
  assert.ok(store.listBots().length > 3 && store.listBots().every((b) => b.retiredAt === null))
  assert.equal(store.getBot(planner.id).paused, false)
})

test('a queued task whose writer was retired is cancelled when will-bot comes back', async () => {
  const done = await told(await start({ requesterId: null }))
  runStore.insertRun({ ...done, id: 'left', taskId: 'left', status: 'queued', reason: null, reported: null, deliveredPath: null })
  store.setRetired(writerBot.id, new Date().toISOString())
  calls = []
  engine.pump()
  await until('the task to be cancelled', () => runStore.getRun('left').status === 'cancelled')
  assert.deepEqual(calls, [])
})
