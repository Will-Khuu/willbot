import fs from 'node:fs'
import { sendUserMessage } from './agent'
import { ownItems, taskAsks, type TaskAsk } from './asks'
import { dataPath } from './dataDir'
import { noticeSent } from './runStore'
import { getBot, listBots, readItems, saveItems } from './store'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { answerQuestion, decideApproval, isDecisionPending, pendingQuestions, rt, type TelegramCard } from './runtime'
import { holdSchedulerLock } from './store'
import { userIsAway } from './away'
import {
  approvalText,
  emptyTelegramConfig,
  encodeCallback,
  newPairing,
  matchPhoneTarget,
  splitPhoneReply,
  parseCallback,
  questionText,
  recordAnswer,
  TelegramConfigSchema,
  telegramText,
  TELEGRAM_BAD_TOKEN,
  TELEGRAM_FAILED,
  TELEGRAM_UNREACHABLE,
  tryPair,
  type Callback,
  type TelegramAction,
  type TelegramConfig,
  type TelegramSettings,
} from './telegramCore'
import type { Question } from './questions'

const CONFIG_FILE = dataPath('telegram.json')
const Chat = z.object({ id: z.number().int().safe(), type: z.string() })
const Message = z.object({ message_id: z.number().int(), chat: Chat, text: z.string().optional() })
const Update = z.object({
  update_id: z.number().int().nonnegative().safe(),
  message: Message.optional(),
  callback_query: z.object({
    id: z.string(),
    from: z.object({ id: z.number().int().safe() }),
    data: z.string().optional(),
    message: Message.optional(),
  }).optional(),
})
type Update = z.infer<typeof Update>
type CallbackQuery = NonNullable<Update['callback_query']>
type SentMessage = TelegramCard['messages'][number]
type QuestionCard = Extract<TelegramCard, { kind: 'question' }>
type QuestionCallback = Exclude<Callback, { kind: 'approval' }>
type Tap = { card: TelegramCard; sent: SentMessage; data: Callback }
type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] }
type ConfigRead = { config: TelegramConfig; unreadable: boolean }
type Snapshot = { generation: number; token: string; chatId: number | null }

function state(): NonNullable<typeof rt.telegram> {
  const loop = rt.telegram ??= {
    timer: null,
    running: false,
    tick: pollOnce,
    failures: 0,
    generation: 0,
    cards: new Map(),
  }
  // HMR can retain a poller created before generation existed.
  loop.generation ??= 0
  return loop
}

function readConfig(): ConfigRead {
  try {
    const config = TelegramConfigSchema.parse(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')))
    return { config, unreadable: false }
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    return { config: emptyTelegramConfig(), unreadable: !missing }
  }
}

function writeConfig(config: TelegramConfig): void {
  const temp = `${CONFIG_FILE}.${process.pid}.${randomUUID()}.tmp`
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true, mode: 0o700 })
    fs.writeFileSync(temp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(temp, CONFIG_FILE)
  } catch {
    fs.rmSync(temp, { force: true })
    throw new Error('Could not save Telegram settings.')
  }
}

async function request<T>(
  token: string, method: string, body: object, schema: z.ZodType<T>, retried = false,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(method === 'getUpdates' ? 35000 : 10000),
    })
  } catch {
    throw new Error(TELEGRAM_UNREACHABLE)
  }

  if (response.status === 401 || response.status === 404) throw new Error(TELEGRAM_BAD_TOKEN)

  const envelope = z.object({
    ok: z.boolean(),
    result: z.unknown().optional(),
    parameters: z.object({ retry_after: z.number().int().nonnegative().optional() }).optional(),
  })
    .safeParse(await response.json().catch(() => null))
  const retryAfter = envelope.success ? envelope.data.parameters?.retry_after : undefined
  const canRetry = response.status === 429 && !retried && retryAfter !== undefined && retryAfter <= 30
  if (canRetry) {
    await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000))
    return request(token, method, body, schema, true)
  }
  if (!response.ok || !envelope.success || !envelope.data.ok) throw new Error(TELEGRAM_FAILED)

  const result = schema.safeParse(envelope.data.result)
  if (!result.success) throw new Error(TELEGRAM_FAILED)
  return result.data
}

function snapshot(config: TelegramConfig): Snapshot | null {
  if (!config.token) return null
  return { generation: state().generation, token: config.token, chatId: config.chatId }
}

