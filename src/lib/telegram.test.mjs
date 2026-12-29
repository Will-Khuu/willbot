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
    if (specifier === './notify' && context.parentURL?.endsWith('/agent.ts')) {
      return { url: 'data:text/javascript,export const notify = async () => {}', shortCircuit: true }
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
  sendPendingItemNotices,
  sendApprovalCard,
  sendPhoneMessage,
  sendQuestionCard,
  telegramSettings,
} = await import('./telegram.ts')
const store = await import('./store.ts')
const agent = await import('./agent.ts')
const runStore = await import('./runStore.ts')
const { itemTools } = await import('./itemTools.ts')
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
  query({ prompt, options }) {
    const events = new AsyncQueue()
    const session = {
      options,
      messages: [],
      messagePhone: async (text) => {
        const tool = options.mcpServers.willbot.tools.find(([name]) => name === 'message_phone')
        return tool[3]({ text: tool[2].text.parse(text) })
      },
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
    if (result instanceof Response) return result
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
  // These tests are about phone delivery, not model routing, so no message waits on the classifier.
  for (const bot of store.listBots()) store.updateBot(bot.id, { router: false })
})

afterEach(async () => {
  for (const botId of rt.sessions.keys()) await agent.closeSession(botId)
  for (const session of sdkSessions.splice(0)) session.end()
  await Promise.all(rt.sendTail.values())
  fs.rmSync(configFile, { force: true })
  for (const controller of controllers.splice(0)) controller.abort()
  for (const poll of pendingPolls.splice(0)) poll.resolve([])
  await waitFor(() => !rt.telegram?.running)
  clearTimeout(rt.telegram?.timer)
  clearInterval(rt.telegram?.itemTimer)
  rt.telegram = undefined
  runStore.closeRunStore()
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
    // On Windows the user's own folder keeps other users out instead.
    if (process.platform !== 'win32') assert.equal(fs.statSync(configFile).mode & 0o777, 0o600)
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

test('a card waits while the user is at the computer and goes out once they leave', async (t) => {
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

test('a card answered at the computer never goes to the phone', async (t) => {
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

test('with "always" a card goes out while the user is at the computer', async (t) => {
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

function failTurn(session, error) {
  session.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [error] })
  session.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
}

test('a failed phone turn sends one error notice, and a later Mac failure sends nothing', async (t) => {
  const { calls, session } = await startPhone(t)
  const bot = store.getBot('chief')
  const error = 'Failed to authenticate: this login reached its time limit'
  failTurn(session, error)
  await waitFor(() => sentTexts(calls).length === 1)
  assert.deepEqual(sentTexts(calls), [`${bot.name}: couldn't answer: ${error}`])
  await agent.sendUserMessage(bot, 'Mac question', [], null)
  await waitFor(() => session.messages.length === 2)
  failTurn(session, 'Later Mac failure')
  await waitFor(() => store.readChat(bot.id).items.some((item) => item.text === 'Later Mac failure'))
  assert.deepEqual(sentTexts(calls), [`${bot.name}: couldn't answer: ${error}`])
})

test('a successful phone turn without message_phone sends nothing', async (t) => {
  const { calls, session } = await startPhone(t)
  finish(session, 'PRIVATE ANSWER')
  await waitFor(() => store.readChat('chief').items.some((item) => item.text === 'PRIVATE ANSWER'))
  assert.deepEqual(sentTexts(calls), [])
})

for (const routine of [false, true]) {
  test(`a failed ${routine ? 'routine' : 'Mac'} turn sends no phone notice`, async (t) => {
    const calls = network(t)
    writeConfig(config())
    const bot = store.getBot('chief')
    if (routine) agent.sendMessage(bot, 'routine', [], null, { fresh: true })
    else await agent.sendUserMessage(bot, 'Mac question', [], null)
    await waitFor(() => sdkSessions[0]?.messages.length === 1)
    failTurn(sdkSessions[0], 'Non-phone failure')
    await waitFor(() => store.readChat(bot.id).items.some((item) => item.text === 'Non-phone failure'))
    assert.deepEqual(sentTexts(calls), [])
  })
}

test('opening a session for a phone text fails with one notice', async (t) => {
  const calls = network(t)
  writeConfig(config())
  t.mock.method(globalThis.__phoneSdk, 'query', () => {
    throw new Error('Could not open session')
  })
  await deliver([phoneText('hello')])
  await Promise.all(rt.sendTail.values())
  await waitFor(() => sentTexts(calls).length === 1)
  assert.deepEqual(sentTexts(calls), [`${store.getBot('chief').name}: couldn't answer: Could not open session`])
})

test('a stopped phone turn sends no error notice', async (t) => {
  const { calls, session } = await startPhone(t)
  await agent.stopBot('chief')
  failTurn(session, 'Interrupted')
  finish(session, 'Stopped turn settled')
  await waitFor(() => store.readChat('chief').items.some((item) => item.text === 'Stopped turn settled'))
  assert.deepEqual(sentTexts(calls), [])
})

test('an error result with success subtype sends a short error notice', async (t) => {
  const { calls, session } = await startPhone(t)
  session.emit({ type: 'result', subtype: 'success', is_error: true, result: 'x'.repeat(400) })
  await waitFor(() => sentTexts(calls).length === 1)
  assert.deepEqual(sentTexts(calls), [`${store.getBot('chief').name}: couldn't answer: ${'x'.repeat(299)}…`])
})

test('phone text keeps raw chat text, marks its prompt, and only the tool sends a full reply', async (t) => {
  const calls = network(t)
  const employee = store.listBots().find((bot) => bot.builtin !== 'chief')
  writeConfig({ ...config(), target: employee.id })
  const raw = '  hello\n '
  await deliver([phoneText(raw)])
  await waitFor(() => sdkSessions[0]?.messages.length === 1)
  assert.equal(rt.sessions.has(employee.id), true)
  const note = '[The user sent this from their phone. They may not be at the computer. '
    + "Answer only this message by calling message_phone with your full reply; a chat reply alone won't reach them. "
    + "Don't include other work in progress unless they ask.]"
  assert.equal(sdkSessions[0].messages[0].message.content, `${note}\n\n${raw}`)
  const item = store.readChat(employee.id).items.findLast((item) => item.kind === 'user')
  assert.equal(item.text, raw)
  assert.equal(item.phone, true)
  const reply = '[link](https://example.com)\n\n```js\nconst x = 1\nconsole.log(x)\n```'
  finish(sdkSessions[0], reply)
  await waitFor(() => store.readChat(employee.id).items.some((item) => item.text === reply))
  assert.deepEqual(sentTexts(calls), [])
  await sdkSessions[0].messagePhone(reply)
  assert.deepEqual(sentTexts(calls), [`${employee.name}: ${reply}`])
})

test('message_phone accepts 10,000 characters and sends three chunks with the name prefix', async (t) => {
  const { calls, session } = await startPhone(t)
  const reply = 'x'.repeat(10000)
  const result = await session.messagePhone(reply)
  assert.equal(result.isError, undefined)
  const messages = calls.filter((call) => call.method === 'sendMessage')
  assert.equal(messages.length, 3)
  assert.ok(messages.every((call) => call.body.chat_id === 42 && call.body.text.length <= 4096))
  assert.equal(messages.map((call) => call.body.text).join(''), `Chief of Staff: ${reply}`)
  await assert.rejects(session.messagePhone('x'.repeat(12001)))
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
  test(`a ${routine ? 'routine' : 'Mac'} turn followed by a phone text never forwards output`, async (t) => {
    const calls = network(t)
    writeConfig(config())
    const bot = store.getBot('chief')
    if (routine) agent.sendMessage(bot, 'routine', [], null, { fresh: true })
    else await agent.sendUserMessage(bot, 'Mac', [], null, undefined)
    await waitFor(() => sdkSessions[0]?.messages.length === 1)
    const session = sdkSessions[0]
    assert.equal(store.readChat(bot.id).items.findLast((item) => item.kind === 'user').phone, undefined)
    finish(session, 'PRIVATE MAC OR ROUTINE ANSWER')
    await waitFor(() => store.readChat(bot.id).items.some((item) => item.text === 'PRIVATE MAC OR ROUTINE ANSWER'))
    assert.deepEqual(sentTexts(calls), [])
    await deliver([phoneText('phone')])
    const phoneSession = sdkSessions.at(-1)
    await waitFor(() => phoneSession.messages.some((item) => item.message.content.endsWith('\n\nphone')))
    finish(phoneSession, 'phone answer')
    await waitFor(() => store.readChat(bot.id).items.some((item) => item.text === 'phone answer'))
    assert.deepEqual(sentTexts(calls), [])
  })
}

test('a phone text joins a working session immediately without sending a busy notice', async (t) => {
  const { calls, session } = await startPhone(t)
  await deliver([phoneText('another phone text', 42, 101)])
  await waitFor(() => session.messages.length === 2)
  assert.ok(session.messages[1].message.content.endsWith('\n\nanother phone text'))
  finish(session, 'combined answer')
  await waitFor(() => store.readChat('chief').items.some((item) => item.text === 'combined answer'))
  assert.deepEqual(sentTexts(calls), [])
})

test('decision timeout is four hours paired and ten minutes unpaired', () => {
  writeConfig(config())
  assert.equal(decisionTimeoutMs(), 4 * 60 * 60 * 1000)
  writeConfig({ ...config(), chatId: null })
  assert.equal(decisionTimeoutMs(), 10 * 60 * 1000)
})

test('a deleted target falls back to the Chief', async (t) => {
  network(t)
  writeConfig({ ...config(), target: 'deleted-employee' })
  await deliver([phoneText('hello Chief')])
  await waitFor(() => sdkSessions[0]?.messages.length === 1)
  assert.equal(rt.sessions.has('chief'), true)
  assert.ok(sdkSessions[0].messages[0].message.content.endsWith('\n\nhello Chief'))
})

for (const intervening of [null, { fresh: true }, { from: 'builder' }]) {
  test(`only the first Mac message after phone gets the return note (${JSON.stringify(intervening)})`, async (t) => {
    const { session } = await startPhone(t)
    const bot = store.getBot('chief')
    if (intervening) {
      agent.sendMessage(bot, 'Background work', [], null, intervening)
      await waitFor(() => session.messages.length === 2)
      assert.ok(!session.messages[1].message.content.includes('The user is at the computer now'))
    }
    const count = session.messages.length
    await agent.sendUserMessage(bot, 'Mac question', [], null)
    await waitFor(() => session.messages.length === count + 1)
    assert.equal(session.messages[count].message.content,
      '[The user is at the computer now. Reply in this chat, not by phone, unless they ask.]\n\nMac question')
    await agent.sendUserMessage(bot, 'Second Mac question', [], null)
    await waitFor(() => session.messages.length === count + 2)
    assert.equal(session.messages[count + 1].message.content, 'Second Mac question')
  })
}

test('message_phone reports the first of three parts delivered when chunk two fails', async (t) => {
  let sends = 0
  const calls = network(t, (method) => {
    if (method !== 'sendMessage') return
    sends++
    if (sends === 2) throw new Error('network unavailable')
  })
  writeConfig(config())
  await deliver([phoneText('long answer')])
  await waitFor(() => sdkSessions[0]?.messages.length === 1)
  const result = await sdkSessions[0].messagePhone('x'.repeat(10000))
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /Sent part 1 of 3 to the user's phone, then failed:/)
  assert.ok(result.content[0].text.includes(TELEGRAM_UNREACHABLE))
  assert.match(result.content[0].text, /Don't resend part 1/)
  assert.equal(sentTexts(calls).length, 2)
})

for (const retryAfter of [0, 1, 30, 31, -1, undefined]) {
  test(`Telegram retries HTTP 429 only once with an allowed delay (${retryAfter})`, async (t) => {
    const waits = []
    t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
      waits.push(ms)
      queueMicrotask(callback)
    })
    const calls = network(t, () => Response.json({
      ok: false, parameters: { retry_after: retryAfter },
    }, { status: 429 }))
    writeConfig(config())
    await assert.rejects(sendPhoneMessage('Ada', 'Hello'), { message: TELEGRAM_FAILED })
    const shouldRetry = retryAfter >= 0 && retryAfter <= 30
    assert.equal(calls.length, shouldRetry ? 2 : 1)
    assert.deepEqual(waits, shouldRetry ? [retryAfter * 1000] : [])
  })
}

test('a successful 429 retry continues with the remaining chunks without repeating part one', async (t) => {
  let sends = 0
  const calls = network(t, () => {
    sends++
    if (sends === 2) return Response.json({ ok: false, parameters: { retry_after: 0 } }, { status: 429 })
  })
  writeConfig(config())
  assert.deepEqual(await sendPhoneMessage('Ada', 'x'.repeat(10000)), { sent: 3, total: 3 })
  const texts = sentTexts(calls)
  assert.equal(texts.length, 4)
  assert.equal(texts[1], texts[2])
  assert.equal(texts.filter((text) => text.startsWith('Ada:')).length, 1)
})


function itemTool(name, input) {
  const tools = itemTools(store.getBot('builder'))
  return tools.find(([toolName]) => toolName === name)[3](input)
}

async function track(status = 'needs_you', extra = {}) {
  const result = await itemTool('track_item', { title: 'Confirm interview', status, ...extra })
  return JSON.parse(result.content[0].text).id
}

test('new needs-you item sends one notice while away; edits and other statuses do not', async (t) => {
  writeConfig(config())
  const calls = network(t)
  const id = await track('needs_you', { due: '2026-12-18' })
  await sendPendingItemNotices()
  await waitFor(() => calls.some((c) => c.method === 'sendMessage'))
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1)
  assert.equal(calls.find((c) => c.method === 'sendMessage').body.text,
    'Needs you · Builder Bot: Confirm interview (due 2026-12-18)')
  await itemTool('update_item', { id, title: 'Renamed' })
  await track('waiting')
  await track('doing')
  await sendPendingItemNotices()
  await pause(5)
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1)
})

test('item notice waits at the computer, then sends once away', async (t) => {
  writeConfig(config())
  const calls = network(t)
  let away = false
  presence.isAway = async () => away
  await track()
  await sendPendingItemNotices()
  await pause(5)
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 0)
  away = true
  await sendPendingItemNotices()
  await waitFor(() => calls.some((c) => c.method === 'sendMessage'))
  await sendPendingItemNotices()
  await pause(5)
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1)
})

test('item notice is cancelled if cleared while waiting at the computer', async (t) => {
  writeConfig(config())
  const calls = network(t)
  presence.isAway = async () => false
  const id = await track()
  await itemTool('update_item', { id, status: 'done' })
  await sendPendingItemNotices()
  await pause(5)
  presence.isAway = async () => true
  await sendPendingItemNotices()
  await pause(5)
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 0)
})

test('moving an item to needs-you follows the always rule even at the computer', async (t) => {
  writeConfig({ ...config(), cards: 'always' })
  const calls = network(t)
  presence.isAway = async () => false
  const id = await track('doing')
  await itemTool('update_item', { id, status: 'needs_you' })
  await sendPendingItemNotices()
  await waitFor(() => calls.some((c) => c.method === 'sendMessage'))
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1)
})

