import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { assertOwnFolders, stampText, unstampText, WorkspaceError } from './clientWorkspace'
import { BacklogRulesSchema, type BacklogRules, type Mapping } from './backlog'
import { dataPath } from './dataDir'
import { publish } from './runtime'
import { assertItemCaps, ItemsFileSchema, newItem, patchItem, prune, type Item, type ItemInput, type ItemPatch } from './items'
import { syncKeepAwake } from './keepAwake'
import { chatTitle, lastLine, lastReplyAt, type LastLine } from './chatlog'
import { addVersion, currentHandbook, restoreVersion } from './handbook'
import { EMPTY_EVAL_FILE } from './evals'
import { isRetired } from './employee'
import { EGG_JOB, HR_ID } from './hr'
import { applyOrder } from './roster'
import { parseMemory, serializeMemory, oneLine, today } from './memory'
import { appendRun, keepsAwake, newRoutine, patchRoutine, RoutinesFileSchema, RunHistoryFileSchema, type Routine, type RoutineInput, type RoutinePatch, type RoutineRun } from './routines'
import {
  BotsFileSchema,
  ChatSchema,
  EvalFileSchema,
  HandbookFileSchema,
  MAX_BOTS,
  type Bot,
  type BotId,
  type Chat,
  type ChatItem,
  type PastChat,
  type EvalFile,
  type Handbook,
  type HandbookVersion,
  type MemoryEntry,
} from './types'
import { UsageSchema, type Usage } from './usage'

export { MAX_BOTS }

const BOTS_FILE = dataPath('bots.json')
const USAGE_FILE = dataPath('usage.json')
const BACKLOG_RULES_FILE = dataPath('backlog-rules.json')
const ITEMS_FILE = dataPath('items.json')
const ROUTINES_FILE = dataPath('routines.json')
const RUN_HISTORY_FILE = dataPath('routine-runs.json')
const WATCH_FILE = dataPath('routine-watch.json')
const MIGRATIONS_FILE = dataPath('migrations.json')
const HANDBOOK_FILE = dataPath('handbook.json')
const WatchEntrySchema = z.object({ output: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/), at: z.string() })
const WatchFileSchema = z.record(z.string(), WatchEntrySchema)
type WatchEntry = z.infer<typeof WatchEntrySchema>
const BOT_ID = /^[a-z0-9-]{1,40}$/

type ChatSummary = { last: LastLine | null; lastReplyAt: string | null }

type Seed = Pick<Bot, 'id' | 'name' | 'job' | 'builtin'>

const SEED: Seed[] = [
  { id: 'chief', name: 'Chief of Staff', job: 'Coordinates the other employees and gives me short summaries.', builtin: 'chief' },
  {
    id: 'research',
    name: 'Research Bot',
    job: 'Researches a topic on the web and writes a brief with sources to its folder. For anything beyond a quick lookup, uses the deep-research skill: plans first, runs parallel subagents scaled to the question (each with a clear goal, output format and limits), searches broad then narrow, and checks every citation before writing.',
    builtin: null,
  },
  { id: 'builder', name: 'Builder Bot', job: 'Makes small code changes in its folder.', builtin: null },
  { id: HR_ID, name: 'Dr Egg', job: EGG_JOB, builtin: null },
]

function defaultFolder(id: BotId): string {
  return dataPath('workspaces', id)
}

function newBot(seed: Seed, createdAt: string): Bot {
  return {
    ...seed,
    template: null,
    managerId: null,
    folder: defaultFolder(seed.id),
    extraFolders: [],
    model: null,
    browser: seed.id === 'builder',
    router: true,
    paused: false,
    retiredAt: null,
    pinned: false,
    hidden: seed.id === HR_ID,
    drive: null,
    createdAt,
  }
}