function isStale(s: Snapshot): boolean {
  const { config } = readConfig()
  return state().generation !== s.generation || config.token !== s.token || config.chatId !== s.chatId
}

export function telegramSettings(): TelegramSettings & { unreadable: boolean } {
  const { config, unreadable } = readConfig()
  return {
    tokenSet: config.token !== null,
    paired: config.chatId !== null,
    detail: config.detail,
    cards: config.cards,
    pairing: config.pairing,
    locked: config.lockedUntil !== null && Date.parse(config.lockedUntil) > Date.now(),
    unreadable,
  }
}

export async function configureTelegram(action: TelegramAction): Promise<TelegramSettings & { unreadable: boolean }> {
  if (action.action === 'forget') {
    writeConfig(emptyTelegramConfig())
    state().generation++
    for (const [id] of state().cards) void closeCard(id, 'Closed')
    ensureTelegram({ wake: true })
    return telegramSettings()
  }
  if (action.action === 'detail') {
    const { config, unreadable } = readConfig()
    if (unreadable) throw new Error('Telegram settings are unreadable. Press Forget to reset.')
    writeConfig({ ...config, detail: action.on })
    return telegramSettings()
  }
  if (action.action === 'cards') {
    const { config, unreadable } = readConfig()
    if (unreadable) throw new Error('Telegram settings are unreadable. Press Forget to reset.')
    writeConfig({ ...config, cards: action.mode })
    return telegramSettings()
  }
  const { config: initial } = readConfig()
  const before = state().generation
  if (action.action === 'token') {
    await request(action.token, 'getMe', {}, z.object({ id: z.number().int(), is_bot: z.literal(true) }))
    const { config: current } = readConfig()
    const changed = state().generation !== before
      || current.token !== initial.token || current.chatId !== initial.chatId
    if (changed) throw new Error('Telegram settings changed. Try again.')
    writeConfig({ ...emptyTelegramConfig(), detail: current.detail, cards: current.cards, token: action.token })
  } else if (action.action === 'pair') {
    if (!initial.token) throw new Error('Save a bot token first.')
    const locked = initial.lockedUntil !== null && Date.parse(initial.lockedUntil) > Date.now()
    if (locked) throw new Error('Pairing is locked. Try again later.')
    writeConfig({ ...initial, chatId: null, pairing: newPairing(new Date()), failures: 0, lockedUntil: null })
  } else if (action.action === 'unpair') {
    writeConfig({ ...initial, chatId: null, pairing: null })
  }
  state().generation++
  for (const [id] of state().cards) void closeCard(id, 'Closed')
  ensureTelegram({ wake: true })
  return telegramSettings()
}

function approvalKeyboard(id: string): Keyboard {
  return { inline_keyboard: [[
    { text: 'Approve', callback_data: encodeCallback({ kind: 'approval', decisionId: id, allow: true }) },
    { text: 'Deny', callback_data: encodeCallback({ kind: 'approval', decisionId: id, allow: false }) },
  ]] }
}

function questionKeyboard(id: string, card: QuestionCard, qi: number): Keyboard {
  const q = card.questions[qi]
  const answeredOrUnsupported = !q || q.options.length > 8 || card.partial[qi]
  if (answeredOrUnsupported) return { inline_keyboard: [] }
  const rows = q.options.map((option, oi) => [{
    text: telegramText(
      `${q.multiSelect ? (card.selected[qi]?.includes(oi) ? '☑ ' : '☐ ') : ''}${option.label}`,
      128,
    ),
    callback_data: encodeCallback({
      kind: q.multiSelect ? 'toggle' : 'single',
      decisionId: id,
      questionIndex: qi,
      optionIndex: oi,
    }),
  }])
  if (q.multiSelect) {
    rows.push([{
      text: 'Done',
      callback_data: encodeCallback({ kind: 'done', decisionId: id, questionIndex: qi }),
    }])
  }
  return { inline_keyboard: rows }
}

async function edit(card: TelegramCard, message: SentMessage, result: string): Promise<void> {
  await request(card.token, 'editMessageText', {
    chat_id: card.chatId,
    message_id: message.id,
    text: telegramText(`${telegramText(message.text, 4070)}\n\n${result}`),
    reply_markup: { inline_keyboard: [] },
  }, z.unknown())
}

function discardClosed(id: string, card: TelegramCard): void {
  const discarded = card.closed && card.inFlight === 0 && state().cards.get(id) === card
  if (discarded) state().cards.delete(id)
}