test('rapidly leaving and returning to needs-you supersedes the earlier waiting notice', async (t) => {
  writeConfig(config())
  const calls = network(t)
  let away = false
  presence.isAway = async () => away
  const id = await track()
  await itemTool('update_item', { id, status: 'doing' })
  await itemTool('update_item', { id, status: 'needs_you' })
  away = true
  await sendPendingItemNotices()
  await waitFor(() => calls.some((c) => c.method === 'sendMessage'))
  await sendPendingItemNotices()
  await pause(5)
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1)
})


test('item tools require no card in the employee session and log a chat activity', async () => {
  const bot = store.updateBot('builder', { router: false })
  await agent.sendUserMessage(bot, 'Track open work', [], null)
  await waitFor(() => sdkSessions.length > 0)
  const session = sdkSessions.at(-1)
  const guard = session.options.hooks.PreToolUse[0].hooks[0]
  for (const name of ['track_item', 'update_item', 'list_items']) {
    const input = {
      hook_event_name: 'PreToolUse', tool_name: `mcp__willbot__${name}`,
      tool_use_id: name, tool_input: {},
    }
    const result = await guard(input)
    assert.equal(result.hookSpecificOutput.permissionDecision, 'allow')
    const denied = await guard({ ...input, agent_id: 'sub' })
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny')
  }
  session.emit({ type: 'assistant', message: { content: [{
    type: 'tool_use', id: 'track-use', name: 'mcp__willbot__track_item',
    input: { title: 'Confirm status', status: 'needs_you' },
  }] } })
  await waitFor(() => store.readChat(bot.id).items.some((item) => item.label === "Tracked 'Confirm status' · needs you"))
  assert.equal(rt.decisions.size, 0)
})

