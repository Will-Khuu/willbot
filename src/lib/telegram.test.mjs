import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { after, afterEach, beforeEach, test } from 'node:test'
import {
  emptyTelegramConfig,
  encodeCallback,
  TELEGRAM_BAD_TOKEN,
  TELEGRAM_FAILED,
  TELEGRAM_UNREACHABLE,
} from './telegramCore.ts'

const originalCwd = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-telegram-'))
const dataDir = path.join(tmp, 'data')
const configFile = path.join(dataDir, 'telegram.json')
const sourceDir = new URL('.', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@anthropic-ai/claude-agent-sdk') {
      const source = `
        export const query = (args) => globalThis.__phoneSdk.query(args)
        export const resolveSettings = async () => ({ effective: {}, sources: [] })
        export const filterEscalatingDefaultMode = () => ({})
        export const createSdkMcpServer = (server) => server
        export const tool = (...args) => args
      `
      return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
    }
    if (specifier === './env' && context.parentURL?.endsWith('/agent.ts')) {
      const source = 'export const billingOverride = async () => null; export const sdkEnv = () => ({})'
      return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
    }
    if (specifier === './macNotify' && context.parentURL?.endsWith('/agent.ts')) {
      return { url: 'data:text/javascript,export const notifyMac = async () => {}', shortCircuit: true }
    }
    const local = context.parentURL?.startsWith(sourceDir)
      && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(tmp)
const { awaitDecision, decisionTimeoutMs, isDecisionPending, rt, AsyncQueue } = await import('./runtime.ts')
const {
  closeCard,
  configureTelegram,
  ensureTelegram,
  presence,
  sendApprovalCard,
  sendPhoneMessage,
  sendQuestionCard,
  telegramSettings,
} = await import('./telegram.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
process.chdir(originalCwd)
hooks.deregister()

const token = '123456:private-test-token'
const config = () => ({ ...emptyTelegramConfig(), token, chatId: 42 })
const action = { action: 'Run this', detail: 'Description', body: 'Private body' }
const questions = [{
  question: 'Which features?',
  header: 'Features',
  options: [{ label: 'Dark mode', description: '' }, { label: 'Export', description: '' }],
  multiSelect: true,
}]
const controllers = []
const pendingPolls = []
const sdkSessions = []
globalThis.__phoneSdk = {
  query({ prompt }) {
    const events = new AsyncQueue()
    const session = {
      messages: [],
      emit: (event) => events.push({ session_id: 'test-session', parent_tool_use_id: null, ...event }),
      end: () => events.close(),
      initializationResult: async () => ({}),
      mcpServerStatus: async () => [{ scope: 'claudeai', status: 'connected' }],
      setPermissionMode: async () => {},
      setModel: async () => {},
      applyFlagSettings: async () => {},
      interrupt: async () => ({ still_queued: [] }),
      close: () => {},
      [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
    }
    void (async () => {
      for await (const message of prompt) session.messages.push(message)
    })()
    sdkSessions.push(session)
    return session
  },
}

function writeConfig(value) {
  fs.writeFileSync(configFile, JSON.stringify(value))
}

function readConfig() {
  return JSON.parse(fs.readFileSync(configFile, 'utf8'))
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 3000; attempt++) {
    if (predicate()) return
    await pause(1)
  }
  assert.fail('Timed out waiting for Telegram work')
}

function decision(kind, items = questions) {
  const controller = new AbortController()
  controllers.push(controller)
  const init = { kind, botId: 'builder', ownerId: 'builder' }
  if (kind === 'question') init.questions = items
  return awaitDecision(init, controller.signal)
}

function callback(updateId, id, data, messageId = 1, chatId = 42, fromId = chatId) {
  return {
    update_id: updateId,
    callback_query: {
      id: `callback-${updateId}`,
      from: { id: fromId },
      data: encodeCallback({ decisionId: id, ...data }),
      message: { message_id: messageId, chat: { id: chatId, type: 'private' } },
    },
  }
}

function network(t, handle = () => undefined) {
  const calls = []
  let messageId = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const method = url.split('/').at(-1)
    const body = JSON.parse(init.body)
    calls.push({ url, method, body })
    let result
    if (method === 'getUpdates') {
      result = await new Promise((resolve) => pendingPolls.push({ body, resolve }))
    } else {
      result = await handle(method, body)
      if (result === undefined) {
        if (method === 'getMe') result = { id: 1, is_bot: true }
        else if (method === 'sendMessage') result = { message_id: ++messageId }
        else result = {}
      }
    }
    return Response.json({ ok: true, result })
  })
  return calls
}

