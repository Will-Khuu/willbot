import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { after, beforeEach, test } from 'node:test'
import { endedAs, ENDINGS } from '../../scripts/ended.mjs'
import { exportPair, REQUEST, STATUS, writePair } from './backlogFixture.mjs'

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
    if (specifier.endsWith('.json')) return { ...nextResolve(specifier, context), importAttributes: { type: 'json' } }
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
fs.symlinkSync(path.join(repo, 'marketplace'), path.join(tmp, 'marketplace'))
fs.symlinkSync(path.join(repo, 'employee-kit'), path.join(tmp, 'employee-kit'))
fs.symlinkSync(path.join(repo, 'report-pages'), path.join(tmp, 'report-pages'))
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const { AsyncQueue, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const runStore = await import('./runStore.ts')
const engine = await import('./engine.ts')
const { taskAsks } = await import('./asks.ts')
const { askOf, endWords, openFailures, withHelp } = await import('./workflow.ts')
const { checkTrace, partName, spanOf, overlap, underWay } = await import('./trace.ts')
const improver = await import('./improver.ts')
const { taskTools } = await import('./assignTask.ts')
const { learningTools } = await import('./learning.ts')
const { runEvals } = await import('./evalRunner.ts')
process.chdir(repo)

const SOURCE = path.join(tmp, 'facts.md')
fs.writeFileSync(SOURCE, 'PartFinder searches the parts list by photo. It works with JDE release 9.2.')
const GOOD = 'PartFinder searches the parts list by photo.'
const BAD = 'PartFinder cuts downtime by 40%.'

let calls
let writer
let reviewer
let suggester
let sorter
let router
let writerBot
// The playbook will-bot picks when nobody names one.
let picked
// Stands in for Claude Code. A chat session keeps its prompt open; a task step has an answer format.
globalThis.__engineSdk = ({ prompt, options }) => {
  if (typeof prompt !== 'string') return chatSession(prompt)
  const events = new AsyncQueue()
  const { criteria, edits, unrelated, fits, kind } = options.outputFormat.schema.properties
  const role = kind ? 'classify' : fits ? 'route' : unrelated ? 'sort' : edits ? 'suggest' : criteria ? 'review' : 'draft'
  const call = { role, prompt, options }
  calls.push(call)
  const count = calls.filter((c) => c.role === role).length
  const end = (result) => {
    events.push({ type: 'result', subtype: 'success', is_error: false, session_id: `s${calls.length}`, result: '', total_cost_usd: 0.1,
      modelUsage: { sonnet: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } }, ...result })
    // A one-prompt session is over once it has answered.
    events.close()
  }
  const file = path.join(options.additionalDirectories?.[0] ?? tmp, /^Write the finished work to .*?([^/\\]+\.md)\. /m.exec(prompt)?.[1] ?? 'post.md')
  const write = (text) => {
    events.push({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-test', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: file, content: text } }] } })
    fs.writeFileSync(file, text)
    events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })
  }
  options.abortController.signal.addEventListener('abort', () => events.close())
  events.push({ type: 'system', subtype: 'hook_response', hook_event: 'SessionStart', output: 'You have testkit. Use it.' })
  events.push({ type: 'system', subtype: 'init' })
  void (async () => {
    const answer = await (role === 'draft' ? writer : role === 'review' ? reviewer : role === 'sort' ? sorter : role === 'route' ? router : role === 'classify' ? () => ({ playbook: picked, newTask: true, kind: 'everyday', reason: '' }) : suggester)({ call, count, write, end })
    if (answer) end({ structured_output: answer })
  })()
  const getContextUsage = async () => ({
    memoryFiles: [{ path: SOURCE, type: 'User', tokens: 1 }],
    skills: { totalSkills: 40, includedSkills: 1, tokens: 1, skillFrontmatter: [{ name: 'playbooks', path: SOURCE, tokens: 1 }] },
  })
  return { close: () => events.close(), getContextUsage, [Symbol.asyncIterator]: () => events[Symbol.asyncIterator]() }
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
const isMember = (id, ref) => id === ref || store.getBot(id)?.template === ref
const problemsOf = (trace) => checkTrace(trace, isMember).map((p) => `${p.about}: ${p.text}`)
// Whatever a test does to a task, it must have followed its workflow.
const settled = async (id) => {
  const run = await until('the task to settle', () => {
    const now = runStore.getRun(id)
    return !['queued', 'running', 'waiting_child'].includes(now.status) && (now.requesterId === null || now.reported === now.status) && now
  })
  assert.deepEqual(problemsOf(runStore.traceOf(id)), [])
  return run
}
// Someone who looks at what the task asks now, and decides on that.
const decide = (id, decision, note, by) => engine.decideRun(id, runStore.getRun(id).ask?.id ?? null, decision, note, by)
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
  sorter = () => ({ unrelated: [] })
  picked = 'none'
  router = () => ({ reason: '', fits: [] })
  globalThis.__billing = null
})
after(async () => {
  hooks.deregister()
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
  assert.deepEqual(taskAsks().map((a) => [a.runId, a.ownerId]), [[run.id, 'chief']])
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
  assert.throws(() => decide(id, 'revise', ' ', 'user'), /Answer the questions/)
  decide(id, 'revise', 'Release 9.2', 'user')
  const run = await until('success', () => runStore.getRun(id).status === 'succeeded' && runStore.getRun(id))
  assert.match(calls.filter((c) => c.role === 'draft')[1].prompt, /Release 9\.2/)
  assert.match(calls.find((c) => c.role === 'review').prompt, /notes-from-the-user\.md/)
  assert.deepEqual([waiting.itemId, store.listItems()], [null, []])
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
  decide(run.id, 'revise', '', 'user')
  const more = await until('success', () => runStore.getRun(run.id).status === 'succeeded')
  assert.ok(more)
})

