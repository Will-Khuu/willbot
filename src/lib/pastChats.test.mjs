import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { after, beforeEach, test } from 'node:test'

const originalCwd = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-past-'))
const sourceDir = new URL('.', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(tmp)
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
const store = await import('./store.ts')
const { keepSession, restoreSession } = await import('./sessionFiles.ts')
process.chdir(originalCwd)
hooks.deregister()
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const BOT = 'research'
const data = path.join(tmp, 'data')
const projects = path.join(tmp, 'claude', 'projects')
const at = (minute) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
const user = (text, minute) => ({ kind: 'user', id: `u-${text}`, text, at: at(minute) })
const texts = () => store.readChat(BOT).items.map((i) => i.text)

beforeEach(() => {
  fs.rmSync(data, { recursive: true, force: true })
  fs.rmSync(projects, { recursive: true, force: true })
  store.listBots()
})

test('a new chat starts empty and keeps the old one, which reopens with its session', () => {
  store.upsertChatItem(BOT, user('taxes', 1))
  store.setSessionId(BOT, 'session-a')
  assert.equal(store.newChat(BOT), true)
  assert.deepEqual(store.readChat(BOT).items, [])
  assert.equal(store.readChat(BOT).sessionId, null)

  store.upsertChatItem(BOT, user('garden', 2))
  store.setSessionId(BOT, 'session-b')
  const [taxes] = store.pastChats(BOT)
  assert.equal(taxes.title, 'taxes')
  assert.equal(store.openChat(BOT, taxes.id), true)
  assert.deepEqual(texts(), ['taxes'])
  assert.equal(store.readChat(BOT).sessionId, 'session-a')
  assert.deepEqual(store.pastChats(BOT).map((c) => c.title), ['garden'])
})

test('a chat nobody wrote in is not saved, and starting another one there does nothing', () => {
  store.upsertChatItem(BOT, { kind: 'assistant', id: 'w', botId: BOT, text: 'Hi, I do research.', welcome: true, at: at(0) })
  assert.equal(store.newChat(BOT), false)
  assert.deepEqual(texts(), ['Hi, I do research.'])
  assert.deepEqual(store.pastChats(BOT), [])
})

test('past chats list the most recently used first, titled by what the user first wrote', () => {
  store.upsertChatItem(BOT, { kind: 'user', id: 't', text: 'From a teammate', from: 'chief', at: at(1) })
  store.upsertChatItem(BOT, user('Plan  the\n**trip**', 2))
  store.newChat(BOT)
  store.upsertChatItem(BOT, user('later', 5))
  store.newChat(BOT)
  assert.deepEqual(store.pastChats(BOT).map(({ title, at }) => ({ title, at })), [
    { title: 'later', at: at(5) },
    { title: 'Plan the trip', at: at(2) },
  ])
})

test('the timeline has every chat in the order it happened, even after an old chat is continued', () => {
  store.upsertChatItem(BOT, user('one', 1))
  store.newChat(BOT)
  store.upsertChatItem(BOT, user('two', 2))
  store.openChat(BOT, store.pastChats(BOT)[0].id)
  store.upsertChatItem(BOT, user('three', 3))
  assert.deepEqual(store.readTimeline(BOT).map((i) => i.text), ['one', 'two', 'three'])
})

test('one damaged past chat does not hide the others, and is left on disk', () => {
  store.upsertChatItem(BOT, user('fine', 1))
  store.newChat(BOT)
  const damaged = path.join(data, 'chats', BOT, '00000000-0000-4000-8000-000000000000.json')
  fs.writeFileSync(damaged, '{')
  assert.deepEqual(store.pastChats(BOT).map((c) => c.title), ['fine'])
  assert.deepEqual(store.readTimeline(BOT).map((i) => i.text), ['fine'])
  assert.equal(fs.existsSync(damaged), true)
})

test('an id that is not a saved chat opens nothing and changes nothing', () => {
  store.upsertChatItem(BOT, user('here', 1))
  for (const id of ['../chief', '00000000-0000-4000-8000-000000000001']) assert.equal(store.openChat(BOT, id), false)
  assert.deepEqual(texts(), ['here'])
})

test('a switch interrupted before its last step shows the opened chat once', () => {
  store.upsertChatItem(BOT, user('one', 1))
  store.newChat(BOT)
  const [{ id }] = store.pastChats(BOT)
  const file = path.join(data, 'chats', BOT, `${id}.json`)
  const saved = fs.readFileSync(file)
  store.openChat(BOT, id)
  fs.writeFileSync(file, saved)
  assert.deepEqual(store.pastChats(BOT), [])
  assert.deepEqual(store.readTimeline(BOT).map((i) => i.text), ['one'])
})

const SID = '11111111-1111-4111-8111-111111111111'
function writeSession(sid, text) {
  const project = path.join(projects, '-some-folder')
  fs.mkdirSync(path.join(project, sid, 'subagents'), { recursive: true })
  fs.writeFileSync(path.join(project, `${sid}.jsonl`), text)
  fs.writeFileSync(path.join(project, sid, 'subagents', 'agent.jsonl'), 'sub')
}

test('a session Claude Code deleted comes back whole, and one it still has is left alone', () => {
  store.upsertChatItem(BOT, user('one', 1))
  store.setSessionId(BOT, SID)
  writeSession(SID, 'first')
  keepSession(BOT, SID)
  writeSession(SID, 'newer')
  restoreSession(BOT, SID)
  const file = path.join(projects, '-some-folder', `${SID}.jsonl`)
  assert.equal(fs.readFileSync(file, 'utf8'), 'newer')
  keepSession(BOT, SID)
  fs.rmSync(projects, { recursive: true })
  restoreSession(BOT, SID)
  assert.equal(fs.readFileSync(file, 'utf8'), 'newer')
  assert.equal(fs.readFileSync(path.join(projects, '-some-folder', SID, 'subagents', 'agent.jsonl'), 'utf8'), 'sub')
})

test('keeping a session drops only copies no chat uses any more', () => {
  const other = SID.replaceAll('1', '2')
  const unused = SID.replaceAll('1', '3')
  for (const sid of [SID, other, unused]) writeSession(sid, sid)
  store.upsertChatItem(BOT, user('one', 1))
  store.setSessionId(BOT, unused)
  keepSession(BOT, unused)
  store.setSessionId(BOT, SID)
  keepSession(BOT, SID)
  store.newChat(BOT)
  store.upsertChatItem(BOT, user('two', 2))
  store.setSessionId(BOT, other)
  keepSession(BOT, other)
  assert.deepEqual(fs.readdirSync(path.join(data, 'sessions', BOT)).sort(), [SID, other])
})

test('deleting an employee removes its past chats and kept sessions', () => {
  store.upsertChatItem(BOT, user('one', 1))
  store.setSessionId(BOT, SID)
  writeSession(SID, 'x')
  keepSession(BOT, SID)
  store.newChat(BOT)
  store.deleteBot(BOT)
  assert.equal(fs.existsSync(path.join(data, 'chats', BOT)), false)
  assert.equal(fs.existsSync(path.join(data, 'sessions', BOT)), false)
})