async function deliver(updates) {
  ensureTelegram()
  await waitFor(() => pendingPolls.length > 0)
  pendingPolls.shift().resolve(updates)
  await waitFor(() => pendingPolls.length > 0)
}

beforeEach(() => {
  fs.mkdirSync(dataDir, { recursive: true })
  // Most tests are about what happens once a card goes out, so the user starts away.
  presence.isAway = async () => true
  presence.recheckMs = 1
})

afterEach(async () => {
  for (const botId of rt.sessions.keys()) await agent.closeSession(botId)
  for (const session of sdkSessions.splice(0)) session.end()
  await Promise.all(rt.sendTail.values())
  rt.phoneReplies.clear()
  fs.rmSync(configFile, { force: true })
  for (const controller of controllers.splice(0)) controller.abort()
  for (const poll of pendingPolls.splice(0)) poll.resolve([])
  await waitFor(() => !rt.telegram?.running)
  clearTimeout(rt.telegram?.timer)
  rt.telegram = undefined
  fs.rmSync(dataDir, { recursive: true, force: true })
})

after(() => fs.rmSync(tmp, { recursive: true, force: true }))

test('missing settings are empty and corrupt settings can be forgotten without network', async (t) => {
  const calls = network(t)
  const empty = {
    tokenSet: false,
    paired: false,
    detail: false,
    cards: 'away',
    pairing: null,
    locked: false,
    unreadable: false,
  }
  assert.deepEqual(telegramSettings(), empty)
  for (const contents of ['{broken', JSON.stringify({ token: 'invalid shape' })]) {
    fs.writeFileSync(configFile, contents)
    assert.deepEqual(telegramSettings(), { ...empty, unreadable: true })
    assert.deepEqual(await configureTelegram({ action: 'forget' }), empty)
    assert.deepEqual(readConfig(), emptyTelegramConfig())
    assert.equal(fs.statSync(configFile).mode & 0o777, 0o600)
  }
  assert.equal(calls.length, 0)
})

test('only the scheduler lock holder sends cards or polls', async (t) => {
  const calls = network(t)
  writeConfig(config())
  fs.writeFileSync(path.join(dataDir, 'scheduler.lock'), `${process.ppid}\n`)
  const approval = decision('approval')
  const question = decision('question')
  await sendApprovalCard(approval.id, 'Ada', action)
  await sendQuestionCard(question.id, 'Ada', questions)
  ensureTelegram()
  await waitFor(() => !rt.telegram.running)
  assert.equal(calls.length, 0)
  assert.equal(isDecisionPending(approval.id), true)
  assert.equal(isDecisionPending(question.id), true)
})

test('a detail change leaves unreadable settings untouched', async (t) => {
  const calls = network(t)
  const contents = '{broken'
  fs.writeFileSync(configFile, contents)
  await assert.rejects(configureTelegram({ action: 'detail', on: true }), {
    message: 'Telegram settings are unreadable. Press Forget to reset.',
  })
  assert.equal(fs.readFileSync(configFile, 'utf8'), contents)
  assert.equal(telegramSettings().unreadable, true)
  assert.equal(calls.length, 0)
})