// Chats and memory hold what the user told their employees: owner-only.
function writeAtomic(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, stampText(contents), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function readText(file: string): string | null {
  try {
    return unstampText(fs.readFileSync(file, 'utf8'), file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

export function isBotId(id: string): boolean {
  return BOT_ID.test(id)
}

// Everyone, retired or not, as saved.
function readBots(): Bot[] {
  const raw = readText(BOTS_FILE)
  if (raw === null) {
    const now = new Date().toISOString()
    const bots = SEED.map((b) => newBot(b, now))
    saveBots(bots)
    return bots
  }
  return BotsFileSchema.parse(JSON.parse(raw)).map((b) => ({
    ...b,
    folder: b.folder ?? defaultFolder(b.id),
    browser: b.browser ?? b.id === 'builder',
    router: b.router ?? true,
    hidden: b.hidden ?? b.id === HR_ID,
  }))
}

// A retired employee counts as paused, so everything that a pause stops is
// stopped for it too, and handing it back changes nothing. What the user had
// set comes back when it is restored.
const asShown = (bot: Bot): Bot => (isRetired(bot) ? { ...bot, paused: true } : bot)

// The team: everyone who can be given work.
export function listBots(): Bot[] {
  return readBots().filter((b) => !isRetired(b))
}

export function listRetired(): Bot[] {
  return readBots().filter(isRetired).map(asShown)
}

// False until the first start creates the starter employees.
export function hasTeam(): boolean {
  return fs.existsSync(BOTS_FILE)
}

// One-time changes to existing data, by name and when they finished.
function readMigrations(): Record<string, string> {
  const raw = readText(MIGRATIONS_FILE)
  return raw === null ? {} : z.record(z.string(), z.string()).parse(JSON.parse(raw))
}

export function isMigrated(name: string): boolean {
  return Object.hasOwn(readMigrations(), name)
}

export function markMigrated(name: string, now: Date): void {
  writeAtomic(MIGRATIONS_FILE, JSON.stringify({ ...readMigrations(), [name]: now.toISOString() }, null, 2) + '\n')
}

function saveBots(bots: Bot[]): void {
  writeAtomic(BOTS_FILE, JSON.stringify(bots, null, 2) + '\n')
}

// Retired employees too, for their names and records.
export function getBot(id: BotId): Bot | null {
  const bot = readBots().find((b) => b.id === id)
  return bot ? asShown(bot) : null
}

export type BotSettings = Partial<Pick<Bot, 'model' | 'browser' | 'router' | 'template' | 'drive'>>

// Returns null when the team is full.
export function createBot(name: string, job: string, settings: BotSettings = {}): Bot | null {
  if (listBots().length >= MAX_BOTS) return null
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'bot'
  const id = `${slug}-${randomUUID().slice(0, 4)}`
  const bot = { ...newBot({ id, name, job, builtin: null }, new Date().toISOString()), ...settings }
  saveBots([...readBots(), bot])
  return bot
}

export type BotPatch = Partial<Pick<Bot, 'name' | 'job' | 'paused' | 'folder' | 'extraFolders' | 'model' | 'browser' | 'router' | 'pinned' | 'hidden' | 'managerId' | 'drive'>>

function changeBot(id: BotId, patch: Partial<Bot>): Bot | null {
  const bots = readBots()
  const i = bots.findIndex((b) => b.id === id)
  if (i < 0) return null
  const next = { ...bots[i]!, ...patch }
  bots[i] = next
  saveBots(bots)
  return asShown(next)
}

export function updateBot(id: BotId, patch: BotPatch): Bot | null {
  return changeBot(id, patch)
}

// The marketplace entry whose playbooks the employee works from.
export function setTemplate(id: BotId, template: string): Bot | null {
  return changeBot(id, { template })
}

// null puts it back on the team.
export function setRetired(id: BotId, at: string | null): Bot | null {
  return changeBot(id, { retiredAt: at })
}

export function reorderBots(ids: readonly BotId[]): void {
  saveBots(applyOrder(readBots(), ids))
}

export function addExtraFolder(botId: BotId, folder: string): Bot | null {
  const bot = getBot(botId)
  if (!bot) return null
  if (bot.extraFolders.includes(folder)) return bot
  return updateBot(botId, { extraFolders: [...bot.extraFolders, folder] })
}

// The working folder is left on disk: it may hold files the user still wants.
export function deleteBot(id: BotId): void {
  saveItems(readItems().filter((item) => item.botId !== id))
  saveBots(readBots().filter((b) => b.id !== id))
  fs.rmSync(chatFile(id), { force: true })
  fs.rmSync(dataPath('chats', id), { recursive: true, force: true })
  fs.rmSync(dataPath('sessions', id), { recursive: true, force: true })
  fs.rmSync(memoryFile(id), { force: true })
  fs.rmSync(evalsFile(id), { force: true })
  const routines = readRoutines()
  const removed = routines.filter((r) => r.botId === id)
  if (removed.length) {
    saveRoutines(routines.filter((r) => r.botId !== id))
    deleteRunHistory(removed.map((r) => r.id))
    deleteWatch(removed.map((r) => r.id))
  }
}

function chatFile(id: BotId): string {
  return dataPath('chats', `${id}.json`)
}

export function readChat(id: BotId): Chat {
  const raw = readText(chatFile(id))
  if (raw === null) return { botId: id, sessionId: null, items: [] }
  return ChatSchema.parse(JSON.parse(raw))
}

const summaries = new Map<BotId, { mtimeMs: number; summary: ChatSummary }>()

// The roster polls every few seconds, so parse a chat file only when it changed.
export function chatSummary(id: BotId): ChatSummary {
  const mtimeMs = fs.statSync(chatFile(id), { throwIfNoEntry: false })?.mtimeMs ?? 0
  const hit = summaries.get(id)
  if (hit && hit.mtimeMs === mtimeMs) return hit.summary
  const { items } = readChat(id)
  const summary = { last: lastLine(items), lastReplyAt: lastReplyAt(items) }
  summaries.set(id, { mtimeMs, summary })
  return summary
}

function writeChat(chat: Chat): void {
  writeAtomic(chatFile(chat.botId), JSON.stringify(chat, null, 2) + '\n')
}

export function upsertChatItem(id: BotId, item: ChatItem): void {
  const chat = readChat(id)
  const i = chat.items.findIndex((x) => x.id === item.id)
  if (i < 0) chat.items.push(item)
  else chat.items[i] = item
  writeChat(chat)
}

export function setSessionId(id: BotId, sessionId: string | null): void {
  const chat = readChat(id)
  if (chat.sessionId === sessionId) return
  // A conversation that has answered has read its handoff.
  writeChat({ ...chat, sessionId, handoff: sessionId ? undefined : chat.handoff })
}

export function setHandoff(id: BotId, file: string): void {
  writeChat({ ...readChat(id), handoff: file })
}

// Every chat stays readable, but the next message in any of them starts a new
// conversation that knows nothing of what was said.
export function forgetConversations(id: BotId): void {
  const forget = ({ handoff: _handoff, ...chat }: Chat): Chat => ({ ...chat, sessionId: null })
  writeChat(forget(readChat(id)))
  const dir = dataPath('chats', id)
  if (!fs.existsSync(dir)) return
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const file = path.join(dir, name)
    writeAtomic(file, JSON.stringify(forget(ChatSchema.parse(JSON.parse(readText(file)!))), null, 2) + '\n')
  }
}

// The chat an employee is in is chats/<employee>.json. Its other chats are
// complete copies in chats/<employee>/<chat id>.json, and move back when opened.
const CHAT_ID = /^[0-9a-f-]{36}$/

function pastFile(id: BotId, chatId: string): string {
  return dataPath('chats', id, `${chatId}.json`)
}

type PastFile = { mtimeMs: number; info: PastChat; sessionId: string | null }
const pastFiles = new Map<string, PastFile>()

// Every saved chat but the current one. complete is false when one can't be read.
function readPast(id: BotId): { chats: PastFile[]; complete: boolean } {
  const dir = dataPath('chats', id)
  if (!fs.existsSync(dir)) return { chats: [], complete: true }
  const current = readChat(id).id
  const chats: PastFile[] = []
  let complete = true
  for (const name of fs.readdirSync(dir)) {
    const chatId = name.replace(/\.json$/, '')
    // The current chat is also here when a switch stopped halfway.
    if (!name.endsWith('.json') || !CHAT_ID.test(chatId) || chatId === current) continue
    const file = pastFile(id, chatId)
    try {
      const { mtimeMs } = fs.statSync(file)
      let past = pastFiles.get(file)
      if (past?.mtimeMs !== mtimeMs) {
        const { items, sessionId } = ChatSchema.parse(JSON.parse(readText(file)!))
        past = { mtimeMs, sessionId, info: { id: chatId, title: chatTitle(items), at: items.at(-1)?.at ?? new Date(mtimeMs).toISOString() } }
        pastFiles.set(file, past)
      }
      chats.push(past)
    } catch (e) {
      complete = false
      console.error(`will-bot: could not read a past chat of ${id}`, e)
    }
  }
  return { chats, complete }
}

// Most recently used first.
export function pastChats(id: BotId): PastChat[] {
  return readPast(id).chats.map((c) => c.info).sort((a, b) => b.at.localeCompare(a.at))
}

// Null when a chat can't be read, so nobody treats its session as unused.
export function sessionIdsInUse(id: BotId): Set<string> | null {
  const { chats, complete } = readPast(id)
  return complete ? new Set([readChat(id).sessionId, ...chats.map((c) => c.sessionId)].filter((s) => s !== null)) : null
}

// Everything said in every chat, oldest first. An employee is in one chat at a
// time, so this is the order it happened.
export function readTimeline(id: BotId): ChatItem[] {
  const past = readPast(id).chats.flatMap(({ info }) => ChatSchema.parse(JSON.parse(readText(pastFile(id, info.id))!)).items)
  const { items } = readChat(id)
  return past.length ? [...past, ...items].sort((a, b) => a.at.localeCompare(b.at)) : items
}

// A chat with nothing but the hire welcome has nothing to keep.
function isUntouched(chat: Chat): boolean {
  return chat.items.every((i) => i.kind === 'assistant' && i.welcome)
}

function putAway(chat: Chat): void {
  if (isUntouched(chat)) return
  const chatId = chat.id ?? randomUUID()
  writeAtomic(pastFile(chat.botId, chatId), JSON.stringify({ ...chat, id: chatId }, null, 2) + '\n')
}

// False when the current chat is still untouched, so it already is a new one.
export function newChat(id: BotId): boolean {
  const chat = readChat(id)
  if (isUntouched(chat)) return false
  putAway(chat)
  writeChat({ id: randomUUID(), botId: id, sessionId: null, items: [] })
  return true
}

// False when there is no such past chat. The current one is saved before it is
// replaced, so stopping at any point loses neither.
export function openChat(id: BotId, chatId: string): boolean {
  const raw = CHAT_ID.test(chatId) ? readText(pastFile(id, chatId)) : null
  const current = readChat(id)
  if (raw === null || chatId === current.id) return false
  const next = { ...ChatSchema.parse(JSON.parse(raw)), id: chatId }
  putAway(current)
  writeChat(next)
  fs.rmSync(pastFile(id, chatId), { force: true })
  return true
}

function memoryFile(id: BotId): string {
  return dataPath('memory', `${id}.md`)
}

export function readMemory(id: BotId): MemoryEntry[] {
  return parseMemory(readText(memoryFile(id)) ?? '')
}

export function writeMemory(id: BotId, entries: MemoryEntry[]): void {
  writeAtomic(memoryFile(id), serializeMemory(entries))
}

export function appendMemory(id: BotId, note: string): MemoryEntry {
  const entry = { date: today(), text: oneLine(note) }
  writeMemory(id, [...readMemory(id), entry])
  return entry
}

function loadHandbookVersions(): HandbookVersion[] {
  const raw = readText(HANDBOOK_FILE)
  return raw === null ? [] : HandbookFileSchema.parse(JSON.parse(raw)).versions
}

// Prompts fall back to the default handbook when the file is unreadable; saves
// load strictly instead, so they never overwrite the history it holds.
export function readHandbookVersions(): HandbookVersion[] {
  try {
    return loadHandbookVersions()
  } catch (e) {
    // Another client's handbook is not a broken one: nothing may go on without the right one.
    if (e instanceof WorkspaceError) throw e
    console.error('will-bot: failed to read the team handbook', e)
    return []
  }
}

export function readHandbook(): Handbook {
  return currentHandbook(readHandbookVersions())
}

function writeHandbookVersions(before: HandbookVersion[], after: HandbookVersion[]): HandbookVersion[] {
  if (after !== before) writeAtomic(HANDBOOK_FILE, JSON.stringify({ versions: after }, null, 2) + '\n')
  return after
}

export function saveHandbook(next: Handbook, by: string): HandbookVersion[] {
  const versions = loadHandbookVersions()
  return writeHandbookVersions(versions, addVersion(versions, next, by, new Date()))
}

export function restoreHandbook(version: number): HandbookVersion[] {
  const versions = loadHandbookVersions()
  return writeHandbookVersions(versions, restoreVersion(versions, version, new Date()))
}

export function appendAboutMe(note: string, by: string): void {
  const current = readHandbook()
  const text = oneLine(note)
  if (current.aboutMe.some((e) => oneLine(e.text).toLowerCase() === text.toLowerCase())) return
  saveHandbook({ howWeWork: current.howWeWork, aboutMe: [...current.aboutMe, { date: today(), text }] }, by)
}

// Outside the employee's working folder, so it cannot read the expected answers.
function evalsFile(id: BotId): string {
  return dataPath('evals', `${id}.json`)
}

export function loadEvals(id: BotId): EvalFile {
  const raw = readText(evalsFile(id))
  return raw === null ? EMPTY_EVAL_FILE : EvalFileSchema.parse(JSON.parse(raw))
}

// Display falls back to no tests when the file is unreadable; changes load
// strictly instead, so they never overwrite the tests and runs it holds.
export function readEvals(id: BotId): EvalFile {
  try {
    return loadEvals(id)
  } catch (e) {
    console.error(`will-bot: failed to read the tests for ${id}`, e)
    return EMPTY_EVAL_FILE
  }
}

// Saving comes before the first test of a run, so this also keeps a retired
// employee's tests from starting.
export function updateEvals(id: BotId, change: (file: EvalFile) => EvalFile): EvalFile {
  const bot = getBot(id)
  if (bot && isRetired(bot)) throw new Error(`${bot.name} is retired, so its tests can't run or change.`)
  const next = change(loadEvals(id))
  writeAtomic(evalsFile(id), JSON.stringify(next, null, 2) + '\n')
  return next
}

// The default folder is created on first use; a folder the user chose must already exist.
export function ensureFolder(bot: Bot): string {
  assertOwnFolders([bot.folder, ...bot.extraFolders])
  if (bot.folder === defaultFolder(bot.id)) fs.mkdirSync(bot.folder, { recursive: true, mode: 0o700 })
  return fs.realpathSync(bot.folder)
}

export function readUsage(): Usage | null {
  const raw = readText(USAGE_FILE)
  if (raw === null) return null
  try {
    return UsageSchema.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

export function writeUsage(usage: Usage): void {
  writeAtomic(USAGE_FILE, JSON.stringify(usage, null, 2) + '\n')
}

export function readRoutines(): Routine[] {
  const raw = readText(ROUTINES_FILE)
  return raw === null ? [] : RoutinesFileSchema.parse(JSON.parse(raw))
}

export function saveRoutines(routines: Routine[]): void {
  writeAtomic(ROUTINES_FILE, JSON.stringify(routines, null, 2) + '\n')
  const wanted = holdSchedulerLock() && keepsAwake(routines)
  syncKeepAwake(wanted)
}

export function loadRunHistory(): Record<string, RoutineRun[]> {
  const raw = readText(RUN_HISTORY_FILE)
  return raw === null ? {} : RunHistoryFileSchema.parse(JSON.parse(raw))
}

function readRunHistoryFile(): Record<string, RoutineRun[]> {
  try {
    return loadRunHistory()
  } catch (e) {
    console.error('will-bot: failed to read routine history', e)
    return {}
  }
}

export function readAllRunHistory(): Record<string, RoutineRun[]> {
  return readRunHistoryFile()
}

export function readRunHistory(routineId: string): RoutineRun[] {
  return readRunHistoryFile()[routineId] ?? []
}

export function recordRuns(entries: ReadonlyArray<readonly [routineId: string, run: RoutineRun]>): void {
  if (entries.length === 0) return
  try {
    const history = readRunHistoryFile()
    for (const [routineId, run] of entries) {
      history[routineId] = appendRun(history[routineId] ?? [], run)
    }
    writeAtomic(RUN_HISTORY_FILE, JSON.stringify(history, null, 2) + '\n')
  } catch (e) {
    console.error('will-bot: failed to record routine history', e)
  }
}

function deleteRunHistory(ids: string[]): void {
  try {
    const history = readRunHistoryFile()
    if (!ids.some((id) => Object.hasOwn(history, id))) return
    for (const id of ids) delete history[id]
    writeAtomic(RUN_HISTORY_FILE, JSON.stringify(history, null, 2) + '\n')
  } catch (e) {
    console.error('will-bot: failed to delete routine history', e)
  }
}

function readWatchFile(): Record<string, WatchEntry> {
  try {
    const raw = readText(WATCH_FILE)
    return raw === null ? {} : WatchFileSchema.parse(JSON.parse(raw))
  } catch (e) {
    console.error('will-bot: failed to read routine watch output', e)
    return {}
  }
}

export function readWatch(id: string): WatchEntry | null {
  return readWatchFile()[id] ?? null
}

export function saveWatch(id: string, entry: WatchEntry): void {
  const entries = readWatchFile()
  entries[id] = entry
  writeAtomic(WATCH_FILE, JSON.stringify(entries, null, 2) + '\n')
}

function deleteWatch(ids: string[]): void {
  try {
    const entries = readWatchFile()
    if (!ids.some((id) => Object.hasOwn(entries, id))) return
    for (const id of ids) delete entries[id]
    writeAtomic(WATCH_FILE, JSON.stringify(entries, null, 2) + '\n')
  } catch (e) {
    console.error('will-bot: failed to delete routine watch output', e)
  }
}

export function resetWatchFires(botId: BotId): void {
  const routines = readRoutines()
  const needsReset = routines.some((r) => r.botId === botId && r.watchFires !== 0)
  if (!needsReset) return
  saveRoutines(routines.map((r) => (r.botId === botId ? { ...r, watchFires: 0 } : r)))
}

// Off, not deleted: what they were and what they did stays.
export function turnOffRoutines(botId: BotId): void {
  const routines = readRoutines()
  if (!routines.some((r) => r.botId === botId && r.enabled)) return
  saveRoutines(routines.map((r) => (r.botId === botId && r.enabled ? { ...r, enabled: false, nextRunAt: null } : r)))
}

export function createRoutine(botId: BotId, input: RoutineInput, now: Date = new Date(), enabled = true): Routine {
  const routine = newRoutine(randomUUID(), botId, input, now, enabled)
  saveRoutines([...readRoutines(), routine])
  return routine
}

export function updateRoutine(id: string, patch: RoutinePatch, now: Date = new Date(), byUser = false): Routine | null {
  const routines = readRoutines()
  const routine = routines.find((r) => r.id === id)
  if (!routine) return null
  const updated = patchRoutine(routine, patch, now, byUser)
  saveRoutines(routines.map((r) => (r.id === id ? updated : r)))
  const resetWatch = updated.precheck?.command !== routine.precheck?.command || updated.precheck?.mode !== 'watch'
  if (resetWatch) deleteWatch([id])
  return updated
}

export function deleteRoutine(id: string): Routine | null {
  const routines = readRoutines()
  const routine = routines.find((r) => r.id === id)
  if (!routine) return null
  saveRoutines(routines.filter((r) => r.id !== id))
  deleteRunHistory([id])
  deleteWatch([id])
  return routine
}

const SCHEDULER_LOCK = dataPath('scheduler.lock')

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// Only one server process may run routines against this data folder, so a dev
// server started next to the background service cannot fire them twice. A
// lock left by a dead process is taken over.
export function holdSchedulerLock(): boolean {
  const holder = Number(readText(SCHEDULER_LOCK)?.trim())
  if (holder === process.pid) return true
  if (Number.isInteger(holder) && holder > 0 && alive(holder)) return false
  writeAtomic(SCHEDULER_LOCK, `${process.pid}\n`)
  return true
}

// Backlog rules the user confirmed, one set per pull, environment and site. The
// version comes from what they say, so the same rules always have the same one.
const SavedRulesSchema = z.array(z.object({ rules: BacklogRulesSchema, confirmedAt: z.string(), sources: z.array(z.string()), assumed: z.array(z.string()) }))

function savedRules(): z.infer<typeof SavedRulesSchema> {
  const raw = readText(BACKLOG_RULES_FILE)
  return raw === null ? [] : SavedRulesSchema.parse(JSON.parse(raw))
}

const mappingOf = (rules: BacklogRules): Mapping =>
  ({ ...rules, version: `confirmed-${createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 8)}`, synthetic: false })

export const readBacklogRules = (): Mapping[] => savedRules().map((s) => mappingOf(s.rules))

export function saveBacklogRules(rules: BacklogRules, sources: string[], assumed: string[], now: Date = new Date()): Mapping {
  const others = savedRules().filter(({ rules: r }) => r.pull !== rules.pull || r.environment !== rules.environment || r.site !== rules.site)
  // Parsed first, so the version is the one a later read gives.
  const next = SavedRulesSchema.parse([...others, { rules, confirmedAt: now.toISOString(), sources, assumed }])
  writeAtomic(BACKLOG_RULES_FILE, JSON.stringify(next, null, 2) + '\n')
  return mappingOf(next.at(-1)!.rules)
}

export function readItems(): Item[] {
  const raw = readText(ITEMS_FILE)
  return raw === null ? [] : ItemsFileSchema.parse(JSON.parse(raw))
}

export function listItems(): Item[] {
  return readItems()
}

export function saveItems(items: Item[]): void {
  const next = prune(ItemsFileSchema.parse(items), new Date())
  assertItemCaps(next)
  writeAtomic(ITEMS_FILE, JSON.stringify(next, null, 2) + '\n')
  for (const bot of listBots()) publish(bot.id, { type: 'items' })
}

export function createItem(botId: BotId, input: ItemInput): Item {
  const item = newItem(botId, input, new Date())
  saveItems([...readItems(), item])
  return item
}

export function updateItem(id: string, patch: ItemPatch, by: 'user' | BotId): Item | null {
  const items = readItems()
  const item = items.find((i) => i.id === id)
  if (!item || !getBot(item.botId)) return null
  if (by !== 'user' && by !== item.botId) throw new Error('You can change only your own items.')
  const updated = patchItem(item, patch, new Date())
  saveItems(items.map((i) => i.id === id ? updated : i))
  const verb = by === 'user' ? 'You marked' : 'Marked'
  const changed = by === 'user' ? 'You changed' : 'Changed'
  const label = patch.status ? `${verb} '${updated.title}' ${patch.status.replace('_', ' ')}`
    : `${changed} '${updated.title}'`
  const activity: ChatItem = {
    kind: 'activity', id: randomUUID(), botId: item.botId, label, at: updated.updatedAt,
  }
  upsertChatItem(item.botId, activity)
  publish(item.botId, { type: 'item', item: activity })
  return updated
}