async function send(
  id: string,
  card: TelegramCard,
  s: Snapshot,
  text: string,
  keyboard: Keyboard,
  questionIndex: number | null,
): Promise<void> {
  try {
    const cancelled = card.closed || isStale(s)
    if (cancelled) return
    const sent = await request(card.token, 'sendMessage', {
      chat_id: card.chatId,
      text,
      reply_markup: keyboard,
    }, z.object({ message_id: z.number().int() }))
    const message = { id: sent.message_id, text, questionIndex }
    card.messages.push(message)
    if (isStale(s)) card.closed ??= 'Closed'
    if (!isDecisionPending(id)) card.closed ??= 'Expired'
    if (card.closed) await edit(card, message, card.closed)
  } finally {
    card.inFlight--
    discardClosed(id, card)
  }
}

// How the card senders tell whether the user has left the Mac. Tests replace it.
export const presence = { isAway: userIsAway, recheckMs: 30_000 }

// Holds a card back while the user is at the Mac, where the web card already shows.
// Returns the pairing to send to once the card should go to the phone, or null if the
// decision ended or the pairing changed while it waited.
async function waitUntilAway(id: string, pending = () => isDecisionPending(id)): Promise<Snapshot | null> {
  const s = snapshot(readConfig().config)
  if (!s || s.chatId === null) return null
  while (pending()) {
    // Only the lock holder can send the card, so another copy of will-bot stops waiting.
    if (isStale(s) || !holdSchedulerLock()) return null
    const sendNow = readConfig().config.cards === 'always' || await presence.isAway()
    if (sendNow) return pending() && !isStale(s) ? s : null
    await new Promise((resolve) => setTimeout(resolve, presence.recheckMs))
  }
  return null
}

// A partial delivery must identify the chunks already received so callers avoid duplicates.
export async function sendPhoneMessage(
  actorName: string, message: string,
): Promise<{ sent: number; total: number; error?: string }> {
  const { token, chatId } = readConfig().config
  if (!token || chatId === null) throw new Error('No phone is connected to will-bot.')
  const chunks = splitPhoneReply(`${actorName}: ${message}`)
  let sent = 0
  for (const text of chunks) {
    try {
      await request(token, 'sendMessage', { chat_id: chatId, text }, z.object({ message_id: z.number().int() }))
      sent++
    } catch (error) {
      if (sent === 0) throw error
      return { sent, total: chunks.length, error: error instanceof Error ? error.message : String(error) }
    }
  }
  return { sent, total: chunks.length }
}

export async function sendApprovalCard(
  id: string,
  actorName: string,
  action: { action: string; detail: string | null; body: string | null },
): Promise<void> {
  const s = await waitUntilAway(id)
  if (!s || s.chatId === null) return
  const { config } = readConfig()
  // Decisions live in this process's memory, and only the lock holder polls, so only it can answer taps.
  if (!holdSchedulerLock()) return
  const unavailable = !isDecisionPending(id) || state().cards.has(id)
  if (unavailable) return
  const card: TelegramCard = {
    kind: 'approval',
    token: s.token,
    chatId: s.chatId,
    messages: [],
    closed: null,
    inFlight: 1,
  }
  state().cards.set(id, card)
  await send(id, card, s, approvalText(actorName, action, config.detail), approvalKeyboard(id), null)
}

export async function sendQuestionCard(id: string, actorName: string, questions: Question[]): Promise<void> {
  const s = await waitUntilAway(id)
  if (!s || s.chatId === null) return
  const { config } = readConfig()
  // Decisions live in this process's memory, and only the lock holder polls, so only it can answer taps.
  if (!holdSchedulerLock()) return
  const unavailable = !isDecisionPending(id) || state().cards.has(id)
  if (unavailable) return
  const card: QuestionCard = {
    kind: 'question',
    token: s.token,
    chatId: s.chatId,
    messages: [],
    closed: null,
    inFlight: questions.length,
    questions,
    partial: {},
    selected: {},
  }
  state().cards.set(id, card)
  await Promise.allSettled(questions.map((q, qi) => {
    const text = q.options.length > 8
      ? `${telegramText(questionText(actorName, q), 4050)}\n\nOpen will-bot to answer this one`
      : questionText(actorName, q)
    return send(id, card, s, text, questionKeyboard(id, card, qi), qi)
  }))
}

export async function closeCard(id: string, resultText: string): Promise<void> {
  const card = state().cards.get(id)
  if (!card) return
  card.closed ??= resultText
  await Promise.allSettled(card.messages.map((message) => edit(card, message, card.closed ?? resultText)))
  discardClosed(id, card)
}