test('token validation reports whether Telegram was reachable and accepted the token', async (t) => {
  const failures = [
    {
      name: 'network failure',
      expected: TELEGRAM_UNREACHABLE,
      fetch: async () => { throw new Error('offline') },
    },
    {
      name: '401 response',
      expected: TELEGRAM_BAD_TOKEN,
      fetch: async () => Response.json({ ok: false }, { status: 401 }),
    },
    {
      name: '404 response',
      expected: TELEGRAM_BAD_TOKEN,
      fetch: async () => Response.json({ ok: false }, { status: 404 }),
    },
    {
      name: 'unsuccessful Telegram envelope',
      expected: TELEGRAM_FAILED,
      fetch: async () => Response.json({ ok: false, result: {} }),
    },
    {
      name: 'invalid result schema',
      expected: TELEGRAM_FAILED,
      fetch: async () => Response.json({ ok: true, result: { id: 'not a number', is_bot: true } }),
    },
  ]

  for (const failure of failures) {
    await t.test(failure.name, async (t) => {
      t.mock.method(globalThis, 'fetch', failure.fetch)
      await assert.rejects(configureTelegram({ action: 'token', token }), { message: failure.expected })
    })
  }
})

test('a failed token change leaves generation unchanged and a pending card open', async (t) => {
  let finishSend
  const calls = network(t, (method) => {
    if (method === 'getMe') throw new Error('Validation failed')
    if (method === 'sendMessage') return new Promise((resolve) => { finishSend = resolve })
  })
  writeConfig(config())
  const approval = decision('approval')
  const sending = sendApprovalCard(approval.id, 'Ada', action)
  await waitFor(() => finishSend)
  const before = rt.telegram.generation
  await assert.rejects(configureTelegram({ action: 'token', token: '654321:replacement-test-token' }), {
    message: TELEGRAM_UNREACHABLE,
  })
  assert.equal(rt.telegram.generation, before)
  assert.deepEqual(readConfig(), config())
  finishSend({ message_id: 1 })
  await sending
  assert.equal(calls.some((call) => call.method === 'editMessageText'), false)
  assert.equal(isDecisionPending(approval.id), true)
  await deliver([callback(10, approval.id, { kind: 'approval', allow: true })])
  assert.equal(await approval.outcome, 'allowed')
})

test('saving a token wakes an idle poller and repeated wakes do not overlap polls', async (t) => {
  const calls = network(t)
  ensureTelegram()
  await waitFor(() => rt.telegram.timer !== null)
  await configureTelegram({ action: 'token', token })
  await waitFor(() => pendingPolls.length === 1)
  ensureTelegram({ wake: true })
  ensureTelegram({ wake: true })
  assert.equal(calls.filter((call) => call.method === 'getUpdates').length, 1)
  assert.equal(pendingPolls[0].body.offset, 0)
})

test('approval taps require the paired sender and the original message', async (t) => {
  const calls = network(t)
  writeConfig(config())
  const approval = decision('approval')
  await sendApprovalCard(approval.id, 'Ada', action)
  const allow = { kind: 'approval', allow: true }
  await deliver([
    callback(10, approval.id, allow, 1, 99),
    callback(11, approval.id, allow, 1, 42, 99),
    callback(12, approval.id, allow, 999),
  ])
  assert.equal(isDecisionPending(approval.id), true)
  assert.deepEqual(calls.filter((call) => call.method === 'answerCallbackQuery').map((call) => call.body.text), [
    'Not paired', 'Not paired', 'Invalid button',
  ])
  await configureTelegram({ action: 'detail', on: true })
  await deliver([callback(13, approval.id, allow)])
  assert.equal(await approval.outcome, 'allowed')
  assert.equal(readConfig().offset, 14)
  await closeCard(approval.id, 'Approved')
  const edit = calls.find((call) => call.method === 'editMessageText')
  assert.match(edit.body.text, /Approved$/)
  assert.deepEqual(edit.body.reply_markup.inline_keyboard, [])
})

test('question taps validate the mode and option, then toggle and submit selected labels', async (t) => {
  const calls = network(t)
  writeConfig(config())
  const question = decision('question')
  await sendQuestionCard(question.id, 'Ada', questions)
  await deliver([
    callback(10, question.id, { kind: 'single', questionIndex: 0, optionIndex: 0 }),
    callback(11, question.id, { kind: 'toggle', questionIndex: 1, optionIndex: 0 }),
    callback(12, question.id, { kind: 'toggle', questionIndex: 0, optionIndex: 8 }),
    callback(13, question.id, { kind: 'done', questionIndex: 0 }),
  ])
  assert.equal(isDecisionPending(question.id), true)
  const replies = calls.filter((call) => call.method === 'answerCallbackQuery').map((call) => call.body.text)
  assert.deepEqual(replies, ['Invalid button', 'Invalid button', 'Invalid button', 'Pick at least one'])
  await deliver([
    callback(14, question.id, { kind: 'toggle', questionIndex: 0, optionIndex: 1 }),
    callback(15, question.id, { kind: 'toggle', questionIndex: 0, optionIndex: 0 }),
    callback(16, question.id, { kind: 'done', questionIndex: 0 }),
  ])
  assert.deepEqual(await question.outcome, { answers: { 'Which features?': 'Dark mode, Export' } })
  assert.equal(readConfig().offset, 17)
})

