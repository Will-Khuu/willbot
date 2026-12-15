import { randomInt } from 'node:crypto'
import { z } from 'zod'
import type { Answers, Question } from './questions'

export const TELEGRAM_UNREACHABLE = "Couldn't reach Telegram. Check your internet connection and try again."
export const TELEGRAM_BAD_TOKEN = "Telegram didn't accept this bot token. Copy it again from BotFather."
export const TELEGRAM_FAILED = 'Telegram request failed. Try again.'

// When approval and question cards go to the phone: only once the user has left the Mac, or right away.
export const CARD_MODES = ['away', 'always'] as const
export type CardMode = (typeof CARD_MODES)[number]

export const TelegramConfigSchema = z.object({
  token: z.string().nullable(),
  target: z.string().nullable().default(null),
  chatId: z.number().int().safe().nullable(),
  offset: z.number().int().nonnegative().safe(),
  detail: z.boolean(),
  cards: z.enum(CARD_MODES).default('away'),
  pairing: z.object({ code: z.string().regex(/^\d{6}$/), expiresAt: z.iso.datetime() }).nullable(),
  failures: z.number().int().nonnegative(),
  lockedUntil: z.iso.datetime().nullable(),
})
export type TelegramConfig = z.infer<typeof TelegramConfigSchema>
export type TelegramSettings = Pick<TelegramConfig, 'detail' | 'cards' | 'pairing'> & { tokenSet: boolean; paired: boolean; locked: boolean }
export type TelegramAction =
  | { action: 'token'; token: string }
  | { action: 'pair' }
  | { action: 'unpair' }
  | { action: 'detail'; on: boolean }
  | { action: 'cards'; mode: CardMode }
  | { action: 'forget' }

export function emptyTelegramConfig(): TelegramConfig {
  return { token: null, target: null, chatId: null, offset: 0, detail: false, cards: 'away', pairing: null, failures: 0, lockedUntil: null }
}

export function newPairing(now: Date): NonNullable<TelegramConfig['pairing']> {
  return { code: String(randomInt(1000000)).padStart(6, '0'), expiresAt: new Date(now.getTime() + 3600000).toISOString() }
}

export function tryPair(config: TelegramConfig, chatId: number, text: string, now: Date): { config: TelegramConfig; reply: string } {
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return { config, reply: 'Pair from a private chat.' }
  if (config.chatId !== null) return { config, reply: 'Already paired.' }
  const noActiveCode = config.pairing === null || Date.parse(config.pairing.expiresAt) <= now.getTime()
  if (noActiveCode) return { config, reply: 'No pairing code is active. Get one in will-bot.' }
  if (config.lockedUntil && Date.parse(config.lockedUntil) > now.getTime()) {
    return { config, reply: 'Pairing is locked for an hour. Try again later.' }
  }
  const code = /^pair (\d{6})$/i.exec(text.trim())?.[1]
  if (code && config.pairing?.code === code && Date.parse(config.pairing.expiresAt) > now.getTime()) {
    return { config: { ...config, chatId, pairing: null, failures: 0, lockedUntil: null }, reply: 'Paired. Approvals and questions will appear here.' }
  }
  const failures = (config.lockedUntil ? 0 : config.failures) + 1
  if (failures >= 5) {
    return {
      config: { ...config, failures, pairing: null, lockedUntil: new Date(now.getTime() + 3600000).toISOString() },
      reply: 'Too many wrong codes. Pairing is locked for an hour.',
    }
  }
  return { config: { ...config, failures, lockedUntil: null }, reply: 'That code is wrong or expired. Get a pairing code in will-bot.' }
}

export type Callback =
  | { kind: 'approval'; decisionId: string; allow: boolean }
  | { kind: 'single' | 'toggle'; decisionId: string; questionIndex: number; optionIndex: number }
  | { kind: 'done'; decisionId: string; questionIndex: number }

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const APPROVAL = new RegExp(`^a:(${UUID}):([yn])$`, 'i')
const OPTION = new RegExp(`^([st]):(${UUID}):(0|[1-9]\\d*):(0|[1-9]\\d*)$`, 'i')
const DONE = new RegExp(`^d:(${UUID}):(0|[1-9]\\d*)$`, 'i')