test('persisted notices resume on poller start, use one presence check, and never resend', async (t) => {
  writeConfig(config())
  const calls = network(t)
  let checks = 0
  presence.isAway = async () => {
    checks++
    return true
  }
  const first = await track()
  await track()
  ensureTelegram()
  await waitFor(() => store.readItems().every((item) => item.phoneNotice === 'sent'))
  assert.equal(checks, 1)
  assert.equal(sentTexts(calls).length, 2)
  await itemTool('update_item', { id: first, status: 'doing' })
  await itemTool('update_item', { id: first, status: 'needs_you' })
  await sendPendingItemNotices()
  assert.equal(sentTexts(calls).length, 2)
  assert.equal(checks, 1)
})

test('pending lifetime is not extended by edits; old notices expire even at the computer', async (t) => {
  writeConfig(config())
  const calls = network(t)
  presence.isAway = async () => false
  const id = await track()
  const created = store.readItems()[0].phoneNoticeAt
  await itemTool('update_item', { id, title: 'Edited' })
  assert.equal(store.readItems()[0].phoneNoticeAt, created)
  await sendPendingItemNotices(new Date(Date.parse(created) + 86_400_001))
  assert.equal(store.readItems()[0].phoneNotice, null)
  presence.isAway = async () => true
  await sendPendingItemNotices()
  assert.deepEqual(sentTexts(calls), [])
})