test('a settings change mid-batch saves handled offsets and leaves later updates for the next poll', async (t) => {
  const calls = network(t, async (method, body) => {
    if (method === 'answerCallbackQuery' && body.callback_query_id === 'callback-10') {
      await configureTelegram({ action: 'unpair' })
    }
  })
  writeConfig(config())
  const approval = decision('approval')
  await sendApprovalCard(approval.id, 'Ada', action)
  await deliver([
    callback(10, approval.id, { kind: 'approval', allow: true }),
    callback(11, approval.id, { kind: 'approval', allow: false }),
  ])
  assert.equal(await approval.outcome, 'allowed')
  assert.equal(readConfig().chatId, null)
  assert.equal(readConfig().offset, 11)
  assert.equal(pendingPolls[0].body.offset, 11)
  assert.equal(calls.filter((call) => call.method === 'answerCallbackQuery').length, 1)
})

test('offsets from an old bot are never written to a replacement token', async (t) => {
  const replacement = '654321:replacement-test-token'
  const calls = network(t, async (method, body) => {
    if (method === 'answerCallbackQuery' && body.callback_query_id === 'callback-10') {
      await configureTelegram({ action: 'token', token: replacement })
    }
  })
  writeConfig(config())
  const approval = decision('approval')
  await sendApprovalCard(approval.id, 'Ada', action)
  await deliver([
    callback(10, approval.id, { kind: 'approval', allow: true }),
    callback(11, approval.id, { kind: 'approval', allow: false }),
  ])
  assert.equal(readConfig().token, replacement)
  assert.equal(readConfig().offset, 0)
  assert.equal(pendingPolls[0].body.offset, 0)
  const polls = calls.filter((call) => call.method === 'getUpdates')
  assert.ok(polls.at(-1).url.includes(replacement))
})

test('a settings change during the final update still saves its offset', async (t) => {
  network(t, async (method) => {
    if (method === 'answerCallbackQuery') await configureTelegram({ action: 'unpair' })
  })
  writeConfig(config())
  const approval = decision('approval')
  await sendApprovalCard(approval.id, 'Ada', action)
  await deliver([callback(10, approval.id, { kind: 'approval', allow: true })])
  assert.equal(await approval.outcome, 'allowed')
  assert.equal(readConfig().chatId, null)
  assert.equal(readConfig().offset, 11)
  assert.equal(pendingPolls[0].body.offset, 11)
})

test('an in-flight send loses its buttons when pairing changes', async (t) => {
  let finishSend
  const calls = network(t, (method) => {
    if (method === 'sendMessage') return new Promise((resolve) => { finishSend = resolve })
  })
  writeConfig(config())
  const approval = decision('approval')
  const sending = sendApprovalCard(approval.id, 'Ada', action)
  await waitFor(() => finishSend)
  await configureTelegram({ action: 'unpair' })
  finishSend({ message_id: 1 })
  await sending
  const edit = calls.find((call) => call.method === 'editMessageText')
  assert.match(edit.body.text, /Closed$/)
  assert.deepEqual(edit.body.reply_markup.inline_keyboard, [])
  assert.equal(isDecisionPending(approval.id), true)
})

test('failed updates are logged without the token and their offsets advance', async (t) => {
  network(t, (method) => {
    if (method === 'sendMessage') throw new Error(`Fetch failed for bot${token}/sendMessage`)
  })
  const log = t.mock.method(console, 'error', () => {})
  writeConfig({ ...config(), chatId: null })
  await deliver([{
    update_id: 10,
    message: { message_id: 1, chat: { id: 42, type: 'private' }, text: 'pair 123456' },
  }])
  assert.equal(log.mock.callCount(), 1)
  assert.equal(log.mock.calls[0].arguments[0], 'will-bot: telegram update failed')
  assert.equal(JSON.stringify(log.mock.calls[0].arguments).includes(token), false)
  assert.equal(readConfig().offset, 11)
  assert.equal(pendingPolls[0].body.offset, 11)
})

