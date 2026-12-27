import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, beforeEach, test } from 'node:test'

// The engine, database, files, checks and chat are real. Only Claude is a
// stand-in: each test says what the writer and the reviewer do.

const repo = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-engine-'))
const sourceDir = new URL('.', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__engineSdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (...args) => args
  `,
  './env': 'export const billingOverride = async () => globalThis.__billing ?? null; export const sdkEnv = () => ({})',
  './notify': 'export const notify = async () => {}',
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
fs.symlinkSync(path.join(repo, 'marketplace'), path.join(tmp, 'marketplace'))
fs.symlinkSync(path.join(repo, 'employee-kit'), path.join(tmp, 'employee-kit'))
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const { AsyncQueue, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const runStore = await import('./runStore.ts')
const engine = await import('./engine.ts')
process.chdir(repo)
hooks.deregister()

const SOURCE = path.join(tmp, 'facts.md')
fs.writeFileSync(SOURCE, 'PartFinder searches the parts list by photo. It works with JDE release 9.2.')
const GOOD = 'PartFinder searches the parts list by photo.'
const BAD = 'PartFinder cuts downtime by 40%.'

let calls
let writer
let reviewer
let writerBot
// Stands in for Claude Code. A chat session keeps its prompt open; a task step has an answer format.
globalThis.__engineSdk = ({ prompt, options }) => {
  if (typeof prompt !== 'string') return chatSession(prompt)
  const events = new AsyncQueue()
  const role = options.outputFormat.schema.properties.criteria ? 'review' : 'draft'
  const call = { role, prompt, options }
  calls.push(call)
  const count = calls.filter((c) => c.role === role).length
  const end = (result) => {
    events.push({ type: 'result', subtype: 'success', is_error: false, session_id: `s${calls.length}`, result: '', total_cost_usd: 0.1,
      modelUsage: { sonnet: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } }, ...result })
    // A one-prompt session is over once it has answered.
    events.close()
  }
  const file = path.join(options.additionalDirectories[0] ?? tmp, 'post.md')
  const write = (text) => {
    events.push({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-test', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: file, content: text } }] } })
    fs.writeFileSync(file, text)
    events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })
  }
  options.abortController.signal.addEventListener('abort', () => events.close())
  void (async () => {
    const answer = await (role === 'draft' ? writer : reviewer)({ call, count, write, end })
    if (answer) end({ structured_output: answer })
  })()
  return { close: () => events.close(), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator]() }
}
const chats = []
function chatSession(prompt) {
  const events = new AsyncQueue()
  void (async () => {
    for await (const { message } of prompt) {
      chats.push(message.content)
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

const delivered = { status: 'delivered', summary: 'Wrote it.', questions: [] }
const drafts = (...texts) => ({ count, write }) => {
  write(texts[Math.min(count, texts.length) - 1])
  return delivered
}
// Reads the draft in the prompt and catches the made-up number, as the real reviewer should.
const honest = ({ call }) => {
  const bad = /<draft-[^>]*>[^<]*40%/.test(call.prompt)
  const ids = call.options.outputFormat.schema.properties.criteria.items.properties.id.enum
  return {
    claims: [bad
      ? { quote: BAD, source: 'none', source_quote: '', supported: false }
      : { quote: GOOD, source: 'facts.md', source_quote: 'searches the parts list by photo', supported: true }],
    criteria: ids.map((id) => ({ id, evidence: 'ok', findings: [], score: 3 })),
  }
}

async function until(what, ready) {
  for (let i = 0; i < 3000; i++) {
    const got = ready()
    if (got) return got
    await pause(1)
  }
  assert.fail(`Timed out waiting: ${what}`)
}
const settled = (id) => until('the task to settle', () => {
  const run = runStore.getRun(id)
  return !['queued', 'running'].includes(run.status) && (run.requesterId === null || run.reported === run.status) && run
})
const steps = (id) => runStore.stepsOf(id).map((s) => `${s.node}${s.attempt}:${s.status}`)
const task = (over = {}) => ({ requesterId: null, employeeId: writerBot.id, goal: 'Write a post about PartFinder', deliverable: 'post.md', sources: [SOURCE], playbook: null, ...over })

beforeEach(async () => {
  for (const run of writerBot ? runStore.runsOf(writerBot.id) : []) engine.cancelRun(run.id)
  await agent.closeSession('chief')
  runStore.closeRunStore()
  fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true })
  store.listBots()
  store.updateBot('chief', { router: false })
  store.createBot('Reviewer', 'Reviews drafts.', { template: 'reviewer', router: false })
  writerBot = store.createBot('Writer', 'Writes posts.', { router: false })
  rt.hops.clear()
  calls = []
  chats.length = 0
  writer = drafts(GOOD)
  reviewer = honest
  globalThis.__billing = null
})
after(async () => {
  await agent.closeSession('chief')
  runStore.closeRunStore()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('one employee finishes a task alone: the file is kept, delivered and recorded', async () => {
  const { id } = await engine.startTask(task({ review: false }))
  const run = await settled(id)
  assert.equal(run.status, 'succeeded')
  assert.equal(run.reason, 'passed')
  assert.equal(fs.readFileSync(run.deliveredPath, 'utf8'), GOOD)
  assert.equal(path.dirname(run.deliveredPath), path.join(writerBot.folder, 'drafts'))
  const trace = runStore.traceOf(id)
  assert.deepEqual(trace.steps.map((s) => s.node), ['draft', 'check'])
  const [draft] = trace.steps
  assert.equal(draft.costUsd, 0.1)
  assert.deepEqual(draft.tokens, { input: 1, cacheWrite: 4, cacheRead: 3, output: 2 })
  assert.ok(draft.context.some((c) => c.what === 'Source' && c.source === 'facts.md'))
  assert.ok(trace.events.some((e) => e.type === 'tool' && e.data.name === 'Write' && e.data.isError === false))
})

test('saying it is done without a file never counts as success', async () => {
  writer = () => delivered
  const { id } = await engine.startTask(task({ review: false }))
  const run = await settled(id)
  assert.equal(run.status, 'waiting_human')
  assert.equal(run.deliveredPath, null)
  const [, check] = runStore.stepsOf(id)
  assert.equal(check.result.evaluation.pass, false)
  assert.equal(check.result.evaluation.verdicts[0].id, 'file-exists')
})

test('a poor draft is caught, revised from the feedback, and passes', async () => {
  writer = drafts(BAD, GOOD)
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.status, 'succeeded')
  assert.deepEqual(steps(run.id), ['draft1:done', 'check1:done', 'review1:done', 'draft2:done', 'check2:done', 'review2:done'])
  const second = calls.filter((c) => c.role === 'draft')[1].prompt
  assert.match(second, /cuts downtime by 40%.*No source supports this/)
  assert.equal(fs.readFileSync(run.deliveredPath, 'utf8'), GOOD)
  // The writer's own account never reaches the reviewer.
  assert.ok(calls.filter((c) => c.role === 'review').every((c) => !c.prompt.includes('Wrote it.')))
})

test('the loop stops after three drafts and asks the user once', async () => {
  const ids = { n: 0 }
  writer = ({ write }) => (write(`Version ${++ids.n}`), delivered)
  // A different problem each time, so it is never simply stuck.
  reviewer = ({ call, count }) => {
    const all = call.options.outputFormat.schema.properties.criteria.items.properties.id.enum
    return { claims: [], criteria: all.map((id, i) => i === count % all.length
      ? { id, evidence: 'no', findings: [{ quote: '', problem: `Problem ${count}`, fix: 'Fix it.' }], score: 1 }
      : { id, evidence: 'ok', findings: [], score: 3 }) }
  }
  const run = await settled((await engine.startTask(task({ requesterId: 'chief' }))).id)
  assert.equal(run.reason, 'max_attempts')
  assert.equal(calls.filter((c) => c.role === 'draft').length, 3)
  const items = store.listItems().filter((i) => i.status === 'needs_you')
  assert.deepEqual(items.map((i) => i.botId), ['chief'])
  assert.equal(run.deliveredPath, null)
})

test('a revision that fixes nothing stops early', async () => {
  writer = drafts(BAD, `${BAD} Try it.`)
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.reason, 'no_improvement')
  assert.equal(calls.filter((c) => c.role === 'draft').length, 2)
})

test('an unchanged draft is not reviewed again', async () => {
  writer = drafts(BAD, BAD)
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.reason, 'no_improvement')
  assert.equal(calls.filter((c) => c.role === 'review').length, 1)
})

test('missing information stops with questions, and the answer finishes the task', async () => {
  writer = ({ count, write }) => (count === 1 ? { status: 'missing_information', summary: '', questions: ['Which release?'] } : (write(GOOD), delivered))
  const { id } = await engine.startTask(task({ requesterId: 'chief' }))
  const waiting = await settled(id)
  assert.equal(waiting.reason, 'missing_information')
  await until('the Chief to hear it', () => chats.some((c) => c.includes('Which release?')))
  assert.throws(() => engine.decideRun(id, 'revise', ' ', 'user'), /Answer the questions/)
  engine.decideRun(id, 'revise', 'Release 9.2', 'user')
  const run = await until('success', () => runStore.getRun(id).status === 'succeeded' && runStore.getRun(id))
  assert.match(calls.filter((c) => c.role === 'draft')[1].prompt, /Release 9\.2/)
  assert.match(calls.find((c) => c.role === 'review').prompt, /notes-from-the-user\.md/)
  assert.equal(store.listItems().find((i) => i.id === waiting.itemId).status, 'done')
  assert.equal(run.reason, 'passed')
})

test('the result reaches the one who assigned it, even if the employee says nothing', async () => {
  const run = await settled((await engine.startTask(task({ requesterId: 'chief' }))).id)
  await until('the Chief to hear it', () => chats.length === 1)
  assert.match(chats[0], /tracked task you assigned/)
  assert.ok(chats[0].includes(run.deliveredPath))
  engine.pump()
  await pause(20)
  assert.equal(chats.length, 1)
})

test('a technical failure is retried without using up a draft, then ends the run', async () => {
  writer = ({ count, write, end }) => (count === 1 ? end({ subtype: 'error_during_execution', errors: ['socket closed'] }) : (write(GOOD), delivered))
  const ok = await settled((await engine.startTask(task())).id)
  assert.equal(ok.status, 'succeeded')
  assert.deepEqual(steps(ok.id).slice(0, 2), ['draft1:error', 'draft1:done'])

  writer = ({ end }) => end({ subtype: 'error_during_execution', errors: ['socket closed'] })
  calls = []
  const bad = await settled((await engine.startTask(task({ requesterId: 'chief' }))).id)
  assert.equal(bad.status, 'failed')
  assert.equal(calls.length, 3)
  await until('the Chief to hear the failure', () => chats.some((c) => /Failed before a first draft[\s\S]*socket closed/.test(c)))
})

test('a restart in the middle of a step finishes the task with no step done twice', async () => {
  let release
  writer = () => new Promise((r) => (release = r))
  const { id } = await engine.startTask(task())
  await until('the draft to start', () => calls.length === 1)
  // What a killed server leaves: a step marked running that nobody is working on.
  globalThis.__willbotEngine.working.delete(id)
  writer = drafts(GOOD)
  engine.pump()
  const run = await settled(id)
  assert.equal(run.status, 'succeeded')
  assert.deepEqual(steps(id), ['draft1:interrupted', 'draft1:done', 'check1:done', 'review1:done'])
  // The lost process answers late. Nothing changes.
  release(delivered)
  await pause(20)
  assert.deepEqual(steps(id), ['draft1:interrupted', 'draft1:done', 'check1:done', 'review1:done'])
})

test('a process without the scheduler lock leaves tasks alone', async () => {
  fs.writeFileSync(path.join(tmp, 'data', 'scheduler.lock'), `${process.ppid}\n`)
  const { id } = await engine.startTask(task())
  await pause(20)
  assert.equal(runStore.getRun(id).status, 'queued')
  assert.equal(calls.length, 0)
})

test('a review that quotes text that is not there is sent back once, then a person decides', async () => {
  reviewer = (step) => {
    const review = honest(step)
    review.claims[0].source_quote = 'cuts costs in half'
    return review
  }
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.reason, 'invalid_review')
  const reviews = calls.filter((c) => c.role === 'review')
  assert.equal(reviews.length, 2)
  assert.match(reviews[1].prompt, /cuts costs in half.* is not in facts\.md/)
})

test('it asks before spending more than the budget', async () => {
  writer = drafts(BAD, GOOD)
  const run = await settled((await engine.startTask(task({ budgetUsd: 0.2 }))).id)
  assert.equal(run.reason, 'budget')
  assert.equal(calls.length, 2)
  engine.decideRun(run.id, 'revise', '', 'user')
  const more = await until('success', () => runStore.getRun(run.id).status === 'succeeded')
  assert.ok(more)
})

test('only the user may accept a draft that did not pass', async () => {
  writer = drafts(BAD, BAD)
  const { id } = await settled((await engine.startTask(task())).id)
  assert.throws(() => engine.decideRun(id, 'accept', '', 'employee'), /Only the user/)
  engine.decideRun(id, 'accept', '', 'user')
  const run = await until('success', () => runStore.getRun(id).status === 'succeeded' && runStore.getRun(id))
  assert.equal(run.reason, 'accepted')
  assert.equal(fs.readFileSync(run.deliveredPath, 'utf8'), BAD)
})

test('cancelling stops the step under way and delivers nothing', async () => {
  writer = () => new Promise(() => {})
  const { id } = await engine.startTask(task())
  await until('the draft to start', () => calls.length === 1)
  engine.cancelRun(id)
  assert.equal(calls[0].options.abortController.signal.aborted, true)
  await pause(20)
  assert.equal(runStore.getRun(id).status, 'cancelled')
  assert.deepEqual(steps(id), ['draft1:cancelled'])
})

test('a paused employee or API billing holds a task instead of failing it', async () => {
  globalThis.__billing = 'ANTHROPIC_API_KEY'
  const { id } = await engine.startTask(task())
  await pause(20)
  assert.equal(calls.length, 0)
  assert.equal(runStore.getRun(id).status, 'queued')
  globalThis.__billing = null
  store.updateBot(writerBot.id, { paused: true })
  engine.pump()
  await pause(20)
  assert.equal(calls.length, 0)
  store.updateBot(writerBot.id, { paused: false })
  engine.pump()
  assert.equal((await settled(id)).status, 'succeeded')
})

test('a task that cannot be done is refused before anything starts', async () => {
  const refused = (over, why) => assert.rejects(engine.startTask(task(over)), why)
  await refused({ employeeId: 'nobody' }, /no employee/)
  await refused({ employeeId: 'chief' }, /doesn't take tasks/)
  await refused({ requesterId: writerBot.id }, /itself/)
  await refused({ deliverable: '../post.md' }, /plain file name/)
  await refused({ sources: [path.join(tmp, 'gone.md')] }, /doesn't exist/)
  store.deleteBot(engine.reviewerFor(writerBot.id).id)
  await refused({}, /need the Reviewer/)
  assert.deepEqual(runStore.runsOf(writerBot.id), [])
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'runs')) && fs.readdirSync(path.join(tmp, 'data', 'runs')).length > 0, false)
})

test('a circle of assignments is refused', async () => {
  const other = store.createBot('Other', 'Helps.', { router: false })
  writer = () => new Promise(() => {})
  const first = await engine.startTask(task({ requesterId: other.id }))
  await assert.rejects(engine.startTask(task({ requesterId: writerBot.id, employeeId: other.id, parentRunId: first.id })), /circle/)
})

test("deleting an employee removes its tasks and their files, and keeps what it delivered", async () => {
  const run = await settled((await engine.startTask(task())).id)
  engine.forgetRuns(writerBot.id)
  assert.equal(runStore.getRun(run.id), null)
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'runs', run.id)), false)
  assert.equal(fs.existsSync(run.deliveredPath), true)
})

test('a second delivery never replaces a different file', async () => {
  const one = await settled((await engine.startTask(task({ review: false }))).id)
  writer = drafts('Another text.')
  const two = await settled((await engine.startTask(task({ review: false }))).id)
  assert.notEqual(one.deliveredPath, two.deliveredPath)
  assert.equal(fs.readFileSync(one.deliveredPath, 'utf8'), GOOD)
})