function fromPairedChat(config: TelegramConfig, token: string, query: CallbackQuery): boolean {
  const message = query.message
  return config.token === token && config.chatId !== null && message?.chat.type === 'private'
    && message.chat.id === config.chatId && query.from.id === config.chatId
}

function findTap(token: string, config: TelegramConfig, query: CallbackQuery, data: Callback): Tap | null {
  const card = state().cards.get(data.decisionId)
  const unavailable = !card || card.closed || card.token !== token || card.chatId !== config.chatId
  if (unavailable) return null
  const sent = card.messages.find((message) => message.id === query.message?.message_id)
  if (!sent) return null
  return { card, sent, data }
}

function questionTapError(
  card: QuestionCard,
  sent: SentMessage,
  data: QuestionCallback,
  questions: Question[],
): string | null {
  const changed = sent.questionIndex !== data.questionIndex || questions !== card.questions
  if (changed) return 'Invalid button'
  const q = questions[data.questionIndex]
  const unavailable = !q || q.options.length > 8 || card.partial[data.questionIndex]
  if (unavailable) return 'Invalid button'
  const wrongMode = data.kind === 'single' ? q.multiSelect : !q.multiSelect
  if (wrongMode) return 'Invalid button'
  const invalidOption = data.kind !== 'done' && !q.options[data.optionIndex]
  if (invalidOption) return 'Invalid button'
  return null
}

async function respond(token: string, query: CallbackQuery, text: string, alert = false): Promise<void> {
  await request(token, 'answerCallbackQuery', {
    callback_query_id: query.id,
    text,
    show_alert: alert,
  }, z.unknown())
}

async function applyToggle(
  query: CallbackQuery,
  card: QuestionCard,
  sent: SentMessage,
  data: Extract<QuestionCallback, { kind: 'single' | 'toggle' }>,
): Promise<void> {
  const selected = card.selected[data.questionIndex] ?? []
  card.selected[data.questionIndex] = selected.includes(data.optionIndex)
    ? selected.filter((i) => i !== data.optionIndex)
    : [...selected, data.optionIndex].sort((a, b) => a - b)
  await Promise.allSettled([
    respond(card.token, query, 'Selection updated'),
    request(card.token, 'editMessageReplyMarkup', {
      chat_id: card.chatId,
      message_id: sent.id,
      reply_markup: questionKeyboard(data.decisionId, card, data.questionIndex),
    }, z.unknown()),
  ])
  const closed = card.closed || !isDecisionPending(data.decisionId)
  if (closed) {
    await request(card.token, 'editMessageReplyMarkup', {
      chat_id: card.chatId,
      message_id: sent.id,
      reply_markup: { inline_keyboard: [] },
    }, z.unknown())
  }
}

async function applyAnswer(
  query: CallbackQuery,
  card: QuestionCard,
  sent: SentMessage,
  data: QuestionCallback,
): Promise<void> {
  const q = card.questions[data.questionIndex]
  const labels = data.kind === 'single'
    ? [q?.options[data.optionIndex]?.label ?? '']
    : (card.selected[data.questionIndex] ?? []).map((i) => q?.options[i]?.label ?? '')
  if (labels.length === 0) {
    await respond(card.token, query, 'Pick at least one', true)
    return
  }
  const answer = labels.join(', ')
  const unsupported = !answer.trim() || answer.length > 2000
  if (unsupported) {
    await respond(card.token, query, 'Open will-bot to answer this one', true)
    return
  }
  const progress = recordAnswer(card.partial, card.questions, data.questionIndex, labels)
  if (progress.kind === 'complete') answerQuestion(data.decisionId, progress.answers)
  else card.partial = progress.state
  await Promise.allSettled([
    respond(card.token, query, 'Answered'),
    request(card.token, 'editMessageReplyMarkup', {
      chat_id: card.chatId,
      message_id: sent.id,
      reply_markup: { inline_keyboard: [] },
    }, z.unknown()),
  ])
}