test('a card waits while the user is at the Mac and goes out once they leave', async (t) => {
  const calls = network(t)
  writeConfig(config())
  let away = false
  presence.isAway = async () => away
  const approval = decision('approval')
  const sending = sendApprovalCard(approval.id, 'Ada', action)
  await pause(20)
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 0)
  away = true
  await sending
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1)
})

test('a card answered at the Mac never goes to the phone', async (t) => {
  const calls = network(t)
  writeConfig(config())
  presence.isAway = async () => false
  const approval = decision('approval')
  const sending = sendQuestionCard(approval.id, 'Ada', questions)
  await pause(5)
  for (const controller of controllers.splice(0)) controller.abort()
  await sending
  assert.equal(calls.length, 0)
})

test('with "always" a card goes out while the user is at the Mac', async (t) => {
  const calls = network(t)
  writeConfig({ ...config(), cards: 'always' })
  presence.isAway = async () => false
  const approval = decision('approval')
  await sendApprovalCard(approval.id, 'Ada', action)
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1)
})

test('the card setting is saved, and refused on unreadable settings', async (t) => {
  network(t)
  writeConfig(config())
  assert.equal((await configureTelegram({ action: 'cards', mode: 'always' })).cards, 'always')
  assert.equal(readConfig().cards, 'always')
  fs.writeFileSync(configFile, '{broken')
  await assert.rejects(configureTelegram({ action: 'cards', mode: 'away' }), {
    message: 'Telegram settings are unreadable. Press Forget to reset.',
  })
  assert.equal(fs.readFileSync(configFile, 'utf8'), '{broken')
})

test('an employee message goes to the paired chat with its name, and fails when unpaired', async (t) => {
  const calls = network(t)
  await assert.rejects(sendPhoneMessage('Ada', 'Report is ready.'), { message: 'No phone is connected to will-bot.' })
  writeConfig(config())
  presence.isAway = async () => false
  await sendPhoneMessage('Ada', 'Report is ready.')
  assert.deepEqual(calls.map((c) => [c.method, c.body.chat_id, c.body.text]), [['sendMessage', 42, 'Ada: Report is ready.']])
})

test('a new bot token keeps the card and detail settings', async (t) => {
  network(t)
  writeConfig({ ...config(), cards: 'always', detail: true })
  await configureTelegram({ action: 'token', token: '654321:replacement-test-token' })
  const saved = readConfig()
  assert.equal(saved.token, '654321:replacement-test-token')
  assert.equal(saved.cards, 'always')
  assert.equal(saved.detail, true)
})

test('a card stops waiting when the phone is unpaired', async (t) => {
  const calls = network(t)
  writeConfig(config())
  presence.isAway = async () => false
  const approval = decision('approval')
  const sending = sendApprovalCard(approval.id, 'Ada', action)
  await pause(5)
  await configureTelegram({ action: 'unpair' })
  await sending
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 0)
  assert.equal(isDecisionPending(approval.id), true)
})

test('a waiting card is dropped when the phone is paired again to another chat', async (t) => {
  const calls = network(t)
  writeConfig(config())
  let away = false
  presence.isAway = async () => away
  const approval = decision('approval')
  const sending = sendApprovalCard(approval.id, 'Ada', action)
  await pause(5)
  await configureTelegram({ action: 'unpair' })
  writeConfig({ ...config(), chatId: 99 })
  away = true
  await sending
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 0)
  assert.equal(isDecisionPending(approval.id), true)
})

function phoneText(text, chatId = 42, updateId = 100) {
  return { update_id: updateId, message: { message_id: updateId, chat: { id: chatId, type: 'private' },
    ...(text === undefined ? {} : { text }) } }
}