test('notice loop rechecks status after presence and serializes overlapping passes', async (t) => {
  writeConfig(config())
  const calls = network(t)
  const id = await track()
  let release
  presence.isAway = () => new Promise((resolve) => { release = resolve })
  const pass = sendPendingItemNotices()
  await sendPendingItemNotices()
  await itemTool('update_item', { id, status: 'done' })
  release(true)
  await pass
  assert.deepEqual(sentTexts(calls), [])
  assert.equal(store.readItems()[0].phoneNotice, null)
})

// A task that waits for the user, saved the way the engine saves one.
const DAY_MS = 86_400_000
let tasks = 0
function waitingTask(goal = 'Write a post') {
  const id = `task-${++tasks}`
  const at = new Date().toISOString()
  runStore.insertRun({
    id, taskId: id, parentRunId: null, parentStepId: null, requesterId: 'builder', employeeId: 'research', reviewerId: null, status: 'queued', reason: null, workflow: null,
    brief: { goal, details: '', deliverable: 'post.md', playbook: null, sources: [], background: [], rules: { sections: [], limits: [] }, reviewGuide: '', criteria: [], notes: null, report: null },
    maxAttempts: 1, budgetUsd: 1, deliveredPath: null, reported: null, ask: null, itemId: null, createdAt: at, updatedAt: at,
  })
  asks(id)
  return id
}
const asks = (id) => runStore.updateRun(id, { status: 'waiting_human', reason: 'max_attempts', ask: runStore.newAsk([]) }, { type: 'asked' })
const answers = (id) => assert.ok(runStore.saveDecision(id, runStore.getRun(id).ask.id, { decision: 'revise', note: 'Shorter.', by: 'user', nodeId: null, attempt: 1 }))
const noticeOf = (id) => runStore.getRun(id).ask?.notice
const NOTICE = 'Needs you · Builder Bot: Decide on: Write a post'