async function handleCallback(token: string, query: CallbackQuery): Promise<void> {
  const { config } = readConfig()
  if (!fromPairedChat(config, token, query)) {
    await respond(token, query, 'Not paired')
    return
  }
  const data = parseCallback(query.data ?? '')
  if (!data) {
    await respond(token, query, 'Invalid button')
    return
  }
  if (!isDecisionPending(data.decisionId)) {
    await Promise.allSettled([
      respond(token, query, 'Already closed'),
      request(token, 'editMessageReplyMarkup', {
        chat_id: config.chatId,
        message_id: query.message?.message_id,
        reply_markup: { inline_keyboard: [] },
      }, z.unknown()),
    ])
    return
  }
  const tap = findTap(token, config, query, data)
  if (!tap) {
    await respond(token, query, 'Invalid button')
    return
  }
  const { card, sent } = tap
  if (data.kind === 'approval') {
    const invalid = card.kind !== 'approval' || sent.questionIndex !== null
      || !decideApproval(data.decisionId, data.allow)
    if (invalid) {
      await respond(token, query, 'Invalid button')
      return
    }
    await respond(token, query, data.allow ? 'Approved' : 'Denied')
    return
  }
  const questions = pendingQuestions(data.decisionId)
  const wrongKind = card.kind !== 'question' || !questions
  if (wrongKind) {
    await respond(token, query, 'Invalid button')
    return
  }
  const error = questionTapError(card, sent, data, questions)
  if (error) {
    await respond(token, query, error)
    return
  }
  if (data.kind === 'toggle') {
    await applyToggle(query, card, sent, data)
    return
  }
  await applyAnswer(query, card, sent, data)
}

async function handleUpdate(token: string, update: Update): Promise<void> {
  if (update.callback_query) {
    await handleCallback(token, update.callback_query)
    return
  }
  const message = update.message
  const { config } = readConfig()
  const canPair = message && message.chat.type === 'private' && config.token === token
    && config.chatId === null && /^pair(?:\s|$)/i.test(message.text?.trim() ?? '')
  if (canPair) {
    const result = tryPair(config, message.chat.id, message.text ?? '', new Date())
    writeConfig(result.config)
    await request(token, 'sendMessage', { chat_id: message.chat.id, text: result.reply }, z.unknown())
    return
  }
  const paired = message && message.chat.type === 'private' && config.token === token
    && config.chatId !== null && message.chat.id === config.chatId
  if (!paired) return
  const reply = (text: string) => request(token, 'sendMessage', { chat_id: message.chat.id, text }, z.unknown())
  if (message.text === undefined) {
    await reply('Only text messages work from the phone for now.')
    return
  }
  const text = message.text.trim()
  if (!text) return
  const employees = listBots()
  const target = employees.find((bot) => bot.id === config.target) ?? employees.find((bot) => bot.builtin === 'chief')
  if (!target) throw new Error('Chief of Staff is missing.')
  if (text === '/who' || text === '/to') {
    const names = employees.map((bot) => `${bot.name}${bot.paused ? ' (paused)' : ''}`)
    await reply(`Now talking to ${target.name}.\n${names.join('\n')}`)
    return
  }
  const to = /^\/to\s+(.+)$/i.exec(text)
  if (to) {
    const name = to[1]!.trim()
    const match = matchPhoneTarget(name, employees)
    if (match.kind === 'found') {
      writeConfig({ ...readConfig().config, target: match.target.id })
      await reply(`Now talking to ${match.target.name}.`)
    } else if (match.kind === 'ambiguous') {
      await reply(`${name} matches more than one employee: ${match.names.join(', ')}.`)
    } else {
      await reply(`No employee called ${name}.`)
    }
    return
  }
  if (text === '/start' || text === '/help') {
    await reply(`Text me to talk to ${target.name}. /to <name> switches employee. /who shows who you're talking to.`)
    return
  }
  const result = await sendUserMessage(target, message.text, [], null, undefined, { phone: true })
  if (!result.ok) await reply(result.error)
}

function saveOffset(s: Snapshot, offset: number): void {
  const { config, unreadable } = readConfig()
  // Offsets belong to a token, so a settings change must not copy them to a replacement bot.
  const sameBot = !unreadable && config.token === s.token
  if (sameBot) writeConfig({ ...config, offset: Math.max(config.offset, offset) })
}