function finish(session, text) {
  if (text !== null) session.emit({ type: 'assistant', uuid: crypto.randomUUID(),
    message: { content: [{ type: 'text', text }] } })
  session.emit({ type: 'result', subtype: 'success', is_error: false, result: text ?? '' })
  session.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
}

const sentTexts = (calls) => calls.filter((call) => call.method === 'sendMessage').map((call) => call.body.text)

async function startPhone(t) {
  const calls = network(t)
  writeConfig(config())
  await deliver([phoneText('hello')])
  await waitFor(() => sdkSessions[0]?.messages.length === 1)
  return { calls, session: sdkSessions[0] }
}

test('phone text reaches its selected employee and returns raw markdown and code', async (t) => {
  const calls = network(t)
  const employee = store.listBots().find((bot) => bot.builtin !== 'chief')
  writeConfig({ ...config(), target: employee.id })
  await deliver([phoneText('hello')])
  await waitFor(() => sdkSessions[0]?.messages.length === 1)
  assert.equal(rt.sessions.has(employee.id), true)
  assert.equal(sdkSessions[0].messages[0].message.content, 'hello')
  const reply = '[link](https://example.com)\n\n```js\nconst x = 1\nconsole.log(x)\n```'
  finish(sdkSessions[0], reply)
  await waitFor(() => sentTexts(calls).length === 1)
  assert.deepEqual(sentTexts(calls), [`${employee.name}: ${reply}`])
})

test('phone commands save the target, ignore other chats and blanks, and refuse photos and paused employees', async (t) => {
  const calls = network(t)
  writeConfig(config())
  const employee = store.listBots().find((bot) => bot.builtin !== 'chief')
  await deliver([phoneText('ignored', 99, 1), phoneText('  ', 42, 2), phoneText(undefined, 42, 3)])
  assert.deepEqual(sentTexts(calls), ['Only text messages work from the phone for now.'])
  await deliver([phoneText(`/to ${employee.name.toLowerCase()}`, 42, 4)])
  assert.equal(readConfig().target, employee.id)
  store.updateBot(employee.id, { paused: true })
  await deliver([phoneText('work', 42, 5), phoneText('/who', 42, 6), phoneText('/help', 42, 7)])
  assert.ok(sentTexts(calls).includes(`${employee.name} is paused. Hand control back first.`))
  assert.ok(sentTexts(calls).some((text) => text.includes(`${employee.name} (paused)`)))
  assert.ok(sentTexts(calls).some((text) => text.includes('/to <name> switches employee.')))
  assert.equal(sdkSessions.length, 0)
  assert.equal(readConfig().offset, 8)
})

for (const routine of [false, true]) {
  test(`phone text waits behind a ${routine ? 'routine' : 'Mac'} turn and never sends its answer`, async (t) => {
    const calls = network(t)
    writeConfig(config())
    const bot = store.getBot('chief')
    if (routine) agent.sendMessage(bot, 'routine', [], null, { fresh: true })
    else await agent.sendUserMessage(bot, 'Mac', [], null, undefined)
    await waitFor(() => sdkSessions[0]?.messages.length === 1)
    const first = sdkSessions[0]
    await deliver([phoneText('phone')])
    await waitFor(() => sentTexts(calls).length === 1)
    assert.match(sentTexts(calls)[0], /is busy/)
    assert.equal(rt.phoneReplies.size, 0)
    finish(first, 'PRIVATE MAC OR ROUTINE ANSWER')
    await waitFor(() => routine ? sdkSessions.length === 2 : first.messages.length === 2)
    const phoneSession = routine ? sdkSessions[1] : first
    await waitFor(() => phoneSession.messages.length > 0)
    assert.equal(sentTexts(calls).length, 1)
    finish(phoneSession, 'phone answer')
    await waitFor(() => sentTexts(calls).length === 2)
    assert.deepEqual(sentTexts(calls).slice(1), ['Chief of Staff: phone answer'])
  })
}

test('a Mac message before the phone result suppresses the phone reply', async (t) => {
  const { calls, session } = await startPhone(t)
  await agent.sendUserMessage(store.getBot('chief'), 'back on Mac', [], null, undefined)
  await waitFor(() => session.messages.length === 2)
  finish(session, 'answer stays here')
  await pause(5)
  assert.deepEqual(sentTexts(calls), [])
})