test('a waiting task sends one notice, and one more when it asks again', async (t) => {
  writeConfig(config())
  const calls = network(t)
  const id = waitingTask()
  await Promise.all([sendPendingItemNotices(), sendPendingItemNotices()])
  assert.deepEqual([sentTexts(calls), noticeOf(id)], [[NOTICE], 'sent'])
  runStore.closeRunStore()
  await sendPendingItemNotices()
  assert.equal(sentTexts(calls).length, 1)
  answers(id)
  asks(id)
  await sendPendingItemNotices()
  await sendPendingItemNotices()
  assert.deepEqual(sentTexts(calls), [NOTICE, NOTICE])
})

test('an answered or old question of a task never reaches the phone', async (t) => {
  writeConfig(config())
  const calls = network(t)
  const answered = waitingTask()
  answers(answered)
  await sendPendingItemNotices()
  const old = waitingTask()
  const at = Date.parse(runStore.getRun(old).ask.at)
  await sendPendingItemNotices(new Date(at + DAY_MS + 1))
  assert.deepEqual(sentTexts(calls), [])
  await sendPendingItemNotices(new Date(at + DAY_MS))
  assert.equal(sentTexts(calls).length, 1)
})

test('a task answered while will-bot looks for the user, or sends another notice, sends none', async (t) => {
  writeConfig(config())
  let second
  const calls = network(t, (method) => {
    if (method === 'sendMessage' && noticeOf(second) === 'pending') answers(second)
  })
  const first = waitingTask()
  second = waitingTask('Never sent')
  await sendPendingItemNotices()
  assert.deepEqual([sentTexts(calls), noticeOf(first)], [[NOTICE], 'sent'])
  const third = waitingTask()
  presence.isAway = async () => {
    answers(third)
    return true
  }
  await sendPendingItemNotices()
  assert.equal(sentTexts(calls).length, 1)
})

