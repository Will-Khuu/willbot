import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { publish } from './runtime'
import { assertItemCaps, ItemsFileSchema, newItem, patchItem, prune, type Item, type ItemInput, type ItemPatch } from './items'
import { syncKeepAwake } from './keepAwake'
import { lastLine, lastReplyAt, type LastLine } from './chatlog'
import { addVersion, currentHandbook, restoreVersion } from './handbook'
import { EMPTY_EVAL_FILE } from './evals'
import { parseMemory, serializeMemory, oneLine, today } from './memory'
import { appendRun, newRoutine, patchRoutine, RoutinesFileSchema, RunHistoryFileSchema, type Routine, type RoutineInput, type RoutinePatch, type RoutineRun } from './routines'
import {
  BotsFileSchema,
  ChatSchema,
  EvalFileSchema,
  HandbookFileSchema,
  type Bot,
  type BotId,
  type Chat,
  type ChatItem,
  type EvalFile,
  type Handbook,
  type HandbookVersion,
  type MemoryEntry,
} from './types'
import { UsageSchema, type Usage } from './usage'

// Turbopack's build treats path.join and path.resolve as file references and walks
// every folder they could name, following symlinks. A symlink in an employee's
// folder that points outside the project then crashes the build. Plain string
// joins keep data/ out of the build.
const DATA_DIR = `${process.cwd()}${path.sep}data`
const dataPath = (...parts: string[]): string => [DATA_DIR, ...parts].join(path.sep)
const BOTS_FILE = dataPath('bots.json')
const USAGE_FILE = dataPath('usage.json')
const ITEMS_FILE = dataPath('items.json')
const ROUTINES_FILE = dataPath('routines.json')
const RUN_HISTORY_FILE = dataPath('routine-runs.json')
const WATCH_FILE = dataPath('routine-watch.json')
const HANDBOOK_FILE = dataPath('handbook.json')
const WatchEntrySchema = z.object({ output: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/), at: z.string() })
const WatchFileSchema = z.record(z.string(), WatchEntrySchema)
type WatchEntry = z.infer<typeof WatchEntrySchema>
const BOT_ID = /^[a-z0-9-]{1,40}$/
export const MAX_BOTS = 20

type ChatSummary = { last: LastLine | null; lastReplyAt: string | null }

type Seed = Pick<Bot, 'id' | 'name' | 'job' | 'builtin'>

const EGG_JOB = [
  'Designs and hires new will-bot employees.',
  'Asks me two or three quick preference questions first (what the employee is for, model, browser), then hires it with the hire tool.',
  'Writes each job as one or two plain sentences.',
  'Every employee gets the router on unless I ask for one fixed model. Coding employees work to the poteto-mode bar.',
  'For a job search, offers the job-search starter pack with the job-scout, application-tracker, interview-coach, and followup-drafter templates.',
  'Talks casually, a little mad-scientist, in short lowercase messages.',
].join(' ')

const SEED: Seed[] = [
  { id: 'chief', name: 'Chief of Staff', job: 'Coordinates the other employees and gives me short summaries.', builtin: 'chief' },
  {
    id: 'research',
    name: 'Research Bot',
    job: 'Researches a topic on the web and writes a brief with sources to its folder. For anything beyond a quick lookup, uses the deep-research skill: plans first, runs parallel subagents scaled to the question (each with a clear goal, output format and limits), searches broad then narrow, and checks every citation before writing.',
    builtin: null,
  },
  { id: 'builder', name: 'Builder Bot', job: 'Makes small code changes in its folder.', builtin: null },
  { id: 'egg', name: 'Dr Egg', job: EGG_JOB, builtin: null },
]

function defaultFolder(id: BotId): string {
  return dataPath('workspaces', id)
}

function newBot(seed: Seed, createdAt: string): Bot {
  return {
    ...seed,
    template: null,
    folder: defaultFolder(seed.id),
    extraFolders: [],
    model: null,
    browser: seed.id === 'builder',
    router: true,
    hire: seed.id === 'egg',
    paused: false,
    createdAt,
  }
}

// Chats and memory hold what the user told their employees: owner-only.
function writeAtomic(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, contents, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

export function isBotId(id: string): boolean {
  return BOT_ID.test(id)
}

export function listBots(): Bot[] {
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
    hire: b.hire ?? false,
  }))
}

function saveBots(bots: Bot[]): void {
  writeAtomic(BOTS_FILE, JSON.stringify(bots, null, 2) + '\n')
}

export function getBot(id: BotId): Bot | null {
  return listBots().find((b) => b.id === id) ?? null
}

export type BotSettings = Partial<Pick<Bot, 'model' | 'browser' | 'router' | 'hire' | 'template'>>

// Returns null when the team is full.
export function createBot(name: string, job: string, settings: BotSettings = {}): Bot | null {
  const bots = listBots()
  if (bots.length >= MAX_BOTS) return null
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'bot'
  const id = `${slug}-${randomUUID().slice(0, 4)}`
  const bot = { ...newBot({ id, name, job, builtin: null }, new Date().toISOString()), ...settings }
  saveBots([...bots, bot])
  return bot
}

export type BotPatch = Partial<Pick<Bot, 'name' | 'job' | 'paused' | 'folder' | 'extraFolders' | 'model' | 'browser' | 'router' | 'hire'>>

export function updateBot(id: BotId, patch: BotPatch): Bot | null {
  const bots = listBots()
  const i = bots.findIndex((b) => b.id === id)
  if (i < 0) return null
  const next = { ...bots[i]!, ...patch }
  bots[i] = next
  saveBots(bots)
  return next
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
  saveBots(listBots().filter((b) => b.id !== id))
  fs.rmSync(chatFile(id), { force: true })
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
  writeChat({ ...chat, sessionId })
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

function loadEvals(id: BotId): EvalFile {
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

export function updateEvals(id: BotId, change: (file: EvalFile) => EvalFile): EvalFile {
  const next = change(loadEvals(id))
  writeAtomic(evalsFile(id), JSON.stringify(next, null, 2) + '\n')
  return next
}

// The default folder is created on first use; a folder the user chose must already exist.
export function ensureFolder(bot: Bot): string {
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
  const wanted = holdSchedulerLock() && routines.some((routine) => routine.enabled)
  syncKeepAwake(wanted)
}

function readRunHistoryFile(): Record<string, RoutineRun[]> {
  try {
    const raw = readText(RUN_HISTORY_FILE)
    if (raw === null) return {}
    const parsed = RunHistoryFileSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) throw parsed.error
    return parsed.data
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