test('only the user may accept a draft that did not pass', async () => {
  writer = drafts(BAD, BAD)
  const { id } = await settled((await engine.startTask(task())).id)
  assert.throws(() => decide(id, 'accept', '', 'employee'), /Only the user/)
  decide(id, 'accept', '', 'user')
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

test("deleting an employee for good removes only the tasks it worked on, and keeps what it delivered", async () => {
  const run = await settled((await engine.startTask(task())).id)
  // Retiring it, asking for the task and reviewing it are in retire.test.mjs.
  engine.forgetRuns(run.reviewerId)
  assert.equal(runStore.getRun(run.id).status, 'succeeded')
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

// The improvement loop: an employee whose playbook never says to open with the
// problem, and a checklist that asks for it.
const PLAYBOOK = '# Post\n\n1. Write the post.\n2. Save it.\n'
const FIX = 'Open with the problem.'
function gapInPlaybook() {
  const skill = path.join(writerBot.folder, '.claude/skills/playbooks')
  fs.mkdirSync(path.join(skill, 'playbooks'), { recursive: true })
  fs.writeFileSync(path.join(skill, 'playbooks/post.md'), PLAYBOOK)
  fs.writeFileSync(path.join(skill, 'verify.md'), '# Verify\n\n1. **Opening.** The first line names the problem.\n2. **Clear.** It reads well.\n')
  // Does what its playbook says, or what the feedback on its last draft says.
  writer = ({ call, write }) => (write(call.prompt.includes(FIX) ? `A worn part has no number. ${GOOD}` : GOOD), delivered)
  reviewer = ({ call }) => {
    const opens = /<draft-[^>]*>\s*A worn part/.test(call.prompt)
    return {
      claims: [],
      criteria: call.options.outputFormat.schema.properties.criteria.items.properties.id.enum.map((id) => (id === 'opening' && !opens
        ? { id, evidence: 'no problem named', findings: [{ quote: GOOD, problem: 'It opens with the product.', fix: FIX }], score: 0 }
        : { id, evidence: 'ok', findings: [], score: 3 })),
    }
  }
  suggester = () => ({ why: 'It never says how to open.', edits: [{ before: '1. Write the post.', after: `1. Write the post. ${FIX}` }] })
  return path.join(skill, 'playbooks/post.md')
}
let taskNumber = 0
const doTasks = async (n) => {
  const ids = []
  for (let i = 0; i < n; i++) ids.push((await settled((await engine.startTask(task({ playbook: 'post.md', goal: `Subject no. ${++taskNumber};` }))).id)).id)
  return ids
}
const suggestions = () => runStore.suggestionsOf(writerBot.id)
const finished = () => until('the suggestion', () => ['ready', 'failed'].includes(suggestions()[0].status) && suggestions()[0])

test('a gap in a playbook is found, a fix is written, and the test shows it helps', async () => {
  const file = gapInPlaybook()
  await doTasks(2)
  assert.deepEqual(suggestions(), [])
  const ids = await doTasks(2)
  const [found] = suggestions()
  assert.equal(found.status, 'found')
  assert.deepEqual(found.reasons.map((r) => [r.id, r.count]), [['opening', 4]])
  assert.equal(store.listItems().filter((i) => i.botId === writerBot.id && i.status === 'needs_you').length, 1)
  // Counting is free: nothing was written or tested yet.
  assert.equal(calls.filter((c) => c.role === 'suggest').length, 0)

  const runsBefore = runStore.runsOf(writerBot.id).length
  calls = []
  improver.startSuggestion(found.id)
  const done = await finished()
  assert.equal(done.verdict, 'better')
  assert.equal(done.trials.length, 12)
  assert.ok(done.heldOut.every((h) => !done.evidence.includes(h.runId)) && done.heldOut.some((h) => h.runId === ids[1]))
  const prompt = calls.find((c) => c.role === 'suggest').prompt
  assert.ok(done.heldOut.every((h) => !prompt.includes(runStore.getRun(h.runId).brief.goal)))
  // Both versions are held to the playbook in use.
  assert.ok(calls.filter((c) => c.role === 'review').every((c) => !c.prompt.includes(`1. Write the post. ${FIX}`)))
  assert.equal(fs.readFileSync(file, 'utf8'), PLAYBOOK)
  assert.match(fs.readFileSync(done.file, 'utf8'), /Clearly better[\s\S]*Open with the problem/)
  assert.equal(runStore.runsOf(writerBot.id).length, runsBefore)
  assert.equal(fs.readdirSync(path.join(tmp, 'data/runs')).length, runsBefore)

  // Once the user edits the playbook, counting starts over for the new version.
  fs.writeFileSync(file, PLAYBOOK.replace('Write the post.', `Write the post. ${FIX}`))
  await doTasks(1)
  const { scores } = improver.improvementsState(writerBot)
  assert.deepEqual(scores.map((s) => [s.passedFirst, s.tasks]), [[1, 1], [0, 4]])
  assert.equal(suggestions().length, 1)
})

test('an edit that does not help is reported as no clear improvement', async () => {
  gapInPlaybook()
  await doTasks(3)
  suggester = () => ({ why: 'Be nicer.', edits: [{ before: '2. Save it.', after: '2. Save it carefully.' }] })
  improver.startSuggestion(suggestions()[0].id)
  assert.equal((await finished()).verdict, 'no_clear_improvement')
})

test('a fix that does not fit the playbook is sent back once, then given up', async () => {
  gapInPlaybook()
  await doTasks(3)
  suggester = () => ({ why: 'x', edits: [{ before: 'not in there', after: 'y' }] })
  improver.startSuggestion(suggestions()[0].id)
  const done = await finished()
  assert.equal(done.status, 'failed')
  assert.match(done.error, /exactly once/)
  assert.match(calls.filter((c) => c.role === 'suggest')[1].prompt, /could not be used/)
})

test('a test cut off by a restart goes on without repeating finished tries', async () => {
  gapInPlaybook()
  await doTasks(3)
  const normal = writer
  let started = 0
  writer = (step) => (++started > 4 ? new Promise(() => {}) : normal(step))
  improver.startSuggestion(suggestions()[0].id)
  await until('four tries', () => suggestions()[0].trials.length === 4)
  globalThis.__willbotImproving.clear()
  writer = normal
  engine.pump()
  const done = await finished()
  assert.equal(done.verdict, 'better')
  assert.equal(done.trials.length, 6)
})

test('stopping a test ends it and leaves no file', async () => {
  gapInPlaybook()
  await doTasks(3)
  writer = () => new Promise(() => {})
  const [{ id }] = suggestions()
  improver.startSuggestion(id)
  await until('a try to start', () => calls.at(-1).role === 'draft')
  improver.dismissSuggestion(id)
  await pause(20)
  assert.equal(runStore.getSuggestion(id).status, 'dismissed')
  assert.equal(fs.existsSync(path.join(writerBot.folder, 'suggestions')), false)
  improver.noticeRepeats(writerBot.id)
  assert.equal(suggestions().length, 1)
})

test("the user's corrections of a tracked task count for the employee who did it", async () => {
  gapInPlaybook()
  reviewer = honest
  const [first, second] = await Promise.all([1, 2].map(async () => settled((await engine.startTask(task({ playbook: 'post.md', requesterId: 'chief' }))).id)))
  const correct = (bot, taskId) => learningTools(bot).find((t) => t[0] === 'log_correction')[3]({ request: 'Post', did: 'No price', wanted: 'Says the price', playbook: null, task: taskId, suggested_fix: null })
  assert.equal((await correct(store.createBot('Other', 'x'), first.id)).isError, true)
  await correct(store.getBot('chief'), first.id)
  assert.deepEqual(suggestions(), [])
  await correct(store.getBot('chief'), second.id)
  const [found] = suggestions()
  assert.deepEqual(found.corrections.map((c) => c.wanted), ['Says the price', 'Says the price'])
  assert.match(fs.readFileSync(path.join(writerBot.folder, 'corrections.md'), 'utf8'), /post\.md/)
  assert.deepEqual(store.readEvals(writerBot.id).tests.map((t) => t.runId), [first.id, second.id])
})

test('a task test does the real work again and grades the draft', async () => {
  gapInPlaybook()
  const [id] = await doTasks(1)
  store.updateEvals(writerBot.id, (f) => ({ ...f, tests: [{ id: 't', input: 'Task 1', expectPlaybook: 'post.md', lookFor: '', createdAt: '', runId: id }] }))
  await runEvals(writerBot.id)
  const normal = writer
  writer = ({ write }) => (write(`A worn part has no number. ${GOOD}`), delivered)
  await runEvals(writerBot.id)
  writer = normal
  const [after, before] = store.readEvals(writerBot.id).runs.map((r) => r.results[0])
  assert.deepEqual([before.kind, before.pass, after.pass], ['task', false, true])
  assert.match(before.grade.reason, /opens with the product/)
  assert.equal(before.reply, GOOD)
})

test('editing the playbook yourself closes the notice about the old version', async () => {
  const file = gapInPlaybook()
  await doTasks(3)
  const [{ id, itemId }] = suggestions()
  fs.writeFileSync(file, `${PLAYBOOK}3. ${FIX}\n`)
  improver.noticeRepeats(writerBot.id)
  assert.equal(runStore.getSuggestion(id).status, 'dismissed')
  assert.equal(store.listItems().find((i) => i.id === itemId).status, 'done')
  assert.equal(suggestions().length, 1)
})

const given = (step, what) => step.context.filter((c) => c.what === what)

test('a step is told only what its task needs, and records the rest as left out', async () => {
  gapInPlaybook()
  fs.writeFileSync(path.join(writerBot.folder, '.claude/skills/playbooks/playbooks/other.md'), '# Tax return\n\nFile the tax return.\n')
  store.writeMemory(writerBot.id, [{ date: '2026-12-01', text: 'Never use emojis.' }, { date: '2026-12-02', text: 'The dentist moved to Friday.' }])
  store.writeMemory(store.listBots().find((b) => b.template === 'reviewer').id, [{ date: '2026-12-03', text: 'Quote exactly.' }])
  store.saveHandbook({ howWeWork: 'Be brief. Use the tone:plain skill.', aboutMe: [{ date: '2026-12-01', text: 'Lives in Oslo.' }] }, 'user')
  sorter = ({ call }) => {
    const lines = call.prompt.split('\n')
    return { unrelated: lines.flatMap((l) => (/dentist|Oslo/.test(l) ? [Number(l.split('.')[0])] : [])) }
  }
  const run = await settled((await engine.startTask(task({ playbook: 'post.md' }))).id)
  assert.equal(calls.filter((c) => c.role === 'sort').length, 1)
  const drafts = calls.filter((c) => c.role === 'draft')
  assert.equal(drafts.length, 2)
  for (const { prompt, options } of drafts) {
    const told = `${options.systemPrompt.append}\n${prompt}`
    assert.match(told, /Never use emojis/)
    assert.doesNotMatch(told, /dentist|Oslo|tax return|Quote exactly|claude plugin install/)
    assert.deepEqual([...options.skills].sort(), ['playbooks', 'pstack:deslop', 'pstack:unslop', 'tone:plain'])
  }
  const review = calls.find((c) => c.role === 'review').options.systemPrompt.append
  assert.match(review, /Quote exactly/)
  assert.doesNotMatch(review, /emojis|dentist/)

  const [first, , , second] = runStore.stepsOf(run.id)
  assert.deepEqual(given(first, 'Memory').map((c) => [c.source, c.leftOut]), [['2026-12-01: Never use emojis.', false], ['2026-12-02: The dentist moved to Friday.', true]])
  assert.deepEqual(given(first, 'About the user').map((c) => c.leftOut), [true])
  assert.deepEqual(given(first, 'Team handbook').map((c) => c.source), ['version 1'])
  assert.deepEqual(given(first, 'Playbook').map((c) => c.source), ['post.md'])
  assert.deepEqual(given(first, 'Instructions file').length, 1)
  assert.deepEqual(given(first, 'Start-up text from a plugin').map((c) => c.source), ['testkit'])
  assert.deepEqual(given(first, 'Skill it could open').map((c) => c.source), ['playbooks'])
  assert.match(given(first, 'Skills')[0].source, /^39 others/)
  assert.ok(first.context.every((c) => c.sha256.length === 64))
  assert.equal(second.node, 'draft')
  assert.equal(given(second, 'Feedback on the last draft').length, 1)
})

test('when sorting the notes fails, every note goes in', async () => {
  store.writeMemory(writerBot.id, [{ date: '2026-12-02', text: 'The dentist moved to Friday.' }])
  sorter = ({ end }) => end({ subtype: 'error_during_execution', is_error: true })
  await settled((await engine.startTask(task())).id)
  const draft = calls.find((c) => c.role === 'draft')
  assert.match(draft.options.systemPrompt.append, /dentist/)
  // Without a playbook nothing says which skills it needs, so none are hidden.
  assert.equal(draft.options.skills, undefined)
})

test('a memory saved half way does not change a task under way', async () => {
  gapInPlaybook()
  const normal = writer
  writer = (step) => {
    store.writeMemory(writerBot.id, [{ date: '2026-12-02', text: 'New rule.' }])
    return normal(step)
  }
  await doTasks(1)
  assert.ok(calls.filter((c) => c.role === 'draft').every((c) => !c.options.systemPrompt.append.includes('New rule')))
})

// Handing work on: a task nobody was named for, and a step that asks another
// employee for a piece of its own.
const assign = async (from, over = {}) => {
  const [, , , run] = taskTools(store.getBot(from)).find(([name]) => name === 'assign_task')
  const out = await run({ goal: 'Write a post', details: '', deliverable: 'post.md', sources: [SOURCE], playbook: null, ...over })
  return { said: out.content[0].text, isError: out.isError }
}

test('a task for nobody in particular goes to the one employee it fits', async () => {
  router = () => ({ reason: 'Posts are its job.', fits: [writerBot.id] })
  const { said } = await assign('chief')
  assert.match(said, /started by Writer/)
  const [run] = runStore.runsOf(writerBot.id)
  assert.deepEqual(runStore.traceOf(run.id).events.find((e) => e.type === 'routed').data, { to: writerBot.id, reason: 'Posts are its job.' })
  const offered = calls.find((c) => c.role === 'route').options.outputFormat.schema.properties.fits.items.enum
  assert.ok(offered.includes(writerBot.id))
  for (const id of ['chief', 'egg', engine.reviewerFor(writerBot.id).id]) assert.ok(!offered.includes(id), id)
})

test('the Chief cannot choose the playbook, and other employees still can', async () => {
  const fields = (id) => Object.keys(taskTools(store.getBot(id)).find(([name]) => name === 'assign_task')[2])
  assert.ok(!fields('chief').some((f) => f === 'playbook' || f === 'report'))
  assert.ok(fields('research').includes('playbook'))
  gapInPlaybook()
  picked = 'post.md'
  // Sent anyway, it changes nothing: will-bot picks from the employee's own playbooks.
  assert.match((await assign('chief', { to: writerBot.id, playbook: null })).said, /with the playbook post\.md/)
  assert.match((await assign('research', { to: writerBot.id, playbook: null })).said, /without a playbook/)
})

test('when it fits several, nobody, or cannot be worked out, nothing starts and the user is asked', async () => {
  router = () => ({ reason: 'Both write.', fits: [writerBot.id, 'research'] })
  assert.match((await assign('chief')).said, /Ask the user to pick.*Writer.*Research Bot/)
  router = () => ({ reason: 'No plumber.', fits: [] })
  assert.match((await assign('chief')).said, /nobody's job/)
  router = () => ({ reason: '', fits: ['made-up'] })
  assert.match((await assign('chief')).said, /couldn't work out/)
  router = ({ end }) => end({ subtype: 'error_during_execution', is_error: true })
  assert.match((await assign('chief')).said, /couldn't work out/)
  assert.deepEqual(runStore.runsOf('chief'), [])
})

const PART = 'The table lists 12 parts.'
let analyst
// The writer asks for a table first, and uses it when it gets one.
function needsTable(to = () => analyst.id) {
  analyst = store.createBot('Analyst', 'Makes tables.', { router: false })
  const playbooks = path.join(analyst.folder, '.claude/skills/playbooks/playbooks')
  fs.mkdirSync(playbooks, { recursive: true })
  fs.writeFileSync(path.join(playbooks, 'table.md'), '# Tables\n\nMake a table.\n')
  // The table makes no claim about PartFinder to check.
  reviewer = ({ call }) => (call.prompt.includes(`>\n${PART}\n</draft`) ? { ...honest({ call }), claims: [] } : honest({ call }))
  writer = ({ call, write }) => {
    if (call.options.systemPrompt.append.startsWith('You are Analyst')) return (write(PART), delivered)
    if (/# Help you asked for/.test(call.prompt)) return (write(GOOD), delivered)
    return { status: 'needs_help', summary: '', questions: [], help: { to: to(), goal: 'Make the parts table', details: 'For the post.', deliverable: 'table.md' } }
  }
}
const helpIn = (id) => runStore.stepsOf(id).flatMap((s) => (s.result?.kind === 'child' ? [s.result.help] : []))
const childIn = (id) => until('the child', () => runStore.childrenOf(id)[0])

test("another employee's piece becomes a source, and only the finished work is reported", async () => {
  needsTable()
  const run = await settled((await engine.startTask(task({ requesterId: 'chief' }))).id)
  assert.equal(run.status, 'succeeded')
  assert.deepEqual(steps(run.id), ['draft1:done', 'child1:done', 'draft1:done', 'check1:done', 'review1:done'])
  const [help] = helpIn(run.id)
  assert.equal(help.status, 'succeeded')
  const child = runStore.getRun(help.runId)
  assert.deepEqual([child.parentRunId, child.taskId, child.requesterId, child.employeeId], [run.id, run.id, writerBot.id, analyst.id])
  assert.ok(runStore.stepsOf(child.id).some((s) => s.node === 'review'))
  // Only someone trained for a kind of document can be asked.
  assert.deepEqual(calls.find((c) => c.role === 'draft').options.outputFormat.schema.properties.help.properties.to.enum, [analyst.id])
  const final = calls.filter((c) => c.role === 'draft').at(-1).prompt
  assert.match(final, /<source name="table.md">\nThe table lists 12 parts/)
  const review = calls.filter((c) => c.role === 'review').at(-1)
  assert.ok(review.options.outputFormat.schema.properties.claims.items.properties.source.enum.includes('table.md'))
  // What the child cost counts for the task that asked.
  assert.ok(Math.abs(runStore.stepsOf(run.id)[1].costUsd - 0.2) < 1e-9)
  await until('the chat', () => chats.length)
  await pause(20)
  assert.equal(chats.length, 1)
  assert.match(chats[0], /Writer's task/)
})

test('a child that fails reaches its parent as a failure', async () => {
  needsTable()
  const normal = writer
  writer = (step) => (step.call.options.systemPrompt.append.startsWith('You are Analyst') ? step.end({ subtype: 'error_during_execution', is_error: true, errors: ['The disk is full'] }) : normal(step))
  const run = await settled((await engine.startTask(task())).id)
  const [help] = helpIn(run.id)
  assert.equal(help.status, 'failed')
  assert.equal(help.artifact, null)
  assert.match(help.text, /technical reason/)
  assert.equal(runStore.getRun(help.runId).status, 'failed')
  const final = calls.filter((c) => c.role === 'draft').at(-1).prompt
  assert.match(final, /"Analyst" did not deliver "Make the parts table": It kept failing/)
  assert.doesNotMatch(final, /table\.md">/)
  assert.equal(run.status, 'succeeded')
})

test('work never goes back to someone already waiting on it, also after a restart', async () => {
  needsTable()
  // The analyst asks the writer, who waits for the analyst.
  const normal = writer
  let hold
  const held = new Promise((resolve) => (hold = resolve))
  writer = async (step) => {
    if (!step.call.options.systemPrompt.append.startsWith('You are Analyst')) return normal(step)
    if (/# Help you asked for/.test(step.call.prompt)) return (step.write(PART), delivered)
    await held
    return { status: 'needs_help', summary: '', questions: [], help: { to: writerBot.id, goal: 'Do it for me', details: '', deliverable: 'x.md' } }
  }
  const { id } = await engine.startTask(task())
  const child = await childIn(id)
  await until('the parent to wait', () => runStore.getRun(id).status === 'waiting_child')
  const asked = await until('the analyst', () => calls.find((c) => c.role === 'draft' && c.options.systemPrompt.append.startsWith('You are Analyst')))
  assert.ok(!asked.options.outputFormat.schema.properties.help?.properties.to.enum.includes(writerBot.id))
  runStore.closeRunStore()
  hold()
  assert.equal((await settled(id)).status, 'succeeded')
  const [refused] = helpIn(child.id)
  assert.equal(refused.status, 'refused')
  assert.match(refused.text, /circle/)
  assert.equal(runStore.childrenOf(id).length, 1)
  assert.equal(runStore.childrenOf(child.id).length, 0)
})

test('a restart while a child works finds the same child', async () => {
  needsTable()
  const normal = writer
  let stuck = true
  writer = (step) => (stuck && step.call.options.systemPrompt.append.startsWith('You are Analyst') ? new Promise(() => {}) : normal(step))
  const { id } = await engine.startTask(task())
  const child = await childIn(id)
  await until('the child to run', () => runStore.stepsOf(child.id).length > 0 && runStore.getRun(id).status === 'waiting_child')
  // What a new process knows: only the records.
  globalThis.__willbotEngine.working.clear()
  runStore.closeRunStore()
  stuck = false
  engine.pump()
  assert.equal((await settled(id)).status, 'succeeded')
  assert.deepEqual(runStore.childrenOf(id).map((c) => c.id), [child.id])
})

test('cancelling a task cancels what it asked for, and cancelling only that lets the task go on', async () => {
  needsTable()
  const normal = writer
  writer = (step) => (step.call.options.systemPrompt.append.startsWith('You are Analyst') ? new Promise(() => {}) : normal(step))
  const one = await engine.startTask(task())
  const child = await childIn(one.id)
  await until('the parent to wait', () => runStore.getRun(one.id).status === 'waiting_child')
  engine.cancelRun(one.id)
  assert.equal(runStore.getRun(child.id).status, 'cancelled')
  const two = await engine.startTask(task())
  const other = await childIn(two.id)
  await until('the parent to wait', () => runStore.getRun(two.id).status === 'waiting_child')
  engine.cancelRun(other.id)
  assert.equal((await settled(two.id)).status, 'succeeded')
  assert.equal(helpIn(two.id)[0].status, 'cancelled')
})

test("a child's question goes to whoever the user is talking to, and the answer goes on from there", async () => {
  needsTable()
  const normal = writer
  writer = (step) => (step.call.options.systemPrompt.append.startsWith('You are Analyst') && !/12 parts, please/.test(step.call.prompt)
    ? { status: 'missing_information', summary: '', questions: ['How many parts?'] } : normal(step))
  const { id } = await engine.startTask(task({ requesterId: 'chief' }))
  const child = await childIn(id)
  await until('the question in chat', () => chats.some((c) => /How many parts/.test(c)))
  assert.equal(runStore.getRun(id).status, 'waiting_child')
  const [asked] = taskAsks()
  assert.deepEqual([asked.runId, asked.ownerId], [child.id, 'chief'])
  assert.ok(chats.some((c) => c.includes(asked.ask.id)))
  const [, , , answer] = taskTools(store.getBot('chief')).find(([name]) => name === 'answer_task')
  assert.equal((await answer({ task: child.id, request: '', decision: 'revise', answer: '12 parts, please' })).isError, true)
  assert.equal((await answer({ task: child.id, request: asked.ask.id, decision: 'revise', answer: '12 parts, please' })).isError, false)
  assert.equal((await settled(id)).status, 'succeeded')
})

test('a task can ask for help only so often', async () => {
  needsTable()
  writer = ({ call, write }) => {
    if (call.options.systemPrompt.append.startsWith('You are Analyst')) return (write(PART), delivered)
    if (!call.options.outputFormat.schema.properties.help) return (write(GOOD), delivered)
    return { status: 'needs_help', summary: '', questions: [], help: { to: analyst.id, goal: 'Another table', details: '', deliverable: 'table.md' } }
  }
  const run = await settled((await engine.startTask(task())).id)
  assert.equal(run.status, 'succeeded')
  assert.equal(helpIn(run.id).length, 2)
  const sources = calls.filter((c) => c.role === 'review').at(-1).options.outputFormat.schema.properties.claims.items.properties.source.enum
  assert.deepEqual(sources, ['facts.md', 'table.md', '2-table.md', 'none'])
})

test('assigning over and over without the user ends, also after a restart', async () => {
  writer = () => new Promise(() => {})
  for (let i = 0; i < 6; i++) agent.sendMessage(store.getBot('chief'), 'News', [], null, { from: writerBot.id, task: { id: 'x', next: '' } })
  rt.hops.clear()
  assert.match((await assign('chief', { to: writerBot.id })).said, /limit of 6/)
  agent.sendMessage(store.getBot('chief'), 'Go on', [], null)
  assert.match((await assign('chief', { to: writerBot.id })).said, /started by Writer/)
})

const KIT = JSON.parse(fs.readFileSync(path.join(repo, 'scripts/fixtures/workflow/launch-kit.json'), 'utf8'))
function giveKit(change = {}) {
  const skill = path.join(writerBot.folder, '.claude/skills/playbooks')
  fs.mkdirSync(path.join(skill, 'playbooks'), { recursive: true })
  fs.mkdirSync(path.join(skill, 'workflows'), { recursive: true })
  for (const name of ['linkedin-post', 'customer-email']) fs.writeFileSync(path.join(skill, `playbooks/${name}.md`), `# ${name}\n`)
  fs.writeFileSync(path.join(skill, 'playbooks/launch-kit.md'), '---\nworkflow: launch-kit.json\nsections: Post, Email\n---\n# Launch kit\n')
  fs.writeFileSync(path.join(skill, 'workflows/launch-kit.json'), JSON.stringify({ ...KIT, nodes: { ...KIT.nodes, ...change } }))
}
const isPost = (call) => /LinkedIn post/.test(call.prompt.split('# What to deliver')[0])
const kitWriter = ({ call, write }) => (write(`## ${isPost(call) ? 'Post' : 'Email'}\n\n${GOOD}\n`), delivered)
const kit = (over = {}) => task({ playbook: 'launch-kit.md', deliverable: 'kit.md', goal: 'Launch PartFinder', ...over })
const waitsFor = (id, nodeId) => until(`the run to ask at ${nodeId}`, () => {
  const run = runStore.getRun(id)
  return run.status === 'waiting_human' && askOf(run, runStore.stepsOf(id)).nodeId === nodeId && run
})

test('two branches work at the same time, join once, and wait for approval', async () => {
  giveKit()
  let both
  const met = new Promise((resolve) => (both = resolve))
  let under = 0
  // Neither draft ends before the other has begun.
  writer = async (step) => {
    if (++under === 2) both()
    await met
    return kitWriter(step)
  }
  const { id } = await engine.startTask(kit({ requesterId: 'chief' }))
  await waitsFor(id, 'approve')
  const children = runStore.childrenOf(id)
  assert.equal(children.length, 2)
  assert.deepEqual(children.map((c) => [c.employeeId, c.status, c.workflow]), Array(2).fill([writerBot.id, 'succeeded', null]))
  assert.ok(children.every((c) => c.budgetUsd <= 2.5))
  await until('the question in chat', () => chats.some((c) => /good enough to go in one kit[\s\S]*Made so far[\s\S]*Only the user can approve/.test(c)))
  assert.throws(() => decide(id, 'accept', '', 'employee'), /Only the user/)
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  assert.deepEqual([run.status, run.reason], ['succeeded', 'passed'])
  assert.deepEqual(runStore.stepsOf(id).map((s) => s.nodeId).slice(2), ['approve', 'kit', 'check'])
  assert.equal(fs.readFileSync(run.deliveredPath, 'utf8'), `## Post\n\n${GOOD}\n\n## Email\n\n${GOOD}\n`)
  assert.ok(Math.abs(runStore.stepsOf(id).reduce((sum, s) => sum + s.costUsd, 0) - 0.4) < 1e-9)
})

test('a restart with one branch done finds the other and joins once', async () => {
  giveKit()
  let stuck = true
  writer = (step) => (stuck && isPost(step.call) ? new Promise(() => {}) : kitWriter(step))
  const { id } = await engine.startTask(kit())
  await until('one branch to be recorded', () => helpIn(id).length === 1 && runStore.getRun(id).status === 'waiting_child')
  globalThis.__willbotEngine.working.clear()
  runStore.closeRunStore()
  stuck = false
  engine.pump()
  await waitsFor(id, 'approve')
  assert.equal(runStore.childrenOf(id).length, 2)
  assert.deepEqual(helpIn(id).map((h) => h.status), ['succeeded', 'succeeded'])
})

test('a part that keeps failing is tried again, then the user decides, and the gap shows in the file', async () => {
  giveKit()
  writer = (step) => (isPost(step.call) ? step.end({ subtype: 'error_during_execution', is_error: true, errors: ['The disk is full'] }) : kitWriter(step))
  const { id } = await engine.startTask(kit())
  assert.equal((await waitsFor(id, 'gap')).reason, 'part_failed')
  assert.equal(runStore.childrenOf(id).length, 3)
  decide(id, 'accept', '', 'user')
  // The kit lacks its Post section, so it doesn't pass by itself.
  assert.equal((await waitsFor(id, 'fix')).reason, 'max_attempts')
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  assert.equal(run.reason, 'accepted')
  assert.match(fs.readFileSync(run.deliveredPath, 'utf8'), /^\[CONFIRM: this part is missing: Write a LinkedIn post/)
})

test('sending the parts back makes them again with what the user said', async () => {
  giveKit()
  writer = kitWriter
  const { id } = await engine.startTask(kit())
  await waitsFor(id, 'approve')
  calls = []
  decide(id, 'revise', 'Say it is for JDE 9.2', 'user')
  await until('both to be made again', () => runStore.childrenOf(id).length === 4)
  await waitsFor(id, 'approve')
  const again = calls.filter((c) => c.role === 'draft')
  assert.equal(again.length, 2)
  assert.ok(again.every((c) => /The user added: Say it is for JDE 9.2/.test(c.prompt)))
})

test('cancelling a workflow stops every branch', async () => {
  giveKit()
  writer = () => new Promise(() => {})
  const { id } = await engine.startTask(kit())
  await until('both branches', () => runStore.childrenOf(id).length === 2)
  engine.cancelRun(id)
  assert.deepEqual(runStore.childrenOf(id).map((c) => c.status), ['cancelled', 'cancelled'])
  await pause(20)
  assert.equal(runStore.getRun(id).status, 'cancelled')
  assert.equal(runStore.childrenOf(id).length, 2)
})

test('a workflow with a mistake is refused before anything starts', async () => {
  giveKit({ both: { type: 'join', next: 'nowhere' } })
  await assert.rejects(engine.startTask(kit()), /launch-kit.json can't run. "both" goes to "nowhere"/)
  giveKit({ email: { ...KIT.nodes.email, employee: 'ams-marketing' } })
  await assert.rejects(engine.startTask(kit()), /isn't on the team/)
  giveKit({ email: { ...KIT.nodes.email, playbook: 'gone.md' } })
  await assert.rejects(engine.startTask(kit()), /needs the playbook gone.md/)
  assert.equal(calls.length, 0)
  assert.equal(runStore.runsOf(writerBot.id).length, 0)
})

test('one trace holds the branches and everything passed on below them', async () => {
  giveKit()
  needsTable()
  const helped = writer
  // The writer of the post asks the analyst for a table; the email is written alone.
  writer = (step) => {
    const analyst = step.call.options.systemPrompt.append.startsWith('You are Analyst')
    return analyst || (isPost(step.call) && !/# Help you asked for/.test(step.call.prompt)) ? helped(step) : kitWriter(step)
  }
  const { id } = await engine.startTask(kit())
  await waitsFor(id, 'approve')
  const trace = runStore.traceOf(id)
  assert.deepEqual(trace.children.map((c) => partName(c.run)).sort(), ['email', 'post'])
  assert.equal(underWay(trace).length, 0)
  const post = trace.children.find((c) => partName(c.run) === 'post')
  const [table] = post.children
  assert.equal(partName(table.run), null)
  assert.deepEqual([table.run.employeeId, table.run.status], [store.listBots().find((b) => b.name === 'Analyst').id, 'succeeded'])
  assert.ok(overlap(spanOf(post), spanOf(table)))
  assert.ok(table.steps.some((s) => s.node === 'review' && s.tokens.output > 0 && s.endedAt))
  assert.deepEqual(problemsOf(trace), [])
})

test('the workflow check catches a wrong employee, a wrong step and a wrong ending', async () => {
  giveKit()
  writer = kitWriter
  const { id } = await engine.startTask(kit())
  await waitsFor(id, 'approve')
  decide(id, 'accept', '', 'user')
  await settled(id)
  // Each fault is planted in a copy of a good record.
  const planted = (change) => {
    const trace = structuredClone(runStore.traceOf(id))
    change(trace)
    return problemsOf(trace).join(' | ')
  }
  const other = store.createBot('Other', 'Something else.', { router: false }).id
  assert.equal(planted(() => {}), '')
  assert.match(planted((t) => (t.children[0].run.employeeId = other)), /employee: The part "\w+" went to the wrong employee/)
  assert.match(planted((t) => (t.children[1].steps.find((s) => s.node === 'review').employeeId = other)), /employee: Review 1 was not done by the Reviewer/)
  assert.match(planted((t) => (t.children[1].run.reviewerId = t.children[1].run.employeeId)), /reviewed their own work/)
  // Routes: no approval, a branch joined twice, and a review that was skipped.
  assert.match(planted((t) => t.steps.splice(2, 1)), /path: "kit 1" came when approve was due/)
  assert.match(planted((t) => t.steps.splice(2, 0, t.steps[1])), /path: ".+ 1" came when approve was due/)
  assert.match(planted((t) => t.steps.splice(1, 1)), /path: "approve 1" came when \w+ was due/)
  // Stops: too early, against the last verdict, and without a file.
  assert.match(planted((t) => t.children[0].steps.pop()), /stop: It ended as succeeded, but its workflow was not there yet/)
  const fail = (steps) => (steps.findLast((s) => s.result?.kind === 'evaluation').result.evaluation.pass = false)
  assert.match(planted((t) => fail(t.children[0].steps)), /stop: It succeeded though its last check did not pass/)
  assert.match(planted((t) => (t.steps.find((s) => s.node === 'combine').result.artifact = null)), /stop: It succeeded without a file/)
  assert.match(planted((t) => (t.run.reason = 'accepted')), /the user never accepted it/)
  assert.match(planted((t) => Object.assign(t.run, { status: 'waiting_human', reason: 'approval' })), /asked the user when its workflow did not call for it/)
  assert.match(planted((t) => (t.children[0].run.status = 'running')), /ended while another employee was still working/)
})

// The analyst's table says 40%, which nobody can prove, and the writer copies it when told to.
function unprovenTable(post) {
  needsTable()
  const asks = writer
  writer = (step) => {
    if (step.call.options.systemPrompt.append.startsWith('You are Analyst')) return (step.write(BAD), delivered)
    if (/# Help you asked for/.test(step.call.prompt)) return (step.write(post), delivered)
    return asks(step)
  }
  // It would take the number from any source that has it.
  reviewer = ({ call }) => {
    const answer = honest({ call })
    const source = /<source-\w+ name="([^"]+)">\n[^<]*40%/.exec(call.prompt)?.[1]
    if (answer.claims[0].quote === BAD && source) answer.claims[0] = { quote: BAD, source, source_quote: 'downtime by 40%', supported: true }
    return answer
  }
}
async function acceptTable(note = '') {
  const { id } = await engine.startTask(task())
  const child = await childIn(id)
  await until('the table to need the user', () => runStore.getRun(child.id).status === 'waiting_human')
  decide(child.id, 'accept', note, 'user')
  return { run: await settled(id), child: runStore.getRun(child.id) }
}

test('a draft the user accepted though it failed is background, and proves nothing', async () => {
  unprovenTable(BAD)
  const { run, child } = await acceptTable()
  assert.equal(child.reason, 'accepted')
  // The number is in the accepted table and nowhere else, so the post can't pass on it.
  assert.deepEqual([run.status, run.reason], ['waiting_human', 'no_improvement'])
  const [help] = helpIn(run.id)
  assert.deepEqual(help.failed.map((f) => [f.title, f.findings[0].quote]), [['Every claim has a source', BAD]])
  assert.match(help.text, /You accepted it as it is\. Not passed: Every claim has a source/)
  const told = calls.filter((c) => c.role === 'draft').at(-1).prompt
  assert.match(told, /# Background, not a source[\s\S]*table\.md by "Analyst"\. Not passed: Every claim has a source - "PartFinder cuts downtime by 40%\."/)
  assert.match(told, /did not pass, but the user accepted it/)
  assert.doesNotMatch(told, /It was checked/)
  const review = calls.filter((c) => c.role === 'review').at(-1)
  assert.match(review.prompt, /# Background, not a source[\s\S]*table\.md had not passed/)
  assert.deepEqual(review.options.outputFormat.schema.properties.claims.items.properties.source.enum, ['facts.md', 'none'])
})

test('work beside an accepted draft passes on its own sources, or on what the user said', async () => {
  unprovenTable(GOOD)
  assert.deepEqual([(await acceptTable()).run.reason], ['passed'])
  unprovenTable(BAD)
  const { run } = await acceptTable('We measured it in March: PartFinder cuts downtime by 40%.')
  assert.deepEqual([run.status, run.reason], ['succeeded', 'passed'])
})

test('a draft that passed is still a source, and says so', async () => {
  needsTable()
  const run = await settled((await engine.startTask(task())).id)
  assert.deepEqual(helpIn(run.id).map((h) => [h.failed, h.text]), [[[], 'Passed every check.']])
  const told = calls.filter((c) => c.role === 'draft').at(-1).prompt
  assert.match(told, /table\.md\. It was checked, and it is in the sources above/)
  assert.doesNotMatch(told, /# Background/)
})

test('a kit with a part the user accepted never says it passed every check', async () => {
  giveKit()
  writer = (step) => (isPost(step.call) ? (step.write(`## Post\n\n${BAD}\n`), delivered) : kitWriter(step))
  const { id } = await engine.startTask(kit({ requesterId: 'chief' }))
  const post = await until('the post to need the user', () => runStore.childrenOf(id).find((c) => c.status === 'waiting_human'))
  decide(post.id, 'accept', '', 'user')
  await waitsFor(id, 'approve')
  await until('the question in chat', () => chats.some((c) => /linkedin-post\.md \(accepted without passing: Every claim has a source\)/.test(c)))
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  const { steps: done } = runStore.traceOf(id)
  assert.match(done.find((s) => s.node === 'combine').result.summary, /Joined 2 of 2 documents\. Accepted without passing: linkedin-post\.md/)
  const words = endWords(run, done)
  assert.match(words, /passed its last check, but not everything in it did\. Not passed: linkedin-post\.md: Every claim has a source/)
  assert.doesNotMatch(engine.resultText(run, done), /Passed every check/)
})

test('a part that uses an accepted one gets it as background too, also after a restart', async () => {
  giveKit({ post: { ...KIT.nodes.post, next: 'email' }, email: { ...KIT.nodes.email, uses: ['post'], next: 'approve' }, both: undefined, gap: undefined })
  const file = path.join(writerBot.folder, '.claude/skills/playbooks/workflows/launch-kit.json')
  const flow = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const n of ['approve', 'fix']) flow.nodes[n].next[1].to = 'post'
  fs.writeFileSync(file, JSON.stringify({ ...flow, start: 'post' }))
  writer = (step) => (isPost(step.call) ? (step.write(`## Post\n\n${BAD}\n`), delivered) : kitWriter(step))
  const { id } = await engine.startTask(kit())
  const post = await until('the post to need the user', () => runStore.childrenOf(id).find((c) => c.status === 'waiting_human'))
  runStore.closeRunStore()
  decide(post.id, 'accept', 'Fine for now', 'user')
  await waitsFor(id, 'approve')
  const email = runStore.childrenOf(id).find((c) => c.brief.deliverable === 'customer-email.md')
  assert.deepEqual(email.brief.sources.map((s) => s.name), ['facts.md'])
  assert.deepEqual(email.brief.background.map((b) => [b.file.name, b.from, b.failed.length, b.notes]), [['linkedin-post.md', 'Writer', 1, ['Fine for now']]])
})

test('a figure the reviewer left out goes back once, and then the user is asked', async () => {
  writer = drafts(`${GOOD} ${BAD}`)
  const onlyGood = ({ call }) => ({ ...honest({ call }), claims: [{ quote: GOOD, source: 'facts.md', source_quote: 'searches the parts list by photo', supported: true }] })
  for (const lazy of [({ call }) => ({ ...honest({ call }), claims: [] }), onlyGood]) {
    calls = []
    reviewer = lazy
    const run = await settled((await engine.startTask(task())).id)
    assert.deepEqual([run.status, run.reason, steps(run.id).length], ['waiting_human', 'invalid_review', 4])
    assert.match(calls.at(-1).prompt, /Your last review was rejected[\s\S]*says "40%", and none of your claims covers it/)
  }
  // Told what it missed, it finds the claim, and the draft is fixed.
  calls = []
  writer = drafts(`${GOOD} ${BAD}`, GOOD)
  reviewer = (step) => (step.count === 1 ? onlyGood(step) : honest(step))
  const run = await settled((await engine.startTask(task())).id)
  assert.deepEqual([run.status, steps(run.id).map((s) => s.split(':')[0])], ['succeeded', ['draft1', 'check1', 'review1', 'review1', 'draft2', 'check2', 'review2']])
})

test('a routing test counts only a playbook that really opened', async () => {
  const dir = path.join(writerBot.folder, '.claude/skills/playbooks/playbooks')
  fs.mkdirSync(dir, { recursive: true })
  for (const name of ['email', 'post']) fs.writeFileSync(path.join(dir, `${name}.md`), `# ${name}\n`)
  store.updateEvals(writerBot.id, (f) => ({ ...f, tests: [{ id: 't', input: 'Write an email', expectPlaybook: 'email.md', lookFor: '', createdAt: '', runId: null }] }))
  const usual = globalThis.__engineSdk
  // reads: the playbook asked for, and how it went. Results come back in the opposite order.
  const routed = async (...reads) => {
    globalThis.__engineSdk = ({ options }) => {
      const events = new AsyncQueue()
      const grading = Boolean(options.outputFormat)
      if (!grading) {
        const content = reads.map(([name], i) => ({ type: 'tool_use', id: `r${i}`, name: 'Read', input: { file_path: path.join(dir, `${name}.md`) } }))
        events.push({ type: 'assistant', parent_tool_use_id: null, message: { model: 'm', content } })
        const results = reads.flatMap(([, how], i) => (how === 'silent' ? [] : [{ type: 'tool_result', tool_use_id: `r${i}`, content: how, ...(how === 'failed' && { is_error: true }) }]))
        events.push({ type: 'user', message: { content: results.reverse() } })
      }
      events.push({ type: 'result', subtype: 'success', is_error: false, session_id: 's', result: 'My plan', total_cost_usd: 0, modelUsage: {}, structured_output: grading ? { pass: true, reason: 'fine' } : undefined })
      events.close()
      return { close: () => {}, getContextUsage: async () => ({}), [Symbol.asyncIterator]: () => events[Symbol.asyncIterator]() }
    }
    await runEvals(writerBot.id)
    const [result] = store.readEvals(writerBot.id).runs[0].results
    return [result.opened.join(), result.pass]
  }
  try {
    assert.deepEqual(await routed(['email', 'ok']), ['email.md', true])
    assert.deepEqual(await routed(['email', 'failed']), ['', false])
    assert.deepEqual(await routed(['email', 'silent']), ['', false])
    assert.deepEqual(await routed(['email', 'failed'], ['email', 'ok']), ['email.md', true])
    assert.deepEqual(await routed(['post', 'ok']), ['post.md', false])
    // The one that failed is the right one, whatever order the results come in.
    assert.deepEqual(await routed(['email', 'failed'], ['post', 'ok']), ['post.md', false])
  } finally {
    globalThis.__engineSdk = usual
  }
})

// Rewrites the closed database as it was before the outcome of accepted drafts was kept.
function asBefore({ forget } = {}) {
  runStore.closeRunStore()
  const old = new DatabaseSync(path.join(tmp, 'data/runs.db'))
  for (const { id, data } of old.prepare('SELECT id, data FROM runs').all()) {
    const run = JSON.parse(data)
    delete run.brief.background
    old.prepare('UPDATE runs SET data = ? WHERE id = ?').run(JSON.stringify(run), id)
  }
  for (const { id, data } of old.prepare('SELECT id, data FROM steps').all()) {
    const step = JSON.parse(data)
    if (step.result?.kind !== 'child') continue
    delete step.result.help.failed
    delete step.result.help.notes
    if (/^You accepted/.test(step.result.help.text)) step.result.help.text = 'You accepted it as it is.'
    old.prepare('UPDATE steps SET data = ? WHERE id = ?').run(JSON.stringify(step), id)
  }
  if (forget) old.prepare('DELETE FROM runs WHERE id = ?').run(forget)
  old.close()
}
const saved = () => {
  runStore.closeRunStore()
  const file = new DatabaseSync(path.join(tmp, 'data/runs.db'), { readOnly: true })
  const rows = [...file.prepare('SELECT data FROM runs ORDER BY id').all(), ...file.prepare('SELECT data FROM steps ORDER BY seq').all()].map((r) => r.data)
  file.close()
  return rows
}
// A kit whose post was accepted with the made-up number, paused at the approval.
async function kitWithBadPost() {
  giveKit()
  writer = (step) => (isPost(step.call) ? (step.write(`## Post\n\n${BAD}\n`), delivered) : kitWriter(step))
  const { id } = await engine.startTask(kit())
  const post = await until('the post to need the user', () => runStore.childrenOf(id).find((c) => c.status === 'waiting_human'))
  decide(post.id, 'accept', '', 'user')
  await waitsFor(id, 'approve')
  return { id, post: post.id }
}

test('a kit saved by the version before still knows which part was only accepted', async () => {
  const { id } = await kitWithBadPost()
  asBefore()
  const failed = () => helpIn(id).map((h) => [h.artifact.name, h.failed.map((f) => f.title)]).sort()
  const first = failed()
  assert.deepEqual(first, [['customer-email.md', []], ['linkedin-post.md', ['Every claim has a source']]])
  // Opening it again changes nothing.
  const once = saved()
  assert.deepEqual(failed(), first)
  assert.deepEqual(saved(), once)
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  assert.match(engine.resultText(run, runStore.stepsOf(id)), /Not passed: linkedin-post\.md: Every claim has a source/)
  assert.doesNotMatch(engine.resultText(run, runStore.stepsOf(id)), /Passed every check/)
})

test('a part whose record is gone is never taken for one that passed', async () => {
  const { id, post } = await kitWithBadPost()
  asBefore({ forget: post })
  const help = helpIn(id).find((h) => h.artifact.name === 'linkedin-post.md')
  assert.match(help.failed[0].findings[0].problem, /record/)
  assert.doesNotMatch(help.text, /Passed|accepted/)
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  assert.match(engine.resultText(run, runStore.stepsOf(id)), /Not passed: linkedin-post\.md: /)
})

test('after an upgrade a reviewer can cite the help that passed, and not the help that was accepted', async () => {
  for (const [text, sources, background] of [[PART, ['facts.md', 'table.md', 'none'], []], [BAD, ['facts.md', 'none'], ['table.md']]]) {
    calls = []
    unprovenTable(GOOD)
    const usual = writer
    let hold = true
    const reached = new Promise((resolve) => {
      writer = (step) => {
        if (step.call.options.systemPrompt.append.startsWith('You are Analyst')) return (step.write(text), delivered)
        if (hold && /# Help you asked for/.test(step.call.prompt)) return (resolve(), new Promise(() => {}))
        return usual(step)
      }
    })
    const seen = reviewer
    reviewer = (step) => (step.call.prompt.includes(`>\n${PART}\n</draft`) ? { ...honest(step), claims: [] } : seen(step))
    const { id } = await engine.startTask(task())
    const child = await childIn(id)
    if (text === BAD) {
      await until('the table to need the user', () => runStore.getRun(child.id).status === 'waiting_human')
      decide(child.id, 'accept', '', 'user')
    }
    await reached
    globalThis.__willbotEngine.working.clear()
    asBefore()
    hold = false
    engine.pump()
    assert.equal((await settled(id)).reason, 'passed')
    const review = calls.filter((c) => c.role === 'review').at(-1)
    assert.deepEqual(review.options.outputFormat.schema.properties.claims.items.properties.source.enum, sources)
    assert.equal(/# Background, not a source/.test(review.prompt), background.length > 0)
  }
})

test('an accepted file that an old task was given as a source stops being one', async () => {
  const { id, post } = await kitWithBadPost()
  // What the version before did for a part that uses an accepted one: its file went in as a source.
  const email = runStore.childrenOf(id).find((c) => c.brief.deliverable === 'customer-email.md')
  const bad = helpIn(id).find((h) => h.runId === post).artifact
  asBefore()
  const old = new DatabaseSync(path.join(tmp, 'data/runs.db'))
  const change = (change) => {
    const run = JSON.parse(old.prepare('SELECT data FROM runs WHERE id = ?').get(email.id).data)
    const next = change(run)
    old.prepare('UPDATE runs SET data = ?, created_at = ? WHERE id = ?').run(JSON.stringify(next), next.createdAt, email.id)
  }
  change((run) => ({ ...run, createdAt: new Date().toISOString(), brief: { ...run.brief, sources: [...run.brief.sources, bad] } }))
  old.close()
  const { brief } = runStore.getRun(email.id)
  assert.deepEqual(brief.sources.map((s) => s.name), ['facts.md'])
  assert.deepEqual(brief.background.map((b) => [b.file.name, b.failed.map((f) => f.title)]), [['linkedin-post.md', ['Every claim has a source']]])
})

const emailOnly = (change) => {
  giveKit(change)
  fs.writeFileSync(path.join(writerBot.folder, '.claude/skills/playbooks/playbooks/launch-kit.md'), '---\nworkflow: launch-kit.json\nsections: Email\n---\n# Launch kit\n')
}

test('a joined file answers only for the parts that are in it', async () => {
  emailOnly({ kit: { ...KIT.nodes.kit, parts: ['email'] } })
  writer = (step) => (isPost(step.call) ? (step.write(`## Post\n\n${BAD}\n`), delivered) : kitWriter(step))
  const { id } = await engine.startTask(kit())
  const post = await until('the post to need the user', () => runStore.childrenOf(id).find((c) => c.status === 'waiting_human'))
  decide(post.id, 'accept', '', 'user')
  await waitsFor(id, 'approve')
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  assert.equal(endWords(run, runStore.stepsOf(id)), 'Passed every check.')
})

test('a joined file says which part is missing', async () => {
  emailOnly()
  writer = (step) => (isPost(step.call) ? step.end({ subtype: 'error_during_execution', is_error: true, errors: ['The disk is full'] }) : kitWriter(step))
  const { id } = await engine.startTask(kit())
  await waitsFor(id, 'gap')
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  const done = runStore.stepsOf(id)
  assert.equal(run.reason, 'passed')
  assert.match(done.find((s) => s.node === 'combine').result.summary, /Joined 1 of 2 documents\. Missing: post\./)
  assert.match(endWords(run, done), /Not passed: The part "post" is missing/)
  assert.doesNotMatch(engine.resultText(run, done), /Passed every check/)
  assert.equal(endedAs(run, openFailures(run, done)), ENDINGS[1])
  const { brief } = withHelp({ brief: { sources: [], background: [] } }, [{ runId: id, planned: false, employee: 'Writer', goal: '', status: 'succeeded', artifact: done.find((s) => s.node === 'combine').result.artifact, text: '', failed: openFailures(run, done), notes: [] }])
  assert.deepEqual([brief.sources.length, brief.background.length], [0, 1])
})

// Facts are reviewed and the format is checked, in either order, and then the user decides.
const twoChecks = (first, second) => ({
  start: 'draft',
  nodes: {
    draft: { type: 'draft', next: first },
    [first]: { type: first === 'facts' ? 'review' : 'check', next: second },
    [second]: { type: second === 'facts' ? 'review' : 'check', next: 'you' },
    you: { type: 'human', ask: 'Take it?', next: [{ when: 'accept', to: 'done' }, { to: 'draft' }] },
    done: { type: 'end', status: 'succeeded' },
  },
})

test('a passed format check never clears a failed review, in either order', async () => {
  for (const flow of [twoChecks('facts', 'format'), twoChecks('format', 'facts')]) {
    unprovenTable(GOOD)
    const skill = path.join(analyst.folder, '.claude/skills/playbooks')
    fs.mkdirSync(path.join(skill, 'workflows'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'workflows/two.json'), JSON.stringify(flow))
    fs.writeFileSync(path.join(skill, 'playbooks/table.md'), '---\nworkflow: two.json\n---\n# Tables\n')
    const { id } = await engine.startTask(task({ employeeId: analyst.id, playbook: 'table.md', requesterId: 'chief' }))
    await waitsFor(id, 'you')
    // The user sees what failed before deciding, and the writer hears it when it goes back.
    assert.match(engine.resultText(runStore.getRun(id), runStore.stepsOf(id)), /Every claim has a source: No source supports this/)
    decide(id, 'accept', '', 'user')
    const run = await settled(id)
    const done = runStore.stepsOf(id)
    assert.deepEqual(openFailures(run, done).map((f) => f.title), ['Every claim has a source'])
    assert.match(endWords(run, done), /You accepted it as it is\. Not passed: Every claim has a source/)

    // The same when another employee asked for it: they get it as background.
    picked = 'table.md'
    const asked = await engine.startTask(task())
    const child = await childIn(asked.id)
    await waitsFor(child.id, 'you')
    decide(child.id, 'accept', '', 'user')
    assert.equal((await settled(asked.id)).status, 'succeeded')
    assert.deepEqual(helpIn(asked.id).map((h) => h.failed.map((f) => f.title)), [['Every claim has a source']])
    const review = calls.filter((c) => c.role === 'review').at(-1)
    assert.deepEqual(review.options.outputFormat.schema.properties.claims.items.properties.source.enum, ['facts.md', 'none'])
  }
})

// Workflows with several reviews, that end with the user.
const yourCall = { type: 'human', next: [{ when: 'accept', to: 'done' }, { to: 'draft' }] }
const theEnd = { type: 'end', status: 'succeeded' }

function reviewsInARow(count) {
  const nodes = { draft: { type: 'draft', next: 'review1' } }
  for (let n = 1; n <= count; n++) {
    nodes['review' + n] = { type: 'review', next: n === count ? 'you' : 'review' + (n + 1) }
  }
  return { start: 'draft', nodes: { ...nodes, you: yourCall, done: theEnd } }
}

function installFlow(bot, file, flow) {
  const skill = path.join(bot.folder, '.claude/skills/playbooks')
  for (const dir of ['playbooks', 'workflows']) fs.mkdirSync(path.join(skill, dir), { recursive: true })
  fs.writeFileSync(path.join(skill, 'workflows/verify.json'), JSON.stringify(flow))
  fs.writeFileSync(path.join(skill, 'playbooks', file), '---\nworkflow: verify.json\n---\n# Test\n')
}

test('a budget stop before the second review keeps the file out of sources', async () => {
  needsTable()
  picked = 'table.md'
  installFlow(analyst, 'table.md', reviewsInARow(2))
  const normal = reviewer
  let first = true
  reviewer = (step) => {
    if (!first) return normal(step)
    first = false
    // The child's $0.10 draft plus $4.90 review use its full $5 test budget.
    step.end({ structured_output: normal(step), total_cost_usd: 4.90 })
  }
  const { id } = await engine.startTask(task({ budgetUsd: 10 }))
  const child = await childIn(id)
  assert.equal((await waitsFor(child.id, 'you')).reason, 'budget')
  assert.deepEqual(runStore.stepsOf(child.id).map(s => s.nodeId), ['draft', 'review1'])
  decide(child.id, 'accept', '', 'user')
  await until('parent finishes', () => runStore.getRun(id).status === 'succeeded')
  const last = calls.filter(c => c.role === 'review').at(-1)
  const allowed = last.options.outputFormat.schema.properties.claims.items.properties.source.enum
  assert.deepEqual(allowed, ['facts.md', 'none'])
  assert.ok(helpIn(id)[0].failed.length > 0)
  // It earns the playbook no pass, and none of this depends on what is kept in memory.
  const scored = () => improver.improvementsState(analyst).scores.find((s) => s.playbook === 'table.md')
  assert.deepEqual([scored().tasks, scored().passedFirst], [1, 0])
  runStore.closeRunStore()
  assert.deepEqual([scored().tasks, scored().passedFirst], [1, 0])
  assert.match(endWords(runStore.getRun(child.id), runStore.stepsOf(child.id)), /Not passed: A required review never ran \(The work stopped before "review2"\)/)
})

test('a file that got both of its reviews can be cited', async () => {
  needsTable()
  picked = 'table.md'
  installFlow(analyst, 'table.md', reviewsInARow(2))
  const { id } = await engine.startTask(task())
  const child = await childIn(id)
  await waitsFor(child.id, 'you')
  assert.deepEqual(runStore.stepsOf(child.id).map((s) => s.nodeId), ['draft', 'review1', 'review2'])
  runStore.closeRunStore()
  decide(child.id, 'accept', '', 'user')
  await until('parent finishes', () => runStore.getRun(id).status === 'succeeded')
  const last = calls.filter((c) => c.role === 'review').at(-1)
  assert.deepEqual(last.options.outputFormat.schema.properties.claims.items.properties.source.enum, ['facts.md', 'table.md', 'none'])
  assert.deepEqual(helpIn(id)[0].failed, [])
  const score = improver.improvementsState(analyst).scores.find((s) => s.playbook === 'table.md')
  assert.deepEqual([score.tasks, score.passedFirst], [1, 1])
})

test('a rejected first draft cannot earn a first pass through its revision', async () => {
  installFlow(writerBot, 'probe.md', { start: 'draft', nodes: {
    draft: { type: 'draft', next: 'gate' },
    gate: { type: 'human', ask: 'Proceed to review?', next: [{ when: 'accept', to: 'facts' }, { to: 'draft' }] },
    facts: { type: 'review', next: 'you' }, you: yourCall, done: theEnd,
  } })
  writer = drafts(BAD, GOOD)
  const { id } = await engine.startTask(task({ playbook: 'probe.md' }))
  await waitsFor(id, 'gate')
  decide(id, 'revise', 'Remove the unsupported claim.', 'user')
  await waitsFor(id, 'gate')
  decide(id, 'accept', '', 'user')
  await waitsFor(id, 'you')
  decide(id, 'accept', '', 'user')
  await until('delivery', () => runStore.getRun(id).status === 'succeeded')
  const score = improver.improvementsState(writerBot).scores.find(s => s.playbook === 'probe.md')
  assert.equal(score?.passedFirst ?? 0, 0)
})

test('three reviews of one task cannot trigger the three-task threshold', async () => {
  installFlow(writerBot, 'probe.md', reviewsInARow(3))
  writer = drafts(BAD)
  const { id } = await engine.startTask(task({ playbook: 'probe.md' }))
  await waitsFor(id, 'you')
  decide(id, 'accept', '', 'user')
  await until('delivery', () => runStore.getRun(id).status === 'succeeded')
  improver.noticeRepeats(writerBot.id)
  const { suggestions } = improver.improvementsState(writerBot)
  assert.deepEqual(suggestions.filter(s => s.playbook === 'probe.md').map(s => s.reasons), [])
})

test('three tasks that fail the same reviews are a repeat, with evidence', async () => {
  installFlow(writerBot, 'probe.md', reviewsInARow(3))
  const ids = []
  for (let n = 0; n < 3; n++) {
    writer = drafts(BAD)
    const { id } = await engine.startTask(task({ playbook: 'probe.md' }))
    ids.push(id)
    await waitsFor(id, 'you')
    decide(id, 'accept', '', 'user')
    await until('delivery', () => runStore.getRun(id).status === 'succeeded')
  }
  improver.noticeRepeats(writerBot.id)
  const [found] = improver.improvementsState(writerBot).suggestions.filter((s) => s.playbook === 'probe.md')
  assert.deepEqual(found.reasons.map((r) => [r.count, r.of]), [[3, 3]])
  assert.equal(found.evidence.length, 2)
  assert.ok(found.evidence.every((id) => ids.includes(id)))
  // Every review's finding is still there to read.
  assert.equal(openFailures(runStore.getRun(ids[0]), runStore.stepsOf(ids[0])).length, 3)
})

for (const gate of [false, true]) {
  test('an interrupted second draft stays out of sources, gate=' + gate, async () => {
    needsTable()
    picked = 'table.md'
    installFlow(analyst, 'table.md', { start: 'draft', nodes: {
      draft: { type: 'draft', next: 'facts' },
      facts: { type: 'review', next: gate ? 'gate' : 'polish' },
      ...(gate ? { gate: { type: 'human', ask: 'Proceed to final draft?',
        next: [{ when: 'accept', to: 'polish' }, { to: 'draft' }] } } : {}),
      polish: { type: 'draft', next: 'proof' },
      proof: { type: 'review', next: 'you' },
      you: yourCall, done: theEnd,
    } })
    const normal = reviewer
    let first = true
    reviewer = (step) => {
      if (!first) return normal(step)
      first = false
      step.end({ structured_output: normal(step), total_cost_usd: 4.90 })
    }
    const { id } = await engine.startTask(task({ budgetUsd: 10 }))
    const child = await childIn(id)
    if (gate) {
      await waitsFor(child.id, 'gate')
      decide(child.id, 'accept', '', 'user')
    }
    assert.equal((await waitsFor(child.id, 'you')).reason, 'budget')
    decide(child.id, 'accept', '', 'user')
    await until('parent finishes', () => runStore.getRun(id).status === 'succeeded')
    const last = calls.filter(c => c.role === 'review').at(-1)
    const allowed = last.options.outputFormat.schema.properties.claims.items.properties.source.enum
    assert.deepEqual(allowed, ['facts.md', 'none'])
    assert.ok(helpIn(id)[0].failed.length > 0)
    const words = () => endWords(runStore.getRun(child.id), runStore.stepsOf(child.id))
    assert.match(words(), /You accepted it as it is\. Not passed: The work on it was stopped early/)
    runStore.closeRunStore()
    assert.match(words(), /Not passed: The work on it was stopped early/)
    assert.ok(helpIn(id)[0].failed.length > 0)
  })
}

for (const optional of [false, true]) {
  test('a review on an unused failure branch does not change a pass, optional=' + optional, async () => {
    installFlow(writerBot, 'post.md', { start: 'draft', nodes: {
      draft: { type: 'draft', next: 'format' },
      format: { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: optional ? 'extra' : 'you' }] },
      ...(optional ? { extra: { type: 'review', next: 'you' } } : {}),
      you: yourCall, done: theEnd,
    } })
    const run = await settled((await engine.startTask(task({ playbook: 'post.md' }))).id)
    const steps = runStore.stepsOf(run.id)
    assert.equal(run.reason, 'passed')
    assert.deepEqual(steps.map(s => s.nodeId), ['draft', 'format'])
    assert.deepEqual(openFailures(run, steps), [])
    const score = improver.improvementsState(writerBot).scores.find(s => s.playbook === 'post.md')
    assert.equal(score.passedFirst, 1)
  })
}

test('a missing part cannot earn a full pass for a launch kit', async () => {
  emailOnly({
    fix: { type: 'human', next: [{ when: 'accept', to: 'done' }, { to: 'repair' }] },
    repair: { type: 'draft', next: 'check' },
  })
  writer = (step) => isPost(step.call)
    ? step.end({ subtype: 'error_during_execution', is_error: true, errors: ['The disk is full'] })
    : kitWriter(step)
  const { id } = await engine.startTask(kit())
  await waitsFor(id, 'gap')
  decide(id, 'accept', '', 'user')
  const run = await settled(id)
  assert.match(endWords(run, runStore.stepsOf(id)), /The part "post" is missing/)
  const score = improver.improvementsState(writerBot).scores.find(s => s.playbook === 'launch-kit.md')
  assert.equal(score?.passedFirst ?? 0, 0)
})

test('a review on the failure branch counts when the task goes that way', async () => {
  // Too short, so the format check fails and the extra review runs. It fails too, or passes.
  for (const [text, failed] of [[BAD, ['Number of words in the file', 'Every claim has a source']], [GOOD, ['Number of words in the file']]]) {
    installFlow(writerBot, 'post.md', { start: 'draft', nodes: {
      draft: { type: 'draft', next: 'format' },
      format: { type: 'check', next: [{ when: 'passed', to: 'done' }, { to: 'extra' }] },
      extra: { type: 'review', next: 'you' }, you: yourCall, done: theEnd,
    } })
    fs.writeFileSync(path.join(writerBot.folder, '.claude/skills/playbooks/playbooks/post.md'), '---\nworkflow: verify.json\nwords: 500-900\n---\n# Test\n')
    writer = drafts(text)
    const { id } = await engine.startTask(task({ playbook: 'post.md' }))
    await waitsFor(id, 'you')
    decide(id, 'accept', '', 'user')
    const run = await settled(id)
    const steps = runStore.stepsOf(id)
    assert.deepEqual(steps.map((s) => s.nodeId), ['draft', 'format', 'extra', 'you'])
    assert.deepEqual(openFailures(run, steps).map((f) => f.title), failed)
  }
  const score = improver.improvementsState(writerBot).scores.find((s) => s.playbook === 'post.md')
  assert.deepEqual([score.tasks, score.passedFirst], [2, 0])
})

test('a kit earns credit for what is in it, and a later one never changes the first', async () => {
  const scored = () => improver.improvementsState(writerBot).scores.find((s) => s.playbook === 'launch-kit.md')
  const repair = {
    fix: { type: 'human', next: [{ when: 'accept', to: 'done' }, { to: 'repair' }] },
    repair: { type: 'draft', next: 'check' },
  }
  // Every part is there.
  emailOnly(repair)
  writer = kitWriter
  const whole = await engine.startTask(kit())
  await waitsFor(whole.id, 'approve')
  decide(whole.id, 'accept', '', 'user')
  await settled(whole.id)
  assert.deepEqual([scored().tasks, scored().passedFirst], [1, 1])
  // The post failed, but this kit was never meant to hold it. It is another version of the playbook, or the same with another score.
  emailOnly({ ...repair, kit: { ...KIT.nodes.kit, parts: ['email'] } })
  writer = (step) => (isPost(step.call) ? step.end({ subtype: 'error_during_execution', is_error: true, errors: ['The disk is full'] }) : kitWriter(step))
  const before = improver.improvementsState(writerBot).scores.filter((s) => s.playbook === 'launch-kit.md').reduce((n, s) => n + s.passedFirst, 0)
  const { id } = await engine.startTask(kit())
  await waitsFor(id, 'gap')
  decide(id, 'accept', '', 'user')
  assert.equal(endWords(await settled(id), runStore.stepsOf(id)), 'Passed every check.')
  assert.equal(improver.improvementsState(writerBot).scores.filter((s) => s.playbook === 'launch-kit.md').reduce((n, s) => n + s.passedFirst, 0), before + 1)
})

// A report whose numbers code works out, done by the real AMS Reporting employee.
let exports = 0
function backlogTask(label, over = {}) {
  const analyst = store.listBots().find((b) => b.template === 'ams-reporting') ?? store.createBot('AMS Reporting', 'Builds reports.', { template: 'ams-reporting', router: false })
  const files = writePair(path.join(tmp, `export-${++exports}`), exportPair({ status: STATUS[label] }))
  return { requesterId: null, employeeId: analyst.id, goal: 'Work order backlog for North Mill', deliverable: 'backlog.md', sources: files, report: REQUEST, ...over }
}
const editing = (change = (text) => text) => ({ call, write }) => {
  const file = path.join(call.options.additionalDirectories[0], 'backlog.md')
  write(change(fs.readFileSync(file, 'utf8')))
  return delivered
}
const perfect = ({ call }) => ({ claims: [], criteria: call.options.outputFormat.schema.properties.criteria.items.properties.id.enum.map((id) => ({ id, evidence: 'ok', findings: [], score: 3 })) })
const roles = () => calls.map((c) => c.role)
// The text version, saved beside the page the user opens.
const delivery = (run) => (run.deliveredPath ? fs.readFileSync(run.deliveredPath.replace(/\.html$/, '.md'), 'utf8') : null)

test('only an export without a sign of missing records becomes a report', async () => {
  reviewer = perfect
  writer = editing()
  for (const label of Object.keys(STATUS)) {
    calls = []
    const run = await settled((await engine.startTask(backlogTask(label))).id)
    if (label === 'verified' || label === 'unchecked') {
      assert.deepEqual([run.status, run.reason], ['succeeded', 'passed'])
      assert.match(delivery(run), /\| Outstanding \| 14 \| 84 \|/)
      assert.match(delivery(run), /1842/)
      assert.match(run.deliveredPath, /backlog(-2)?\.html$/)
      assert.match(fs.readFileSync(run.deliveredPath, 'utf8'), /Export to Excel/)
      assert.match(engine.resultText(run, runStore.stepsOf(run.id)), new RegExp(`\\[Open the report\\]\\(/api/runs/${run.id}/report\\)`))
      // Neither model gets the export itself.
      for (const c of calls) assert.ok(!c.prompt.includes('id,asset,work'), c.role)
      assert.match(calls.at(-1).prompt, /useful-order/)
      continue
    }
    assert.deepEqual([run.status, run.reason, run.deliveredPath], ['waiting_human', 'missing_information', null], label)
    assert.deepEqual(roles(), [], label)
    const said = engine.resultText(run, runStore.stepsOf(run.id))
    assert.match(said, /may be missing records/)
    assert.doesNotMatch(said, /84|Last draft/)
    assert.throws(() => decide(run.id, 'accept', '', 'user'), /no draft to accept/)
    decide(run.id, 'revise', 'Use it anyway.', 'user')
    await until('the second hold', () => runStore.stepsOf(run.id).filter((s) => s.result?.kind === 'missing').length === 2)
    await settled(run.id)
    assert.deepEqual(roles(), [], label)
  }
})

for (const [what, from, to] of [
  ['a changed total', '| Overdue | 5 |', '| Overdue | 6 |'],
  ['a swapped order', '**WO 1842**', '**WO 1843**'],
  ['an invented order', '**WO 1842**', '**WO 9999**'],
]) {
  test(`${what} never reaches the user, whoever approves it`, async () => {
    reviewer = perfect
    // Corrupts every draft anew, also after will-bot has put the report back.
    writer = editing((text) => text.replace(from, () => to))
    const { id } = await settled((await engine.startTask(backlogTask('verified'))).id)
    const run = runStore.getRun(id)
    assert.equal(run.status, 'waiting_human')
    assert.ok(!roles().includes('review'))
    assert.throws(() => decide(id, 'accept', '', 'user'), /can't be accepted/)
    assert.equal(engine.releasedDraft(run, runStore.stepsOf(id)), null)
    assert.doesNotMatch(engine.resultText(run, runStore.stepsOf(id)), /Last draft/)
    writer = editing((text) => text.replace(to, () => from))
    decide(id, 'revise', 'Fix it.', 'user')
    const done = await until('the fixed report', () => runStore.getRun(id).status === 'succeeded' && runStore.getRun(id))
    assert.ok(delivery(done).includes(from))
  })
}

test('an export that changes under a task stops it, also when the user accepts', async () => {
  writer = editing()
  reviewer = (step) => {
    const review = perfect(step)
    review.criteria[0] = { ...review.criteria[0], score: 0, findings: [{ quote: '', problem: 'Unclear.', fix: 'Clarify.' }] }
    return review
  }
  const { id } = await settled((await engine.startTask(backlogTask('verified'))).id)
  const [csv] = runStore.getRun(id).brief.sources
  fs.appendFileSync(csv.path, '1,A,B,Mechanical,P1,Ready,,2026-12-01,2026-12-02,1\n')
  assert.throws(() => decide(id, 'accept', '', 'user'), /changed after it was saved/)
  const before = calls.length
  decide(id, 'revise', 'Go on.', 'user')
  const run = await until('the hold', () => runStore.getRun(id).reason === 'missing_information' && runStore.getRun(id))
  assert.equal(calls.length, before)
  assert.equal(run.deliveredPath, null)
  assert.doesNotMatch(engine.resultText(run, runStore.stepsOf(id)), /Last draft/)
})

test('an export that changes during the review is not delivered', async () => {
  writer = editing()
  reviewer = (step) => {
    const [run] = runStore.openRuns()
    fs.appendFileSync(run.brief.sources[0].path, '\n')
    return perfect(step)
  }
  const { id } = await engine.startTask(backlogTask('verified'))
  const run = await until('the end', () => runStore.getRun(id).status === 'failed' && runStore.getRun(id))
  assert.equal(run.deliveredPath, null)
  assert.match(engine.resultText(run, runStore.stepsOf(id)), /changed after it was saved/)
})

test('AMS Reporting can start this report from its own chat, and no other task', async (t) => {
  reviewer = perfect
  writer = editing()
  const { employeeId, sources } = backlogTask('verified')
  const { said } = await assign(employeeId, { playbook: undefined, deliverable: 'backlog.md', sources, report: REQUEST })
  assert.match(said, /started by AMS Reporting with the playbook work-order-backlog\.md/)
  t.after(() => agent.closeSession(employeeId))
  const [run] = runStore.runsOf(employeeId)
  await until('the outcome in its chat', () => chats.some((c) => JSON.stringify(c).includes('Passed every check')))
  assert.equal(runStore.getRun(run.id).status, 'succeeded')
  assert.match((await assign(employeeId, { to: employeeId })).said, /can't assign a task to itself/)
  assert.match((await assign('research', { to: writerBot.id, report: REQUEST })).said, /has no report|has no playbook/)
})

test('the Chief passes a backlog report on instead of asking what it needs', async () => {
  const { employeeId, sources } = backlogTask('verified')
  picked = 'work-order-backlog.md'
  const { said, isError } = await assign('chief', { to: employeeId, playbook: undefined, deliverable: 'backlog.md', sources, report: REQUEST })
  assert.ok(isError)
  assert.match(said, /works in its own chat.*Send it the user's request with message_teammate/)
  assert.equal(runStore.runsOf(employeeId).length, 0)
})

test('a marketing draft is asked for in a message, because a task cannot save it to Google Drive', async () => {
  const marketing = store.createBot('AMS Marketing', 'Writes drafts.', { template: 'ams-marketing' })
  const { said, isError } = await assign('chief', { to: marketing.id, playbook: undefined, deliverable: 'post.md' })
  assert.ok(isError)
  assert.match(said, /AMS Marketing saves its work to a connected account.*message_teammate/)
  assert.equal(runStore.runsOf(marketing.id).length, 0)
})

test('any other JDE report goes to AMS Reporting as a message, because a task has no commands', async () => {
  const { employeeId, sources } = backlogTask('verified')
  const own = { to: employeeId, playbook: undefined, deliverable: 'suppliers.md', sources }
  picked = 'build-a-report.md'
  for (const from of ['chief', writerBot.id]) {
    const { said, isError } = await assign(from, own)
    assert.ok(isError, from)
    assert.match(said, /AMS Reporting works in its own chat.*message_teammate/)
  }
  // Nobody was named, and will-bot works out that it is AMS Reporting's job.
  router = () => ({ reason: 'It reports on JDE.', fits: [employeeId] })
  assert.match((await assign('chief', { ...own, to: undefined })).said, /message_teammate/)
  assert.ok(calls.some((c) => c.role === 'route' && c.prompt.includes('AMS Reporting')))
  assert.equal(runStore.runsOf(employeeId).length, 0)
  assert.deepEqual(roles().filter((r) => r !== 'route'), [])
})

test('the user confirms the rules of a pull once, and only then it can be used', async () => {
  const { backlogTools } = await import('./backlogTools.ts')
  const task = (over = {}) => backlogTask('verified', { report: { ...REQUEST, site: 'Mill 2' }, ...over })
  const { employeeId, sources: [csv, guide] } = task()
  await assert.rejects(engine.startTask(task()), /has not confirmed/)
  const stages = { Ready: 'Ready', Blocked: 'Blocked', 'In progress': 'In progress', Planning: 'Planning', Completed: 'Closed', Cancelled: 'Closed' }
  const rules = {
    pull: REQUEST.pull, environment: REQUEST.environment, site: 'Mill 2', dates: 'YYYY-MM-DD', only: [], crewOptional: false,
    columns: { id: 'id', asset: 'asset', work: 'work', crew: 'crew', priority: 'priority', stage: 'stage', blocker: 'blocker', opened: 'opened', due: 'due', hours: 'remaining_hours' },
    statuses: Object.entries(stages).map(([code, stage]) => ({ code, meaning: code, stage })), priorities: ['P1', 'P2', 'P3'].map((code) => ({ code, meaning: code })),
  }
  const cards = []
  let answer = 'deny'
  const propose = (over = {}) => {
    const [[, , , run]] = backlogTools(store.getBot(employeeId), async (card) => (cards.push(card), { behavior: answer, message: 'The user denied this action.' }))
    return run({ csv, guide, rules: { ...rules, ...over }, sources: ['Work order manual, section 3'], assumed: ['Planning is not in the manual.'] }, {})
  }
  // What doesn't fit never reaches the user.
  assert.equal((await propose({ statuses: rules.statuses.slice(1) })).isError, true)
  assert.equal(cards.length, 0)
  assert.equal((await propose()).isError, true)
  assert.match(cards[0].body, /^NOT IN THE DOCUMENTATION[^]*Planning is not in the manual[^]*Work order manual, section 3$/)
  assert.equal(cards[0].review, true)
  await assert.rejects(engine.startTask(task()), /has not confirmed/)

  answer = 'allow'
  assert.match((await propose()).content[0].text, /Saved as confirmed-/)
  reviewer = perfect
  writer = editing()
  const run = await settled((await engine.startTask(task())).id)
  assert.deepEqual([run.status, run.reason], ['succeeded', 'passed'])
  assert.match(delivery(run), /\| Outstanding \| 14 \| 84 \|/)
  // The same rules again change nothing. Other rules end what was made with the old ones.
  const before = store.readBacklogRules()
  await propose()
  assert.deepEqual(store.readBacklogRules(), before)
  assert.equal(engine.releasedDraft(runStore.getRun(run.id), runStore.stepsOf(run.id)) === null, false)
  await propose({ crewOptional: true })
  assert.equal(store.readBacklogRules().length, 1)
  assert.equal(engine.releasedDraft(runStore.getRun(run.id), runStore.stepsOf(run.id)), null)
})

test('only an employee with the backlog report can propose its rules', async () => {
  const { backlogTools } = await import('./backlogTools.ts')
  assert.deepEqual(backlogTools(writerBot, async () => ({ behavior: 'allow' })), [])
})

test('a backlog task that leaves something out is refused', async () => {
  const start = (over) => engine.startTask(backlogTask('partial', over))
  await assert.rejects(start({ report: undefined, playbook: 'work-order-backlog.md' }), /works in its own chat/)
  await assert.rejects(start({ report: { ...REQUEST, cutoff: '2026-02-30' } }), /real date/)
  await assert.rejects(start({ deliverable: 'backlog.txt' }), /\.md/)
})

test('a saved test of a backlog report is held to the export too', async () => {
  reviewer = perfect
  writer = editing()
  const { id, employeeId } = await settled((await engine.startTask(backlogTask('verified'))).id)
  store.updateEvals(employeeId, (f) => ({ ...f, tests: [{ id: 't', input: 'Backlog', expectPlaybook: 'work-order-backlog.md', lookFor: '', createdAt: '', runId: id }] }))
  await runEvals(employeeId)
  writer = editing((text) => text.replace('| Overdue | 5 |', '| Overdue | 6 |'))
  await runEvals(employeeId)
  assert.deepEqual(store.readEvals(employeeId).runs.map((r) => r.results[0].pass), [false, true])
})
