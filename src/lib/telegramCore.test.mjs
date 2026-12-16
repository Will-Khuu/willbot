import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approvalText, splitPhoneReply, matchPhoneTarget, emptyTelegramConfig, encodeCallback, newPairing, parseCallback, questionText, recordAnswer, TelegramConfigSchema, tryPair } from './telegramCore.ts'

const now = new Date('2026-12-14T12:00:00Z')
const id = '33c3c3b4-15a9-437e-a6a9-f1d2b3a4c5d6'
const pairing = () => ({ ...emptyTelegramConfig(), token: 'token', pairing: { code: '012345', expiresAt: '2026-12-14T13:00:00Z' } })
const questions = [
  { question: 'Which library?', header: 'Library', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false },
  { question: 'Which features?', header: 'Features', options: [{ label: 'Dark mode', description: '' }, { label: 'Export', description: '' }], multiSelect: true },
]

test('config parses the persisted shape and pairing expires in an hour', () => {
  assert.deepEqual(TelegramConfigSchema.parse(emptyTelegramConfig()), emptyTelegramConfig())
  const code = newPairing(now)
  assert.match(code.code, /^\d{6}$/)
  assert.equal(Date.parse(code.expiresAt) - now.getTime(), 3600000)
  assert.equal(TelegramConfigSchema.safeParse({ ...emptyTelegramConfig(), offset: -1 }).success, false)
})

test('pairing accepts a trimmed case-insensitive right code once', () => {
  const result = tryPair(pairing(), 42, '  PAIR 012345  ', now)
  assert.equal(result.config.chatId, 42)
  assert.equal(result.config.pairing, null)
  assert.equal(result.config.failures, 0)
  assert.equal(tryPair(result.config, 99, 'pair 012345', now).config.chatId, 42)
  assert.equal(tryPair(pairing(), -42, 'pair 012345', now).config.chatId, null)
})

test('expired and malformed codes cannot pair', () => {
  assert.equal(tryPair(pairing(), 42, 'pair 012345', new Date('2026-12-14T13:00:00Z')).config.chatId, null)
  for (const text of ['pair 12345', 'pair 012345 extra', '/pair 012345', '012345']) {
    const result = tryPair(pairing(), 42, text, now)
    assert.equal(result.config.chatId, null)
    assert.equal(result.config.failures, 1)
  }
})

test('missing and expired pairing codes never count failures or lock pairing', () => {
  const inactive = [
    emptyTelegramConfig(),
    { ...pairing(), pairing: null, failures: 4 },
    { ...pairing(), failures: 4, pairing: { code: '012345', expiresAt: now.toISOString() } },
    { ...pairing(), failures: 4, pairing: { code: '012345', expiresAt: '2026-12-14T11:00:00Z' } },
  ]
  for (const initial of inactive) {
    let config = initial
    for (let attempt = 0; attempt < 10; attempt++) {
      const result = tryPair(config, 42, 'pair 012345', now)
      assert.equal(result.reply, 'No pairing code is active. Get one in will-bot.')
      assert.deepEqual(result.config, initial)
      assert.equal(result.config.lockedUntil, null)
      config = result.config
    }
  }
})

test('five wrong codes lock pairing and the right code is refused while locked', () => {
  let config = pairing()
  for (let i = 0; i < 5; i++) config = tryPair(config, 42, 'pair 111111', now).config
  assert.equal(config.failures, 5)
  assert.equal(config.pairing, null)
  assert.equal(config.lockedUntil, '2026-12-14T13:00:00.000Z')
  const locked = { ...config, pairing: pairing().pairing }
  assert.deepEqual(tryPair(locked, 42, 'pair 012345', now).config, locked)
  const reset = { ...locked, pairing: { code: '012345', expiresAt: '2026-12-14T15:00:00Z' } }
  assert.equal(tryPair(reset, 42, 'pair 012345', new Date('2026-12-14T14:00:00Z')).config.chatId, 42)
})

test('every callback round-trips within 64 bytes for a UUID', () => {
  for (const callback of [
    { kind: 'approval', decisionId: id, allow: true },
    { kind: 'approval', decisionId: id, allow: false },
    { kind: 'single', decisionId: id, questionIndex: 0, optionIndex: 7 },
    { kind: 'toggle', decisionId: id, questionIndex: 12, optionIndex: 2 },
    { kind: 'done', decisionId: id, questionIndex: 12 },
  ]) {
    const data = encodeCallback(callback)
    assert.ok(Buffer.byteLength(data) <= 64)
    assert.deepEqual(parseCallback(data), callback)
  }
})

