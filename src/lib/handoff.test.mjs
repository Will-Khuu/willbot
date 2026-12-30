import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, beforeEach, test } from 'node:test'

const originalCwd = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-handoff-'))
const sourceDir = new URL('.', import.meta.url).href
const stubs = {
  '@anthropic-ai/claude-agent-sdk': `
    export const query = (args) => globalThis.__handoffSdk(args)
    export const resolveSettings = async () => ({ effective: {}, sources: [] })
    export const filterEscalatingDefaultMode = () => ({})
    export const createSdkMcpServer = (server) => server
    export const tool = (...args) => args
  `,
  './env': 'export const billingOverride = async () => null; export const sdkEnv = () => ({})',
  './notify': 'export const notify = async () => {}',
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const { AsyncQueue, rt } = await import('./runtime.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const { closeRunStore } = await import('./runStore.ts')
process.chdir(originalCwd)
hooks.deregister()
after(async () => {
  await agent.closeSession(BOT)
  closeRunStore()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const BOT = 'research'
const HANDOFF = '## Request\nCompare the three pumps.\n\n## Left to do\nPrice pump C.'
let sessions = []
let handoffs = []
// How big the conversation is after each reply, and how a handoff is answered.
let tokens = 1_000
let onHandoff
// Stands in for Claude Code: answers each message, and answers a request for a handoff once.
globalThis.__handoffSdk = ({ prompt, options }) => {
  if (options.forkSession) {
    const call = { prompt, options }
    handoffs.push(call)
    return {
      close() {},
      async *[Symbol.asyncIterator]() {
        const result = await onHandoff(options)
        yield { type: 'result', session_id: 'fork', parent_tool_use_id: null, num_turns: 1, ...result }
      },
    }
  }
  const events = new AsyncQueue()
  const session = { options, id: options.resume ?? `session-${sessions.length + 1}`, prompts: [], closed: false }
  sessions.push(session)
  void (async () => {
    for await (const { message } of prompt) {
      session.prompts.push(message.content)
      const base = { session_id: session.id, parent_tool_use_id: null }
      events.push({ ...base, type: 'assistant', message: { model: 'claude-opus-5-6', usage: { input_tokens: tokens }, content: [{ type: 'text', text: 'Done.' }] } })
      events.push({ ...base, type: 'result', subtype: 'success', is_error: false, num_turns: 1, modelUsage: { 'claude-opus-5-6': { contextWindow: 1_000_000 } } })
      events.push({ ...base, type: 'system', subtype: 'session_state_changed', state: 'idle' })
    }
  })()
  return {
    initializationResult: async () => ({}),
    mcpServerStatus: async () => [{ scope: 'claudeai', status: 'connected' }],
    setPermissionMode: async () => {},
    setModel: async () => {},
    applyFlagSettings: async () => {},
    interrupt: async () => ({ still_queued: [] }),
    close: () => {
      session.closed = true
      events.close()
    },
    [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
  }
}

async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    if (check()) return
    await pause(5)
  }
  assert.fail(`Timed out waiting until ${what}`)
}
const answered = { subtype: 'success', is_error: false, result: HANDOFF }
const send = (text) => agent.sendMessage(store.getBot(BOT), text, [], null)
const quiet = () => until(() => !rt.sending.has(BOT) && (!rt.sessions.has(BOT) || rt.sessions.get(BOT).state.phase === 'idle'), 'the employee is done')
const dir = () => path.join(store.getBot(BOT).folder, '.will-bot', 'handoffs')
const files = () => (fs.existsSync(dir()) ? fs.readdirSync(dir()) : [])

beforeEach(async () => {
  await agent.closeSession(BOT)
  await quiet()
  store.newChat?.(BOT)
  store.setSessionId(BOT, null)
  store.updateBot(BOT, { router: false, paused: false })
  fs.rmSync(dir(), { recursive: true, force: true })
  sessions = []
  handoffs = []
  tokens = 1_000
  onHandoff = async () => answered
})

test('a long conversation hands its work to the next one', async () => {
  tokens = 250_001
  send('Compare the pumps')
  await until(() => handoffs.length === 1, 'a handoff was asked for')
  await quiet()
  // Asked of a copy of the old conversation, which can't change it or act.
  assert.equal(handoffs[0].options.resume, 'session-1')
  assert.equal(handoffs[0].options.persistSession, false)
  const verdict = await handoffs[0].options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'Bash' })
  assert.equal(verdict.hookSpecificOutput.permissionDecision, 'deny')
  // The user can read it, and the chat says where it is.
  assert.equal(files().length, 1)
  const file = path.join(dir(), files()[0])
  assert.equal(fs.readFileSync(file, 'utf8').trim(), HANDOFF)
  assert.ok(store.readChat(BOT).items.some((i) => i.kind === 'activity' && i.notice && i.detail?.input === file))

  tokens = 1_000
  send('Now price pump C')
  await until(() => sessions.length === 2 && sessions[1].prompts.length === 1, 'the next message arrived')
  await quiet()
  assert.equal(sessions[1].options.resume, undefined)
  assert.ok(sessions[1].prompts[0].includes(HANDOFF))
  assert.ok(sessions[1].prompts[0].includes(file))
  assert.ok(sessions[1].prompts[0].endsWith('Now price pump C'))

  // Only the first message carries it.
  send('Thanks')
  await until(() => sessions.at(-1).prompts.at(-1) === 'Thanks', 'a plain message arrived')
  await quiet()
  assert.equal(handoffs.length, 1)
})

test('a message sent while the handoff is written waits for it', async () => {
  tokens = 250_001
  let finish
  onHandoff = () => new Promise((resolve) => (finish = () => resolve(answered)))
  send('Compare the pumps')
  await until(() => finish, 'the handoff started')
  assert.ok(rt.sending.has(BOT), 'the employee shows as working')
  tokens = 1_000
  send('Now price pump C')
  await pause(40)
  assert.equal(sessions.length, 1)
  finish()
  await until(() => sessions.length === 2 && sessions[1].prompts.length === 1, 'the message arrived')
  assert.ok(sessions[1].prompts[0].includes(HANDOFF))
  await quiet()
})

test('without a usable handoff the next message still starts fresh', async () => {
  const failures = [
    async () => ({ subtype: 'error_max_turns', is_error: true, errors: [] }),
    async () => ({ subtype: 'success', is_error: false, result: '  ' }),
    async () => { throw new Error('offline') },
  ]
  for (const failure of failures) {
    sessions = []
    handoffs = []
    onHandoff = failure
    tokens = 250_001
    send('Compare the pumps')
    await until(() => handoffs.length === 1, 'a handoff was asked for')
    await quiet()
    assert.deepEqual(files(), [])
    tokens = 1_000
    send('Go on')
    await until(() => sessions.length === 2 && sessions[1].prompts.length === 1, 'the message arrived')
    assert.match(sessions[1].prompts[0], /This is a new conversation[\s\S]*Go on$/)
    await quiet()
    await agent.closeSession(BOT)
    store.setSessionId(BOT, null)
  }
})

test('Stop ends the wait for a handoff', async () => {
  tokens = 250_001
  onHandoff = (options) => new Promise((_, reject) => options.abortController.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  send('Compare the pumps')
  await until(() => handoffs.length === 1, 'the handoff started')
  assert.equal(await agent.stopBot(BOT), true)
  await quiet()
  assert.deepEqual(files(), [])
})

test('a short conversation goes on as it was', async () => {
  tokens = 249_999
  send('One')
  await until(() => sessions[0]?.prompts.length === 1, 'the first message arrived')
  await quiet()
  send('Two')
  await until(() => sessions[0].prompts.length === 2, 'the second message arrived')
  await quiet()
  assert.equal(sessions.length, 1)
  assert.equal(handoffs.length, 0)
})

test('a handoff the user deleted is not missed', async () => {
  tokens = 250_001
  send('Compare the pumps')
  await until(() => files().length === 1, 'the handoff was saved')
  await quiet()
  fs.rmSync(dir(), { recursive: true })
  tokens = 1_000
  send('Go on')
  await until(() => sessions.length === 2 && sessions[1].prompts.length === 1, 'the message arrived')
  assert.match(sessions[1].prompts[0], /This is a new conversation/)
  await quiet()
})