test('re-pairing another chat during a phone turn sends to neither chat', async (t) => {
  const { calls, session } = await startPhone(t)
  await configureTelegram({ action: 'unpair' })
  writeConfig({ ...config(), chatId: 99 })
  finish(session, 'private answer')
  await pause(5)
  assert.deepEqual(sentTexts(calls), [])
  assert.equal(rt.phoneReplies.size, 0)
})

test('an old session ending leaves the new session phone entry intact', async (t) => {
  const { session } = await startPhone(t)
  await agent.closeSession('chief')
  await agent.sendUserMessage(store.getBot('chief'), 'new phone text', [], null, undefined,
    { phone: { token, chatId: 42 } })
  await waitFor(() => sdkSessions[1]?.messages.length === 1)
  const entry = rt.phoneReplies.get('chief')
  session.end()
  await pause(5)
  assert.equal(rt.phoneReplies.get('chief'), entry)
})

test('decision timeout is four hours paired and ten minutes unpaired', () => {
  writeConfig(config())
  assert.equal(decisionTimeoutMs(), 4 * 60 * 60 * 1000)
  writeConfig({ ...config(), chatId: null })
  assert.equal(decisionTimeoutMs(), 10 * 60 * 1000)
})

test('a phone turn with no written reply does not repeat the preceding Mac answer', async (t) => {
  const calls = network(t)
  writeConfig(config())
  await agent.sendUserMessage(store.getBot('chief'), 'Mac question', [], null, undefined)
  await waitFor(() => sdkSessions[0]?.messages.length === 1)
  await deliver([phoneText('phone question')])
  await waitFor(() => sentTexts(calls).length === 1)
  finish(sdkSessions[0], 'Mac answer')
  await waitFor(() => sdkSessions[0].messages.length === 2)
  finish(sdkSessions[0], null)
  await waitFor(() => sentTexts(calls).length === 2)
  assert.equal(sentTexts(calls)[1], 'Chief of Staff: Chief of Staff finished without a written reply.')
})

test('a failed phone turn reports the error and clears its entry', async (t) => {
  const { calls, session } = await startPhone(t)
  session.emit({ type: 'result', subtype: 'error_during_execution', is_error: true,
    num_turns: 1, errors: ['The process failed.'] })
  await waitFor(() => sentTexts(calls).length === 1)
  assert.equal(sentTexts(calls)[0], 'Chief of Staff: Chief of Staff stopped with an error: The process failed.')
  assert.equal(rt.phoneReplies.size, 0)
})

for (const action of ['stop', 'expire']) {
  test(`${action} drops a pending phone reply without sending`, async (t) => {
    const { calls, session } = await startPhone(t)
    if (action === 'stop') await agent.stopBot('chief')
    else rt.phoneReplies.get('chief').at -= 4 * 60 * 60 * 1000
    finish(session, 'old or stopped reply')
    await pause(5)
    assert.deepEqual(sentTexts(calls), [])
    assert.equal(rt.phoneReplies.size, 0)
  })
}

test('a failed inbox push reports an error and clears its phone entry', async (t) => {
  const { calls, session } = await startPhone(t)
  finish(session, 'first answer')
  await waitFor(() => sentTexts(calls).length === 1)
  rt.sessions.get('chief').push = () => false
  await deliver([phoneText('second question', 42, 101)])
  await waitFor(() => sentTexts(calls).length === 2)
  assert.match(sentTexts(calls)[1], /stopped with an error: Couldn't deliver that message/)
  assert.equal(rt.phoneReplies.size, 0)
})

test('a deleted target falls back to the Chief', async (t) => {
  const calls = network(t)
  writeConfig({ ...config(), target: 'deleted-employee' })
  await deliver([phoneText('hello Chief')])
  await waitFor(() => sdkSessions[0]?.messages.length === 1)
  assert.ok(rt.phoneReplies.has('chief'))
  finish(sdkSessions[0], 'Chief answer')
  await waitFor(() => sentTexts(calls).length === 1)
  assert.equal(sentTexts(calls)[0], 'Chief of Staff: Chief answer')
})