export function parseCallback(data: string): Callback | null {
  if (Buffer.byteLength(data, 'utf8') > 64) return null
  const approval = APPROVAL.exec(data)
  if (approval?.[1]) return { kind: 'approval', decisionId: approval[1], allow: approval[2]?.toLowerCase() === 'y' }
  const option = OPTION.exec(data)
  if (option?.[2] && Number.isSafeInteger(Number(option[3])) && Number.isSafeInteger(Number(option[4]))) {
    return {
      kind: option[1]?.toLowerCase() === 's' ? 'single' : 'toggle',
      decisionId: option[2],
      questionIndex: Number(option[3]),
      optionIndex: Number(option[4]),
    }
  }
  const done = DONE.exec(data)
  return done?.[1] && Number.isSafeInteger(Number(done[2]))
    ? { kind: 'done', decisionId: done[1], questionIndex: Number(done[2]) }
    : null
}

export function encodeCallback(callback: Callback): string {
  const data = callback.kind === 'approval'
    ? `a:${callback.decisionId}:${callback.allow ? 'y' : 'n'}`
    : callback.kind === 'done'
      ? `d:${callback.decisionId}:${callback.questionIndex}`
      : `${callback.kind === 'single' ? 's' : 't'}:${callback.decisionId}:${callback.questionIndex}:${callback.optionIndex}`
  if (!parseCallback(data)) throw new Error('Invalid Telegram callback.')
  return data
}

export function telegramText(text: string, limit = 4096): string {
  if (text.length <= limit) return text
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

export function approvalText(actorName: string, card: { action: string; detail: string | null; body: string | null }, detail: boolean): string {
  return telegramText([`${actorName} needs your approval: ${card.action}`, ...(detail ? [card.detail, card.body] : [])].filter(Boolean).join('\n\n'))
}

export function questionText(actorName: string, question: Question): string {
  const descriptions = question.options
    .filter((option) => option.description.length > 0)
    .map((option) => `• ${option.label}: ${option.description}`)
  const text = [`${actorName} has a question: ${question.header}\n\n${question.question}`, ...descriptions].join('\n')
  if (text.length <= 4096) return text
  const notice = '\nOpen will-bot to see the full question.'
  return telegramText(text, 4096 - notice.length) + notice
}

export type PartialAnswers = Record<number, string>
export type AnswerProgress = { kind: 'partial'; state: PartialAnswers } | { kind: 'complete'; answers: Answers }

export function recordAnswer(state: PartialAnswers, questions: Question[], qi: number, value: string | string[]): AnswerProgress {
  const answer = Array.isArray(value) ? value.join(', ') : value
  if (!questions[qi] || !answer.trim()) return { kind: 'partial', state }
  const next = { ...state, [qi]: answer }
  if (questions.some((_, i) => !next[i])) return { kind: 'partial', state: next }
  return { kind: 'complete', answers: Object.fromEntries(questions.map((q, i) => [q.question, next[i] ?? ''])) }
}

export function matchPhoneTarget<T extends { name: string }>(
  name: string,
  employees: readonly T[],
): { kind: 'found'; target: T } | { kind: 'ambiguous'; names: string[] } | { kind: 'none' } {
  const query = name.toLowerCase()
  const exact = employees.filter((bot) => bot.name.toLowerCase() === query)
  if (exact.length === 1) return { kind: 'found', target: exact[0]! }
  if (exact.length > 1) return { kind: 'ambiguous', names: exact.map((bot) => bot.name) }
  const matches = employees.filter((bot) => bot.name.toLowerCase().startsWith(query))
  if (matches.length === 1) return { kind: 'found', target: matches[0]! }
  if (matches.length > 1) return { kind: 'ambiguous', names: matches.map((bot) => bot.name) }
  return { kind: 'none' }
}

export function splitPhoneReply(text: string): string[] {
  const chunks: string[] = []
  const suffix = '… (open will-bot for the rest)'
  let rest = text
  while (rest.length > 0 && chunks.length < 4) {
    const capped = chunks.length === 3 && rest.length > 4096
    const limit = capped ? 4096 - suffix.length : 4096
    let end = Math.min(limit, rest.length)
    if (end < rest.length && /[\uD800-\uDBFF]/.test(rest[end - 1]!)) end--
    chunks.push(rest.slice(0, end) + (capped ? suffix : ''))
    rest = rest.slice(end)
  }
  return chunks
}