async function pollOnce(): Promise<number> {
  const { config } = readConfig()
  const s = snapshot(config)
  if (!s || !holdSchedulerLock()) return 30000
  const updates = await request(s.token, 'getUpdates', {
    offset: config.offset,
    timeout: 25,
    allowed_updates: ['message', 'callback_query'],
  }, z.array(z.unknown()))
  let offset = config.offset
  for (const raw of updates) {
    if (isStale(s)) {
      saveOffset(s, offset)
      return 0
    }
    const parsed = Update.safeParse(raw)
    if (!parsed.success) {
      const id = z.object({ update_id: z.number().int().nonnegative().safe() }).safeParse(raw)
      if (id.success) {
        offset = Math.max(offset, id.data.update_id + 1)
        saveOffset(s, offset)
      }
      continue
    }
    try {
      await handleUpdate(s.token, parsed.data)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown Telegram update error'
      console.error('will-bot: telegram update failed', message)
    }
    offset = Math.max(offset, parsed.data.update_id + 1)
    saveOffset(s, offset)
  }
  saveOffset(s, offset)
  return 0
}

export function ensureTelegram(options?: { wake?: boolean }): void {
  const loop = state()
  loop.tick = pollOnce
  loop.itemTick = sendPendingItemNotices
  if (!loop.itemTimer) {
    const send = () => {
      void loop.itemTick!().catch((error) => console.error('will-bot: item phone notices failed', error))
    }
    loop.itemTimer = setInterval(send, 30_000)
    loop.itemTimer.unref()
    send()
  }
  const timer = loop.timer
  const wake = options?.wake && timer && !loop.running
  if (wake) {
    clearTimeout(timer)
    loop.timer = null
  }
  if (loop.running || loop.timer) return
  const run = async () => {
    loop.timer = null
    loop.running = true
    let delay = 30000
    try {
      delay = await loop.tick()
      loop.failures = 0
    } catch {
      delay = Math.min(60000, 1000 * 2 ** Math.min(++loop.failures, 6))
    } finally {
      loop.running = false
      loop.timer = setTimeout(() => void run(), delay)
      loop.timer.unref()
    }
  }
  void run()
}

// Tasks whose question the phone hasn't heard of. Like items, not after a day.
const unsentAsks = (now: Date): TaskAsk[] => taskAsks().filter(({ ask }) => ask.notice === 'pending' && +now - Date.parse(ask.at) <= 86_400_000)

export async function sendPendingItemNotices(now = new Date()): Promise<void> {
  const loop = state()
  if (loop.itemsRunning || !holdSchedulerLock()) return
  loop.itemsRunning = true
  try {
    const items = readItems()
    const expired = new Set(items.filter((item) => {
      const since = Date.parse(item.phoneNoticeAt ?? item.updatedAt)
      return item.phoneNotice === 'pending' && +now - since > 86_400_000
    }).map((item) => item.id))
    if (expired.size) {
      saveItems(items.map((item) => expired.has(item.id) ? { ...item, phoneNotice: null, phoneNoticeAt: null } : item))
    }
    const pending = ownItems().filter((item) => item.phoneNotice === 'pending' && item.status === 'needs_you')
    const asks = unsentAsks(now)
    if (!pending.length && !asks.length) return
    const { config } = readConfig()
    const s = snapshot(config)
    if (!s || s.chatId === null) return
    const sendNow = config.cards === 'always' || await presence.isAway()
    if (!sendNow || isStale(s)) return
    for (const item of pending) {
      if (isStale(s)) return
      const current = readItems().find((i) => i.id === item.id)
      const stillPending = current?.phoneNotice === 'pending' && current.status === 'needs_you'
        && current.phoneNoticeAt === item.phoneNoticeAt
      if (!stillPending) continue
      const employee = getBot(current.botId)
      if (!employee) continue
      const due = current.due ? ` (due ${current.due})` : ''
      try {
        await request(s.token, 'sendMessage', {
          chat_id: s.chatId, text: telegramText(`Needs you · ${employee.name}: ${current.title}${due}`),
        }, z.object({ message_id: z.number().int() }))
        saveItems(readItems().map((i) => i.id === item.id ? { ...i, phoneNotice: 'sent' } : i))
      } catch (error) {
        console.error('will-bot: item phone notice failed', error)
      }
    }
    for (const { runId, ask } of asks) {
      if (isStale(s)) return
      // Answered, or asked again, while the ones before were sent.
      const current = unsentAsks(now).find((a) => a.ask.id === ask.id)
      const employee = current && getBot(current.ownerId)
      if (!employee) continue
      try {
        await request(s.token, 'sendMessage', {
          chat_id: s.chatId, text: telegramText(`Needs you · ${employee.name}: ${current.title}`),
        }, z.object({ message_id: z.number().int() }))
        noticeSent(runId, ask.id)
      } catch (error) {
        console.error('will-bot: task phone notice failed', error)
      }
    }
  } finally {
    loop.itemsRunning = false
  }
}