test('malformed callback data parses to null', () => {
  for (const data of ['', 'a:no:y', `a:${id}:maybe`, `a:${id}:y:extra`, `s:${id}:-1:0`, `s:${id}:01:0`, `s:${id}:0:1.5`, `s:${id}:9007199254740992:0`, `t:${id}:0`, `d:${id}:0:1`, `x:${id}:0:0`, 'a'.repeat(65)]) {
    assert.equal(parseCallback(data), null, data)
  }
})

test('multi-question answers complete only when each has an answer and join multi-select labels', () => {
  const first = recordAnswer({}, questions, 0, 'B')
  assert.deepEqual(first, { kind: 'partial', state: { 0: 'B' } })
  const complete = recordAnswer(first.state, questions, 1, ['Dark mode', 'Export'])
  assert.deepEqual(complete, { kind: 'complete', answers: { 'Which library?': 'B', 'Which features?': 'Dark mode, Export' } })
  assert.deepEqual(first.state, { 0: 'B' })
  assert.deepEqual(recordAnswer({}, questions, 1, []), { kind: 'partial', state: {} })
  assert.deepEqual(recordAnswer({}, questions, 5, 'B'), { kind: 'partial', state: {} })
})

test('approval text includes details only when enabled and card text fits Telegram', () => {
  const card = { action: 'Run this', detail: 'Description', body: 'Secret body' }
  assert.equal(approvalText('Ada', card, false), 'Ada needs your approval: Run this')
  assert.equal(approvalText('Ada', card, true), 'Ada needs your approval: Run this\n\nDescription\n\nSecret body')
  assert.ok(approvalText('Ada', { ...card, body: 'a'.repeat(5000) }, true).length <= 4096)
  assert.ok(questionText('Ada', { ...questions[0], question: 'a'.repeat(5000) }).length <= 4096)
})

test('question text includes option descriptions and skips empty descriptions', () => {
  const question = {
    ...questions[0],
    options: [
      { label: 'A', description: 'Small and simple' },
      { label: 'B', description: '' },
      { label: 'C', description: 'More features' },
    ],
  }
  assert.equal(questionText('Ada', question),
    'Ada has a question: Library\n\nWhich library?\n• A: Small and simple\n• C: More features')
  assert.equal(questionText('Ada', questions[0]), 'Ada has a question: Library\n\nWhich library?')
})

test('over-long question text reserves room for the full-question notice', () => {
  const longQuestions = [
    { ...questions[0], question: 'a'.repeat(5000) },
    { ...questions[0], options: [{ label: 'A', description: 'a'.repeat(5000) }] },
  ]
  for (const question of longQuestions) {
    const text = questionText('Ada', question)
    assert.ok(text.length <= 4096)
    assert.equal(text.split('\n').at(-1), 'Open will-bot to see the full question.')
  }
})

test('settings saved before the card setting existed read as "away"', () => {
  const { cards, ...older } = emptyTelegramConfig()
  assert.equal(TelegramConfigSchema.parse(older).cards, 'away')
})

test('older config without target defaults to the Chief', () => {
  const { target, ...older } = emptyTelegramConfig()
  assert.equal(TelegramConfigSchema.parse(older).target, null)
})

test('phone replies split at the Telegram limit and cap at four messages', () => {
  for (const size of [5, 4096, 10000]) {
    const text = 'a'.repeat(size)
    const chunks = splitPhoneReply(text)
    assert.equal(chunks.join(''), text)
    assert.equal(chunks.length, Math.ceil(size / 4096))
    assert.ok(chunks.every((chunk) => chunk.length <= 4096))
  }
  const capped = splitPhoneReply('a'.repeat(30000))
  assert.equal(capped.length, 4)
  assert.ok(capped.every((chunk) => chunk.length <= 4096))
  assert.ok(capped[3].endsWith('… (open will-bot for the rest)'))
  const emoji = 'a'.repeat(4095) + '😀' + 'z'
  const chunks = splitPhoneReply(emoji)
  assert.equal(chunks[0].length, 4095)
  assert.equal(chunks.join(''), emoji)
})

test('phone employee names match exact before prefix, with ambiguity and missing results', () => {
  const employees = [{ name: 'Al' }, { name: 'Alice' }, { name: 'Bob' }]
  assert.deepEqual(matchPhoneTarget('AL', employees), { kind: 'found', target: employees[0] })
  assert.deepEqual(matchPhoneTarget('bo', employees), { kind: 'found', target: employees[2] })
  assert.deepEqual(matchPhoneTarget('a', employees), { kind: 'ambiguous', names: ['Al', 'Alice'] })
  assert.deepEqual(matchPhoneTarget('nobody', employees), { kind: 'none' })
})

test('duplicate exact employee names are ambiguous even with a longer prefix match', () => {
  const employees = [{ name: 'Alice' }, { name: 'ALICE' }, { name: 'Alice Smith' }]
  assert.deepEqual(matchPhoneTarget('alice', employees), { kind: 'ambiguous', names: ['Alice', 'ALICE'] })
})