test('a task notice that could not be sent stays pending and goes out later', async (t) => {
  writeConfig(config())
  let down = true
  const calls = network(t, (method) => (method === 'sendMessage' && down ? Response.json({ ok: false, description: 'down' }, { status: 500 }) : undefined))
  const quiet = t.mock.method(console, 'error', () => {})
  const id = waitingTask()
  await sendPendingItemNotices()
  assert.deepEqual([noticeOf(id), quiet.mock.callCount()], ['pending', 1])
  down = false
  await sendPendingItemNotices()
  await sendPendingItemNotices()
  assert.deepEqual([sentTexts(calls).length, noticeOf(id)], [2, 'sent'])
})

test('a decision made while its notice is being sent stays, and so does the next question', async (t) => {
  writeConfig(config())
  let during
  const calls = network(t, (method) => {
    if (method === 'sendMessage') during?.()
  })
  const id = waitingTask()
  during = () => answers(id)
  await sendPendingItemNotices()
  const { status, ask } = runStore.getRun(id)
  assert.deepEqual([status, ask, runStore.stepsOf(id).length], ['queued', null, 1])

  asks(id)
  during = () => {
    answers(id)
    asks(id)
  }
  await sendPendingItemNotices()
  assert.equal(noticeOf(id), 'pending')
  during = undefined
  await sendPendingItemNotices()
  assert.deepEqual([noticeOf(id), sentTexts(calls).length], ['sent', 3])
})

test('a refused update tool_use produces no misleading activity in the session', async () => {
  const bot = store.updateBot('builder', { router: false })
  const item = store.createItem('research', { title: 'Secret', status: 'doing' })
  await agent.sendUserMessage(bot, 'Update work', [], null)
  await waitFor(() => sdkSessions.length > 0)
  const session = sdkSessions.at(-1)
  session.emit({ type: 'assistant', message: { content: [{
    type: 'tool_use', id: 'refused-update', name: 'mcp__willbot__update_item',
    input: { id: item.id, status: 'done' },
  }] } })
  const result = await itemTool('update_item', { id: item.id, status: 'done' })
  assert.equal(result.isError, true)
  finish(session, 'Update refused')
  await waitFor(() => store.readChat(bot.id).items.some((entry) => entry.text === 'Update refused'))
  assert.equal(store.readChat(bot.id).items.some((entry) => entry.label?.includes('Secret')), false)
})
