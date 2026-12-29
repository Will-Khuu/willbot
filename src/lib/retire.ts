import fs from 'node:fs'
import { closeSession, markChiefStale } from './agent'
import { sha256 } from './artifacts'
import { contactFor, ownItems } from './asks'
import { isRetired } from './employee'
import { forgetRuns, releaseTasks, TaskError } from './engine'
import { stopImproving } from './improver'
import { isOpen } from './items'
import { textVersion } from './reports'
import { isOver, type Run } from './runs'
import { chatState } from './runtime'
import { getRun, openRuns, openSuggestions, runsOf, tasksTiedTo, updateSuggestion, waitingRuns } from './runStore'
import { deleteBot, getBot, listBots, loadEvals, MAX_BOTS, pastChats, readChat, readItems, readMemory, readRoutines, setRetired, turnOffRoutines } from './store'
import type { Bot, BotId } from './types'

// How an employee leaves. Retiring stops its work and keeps everything it did,
// and can be undone. Only a retired employee can be deleted for good, and only
// after the user has seen what that removes.

type TaskLine = { id: string; goal: string; employee: string }
const lineOf = (run: Run): TaskLine => ({ id: run.id, goal: run.brief.goal, employee: getBot(run.employeeId)?.name ?? 'a deleted employee' })

// What an employee is still responsible for, to look at before retiring it.
export type Duties = {
  // It is busy in its own chat, or waits there for an answer. That stops.
  busy: boolean
  // Its own work under way, which stops.
  stops: TaskLine[]
  // Work it asked others for, which goes on.
  asked: TaskLine[]
  // Work others do that it reviews, which goes on without that review.
  reviews: TaskLine[]
  // Tasks of either kind that wait for the user, who can still decide.
  decisions: TaskLine[]
  // Tracked items that stay open.
  items: string[]
  // Routines that are turned off.
  routines: string[]
}

export function dutiesOf(botId: BotId): Duties {
  const open = openRuns()
  const stops = open.filter((r) => r.employeeId === botId)
  const own = new Set(stops.map((r) => r.id))
  // A part of a task that stops is stopped with it.
  const stopsToo = (run: Run): boolean => {
    if (own.has(run.id)) return true
    const parent = run.parentRunId ? getRun(run.parentRunId) : null
    return parent !== null && stopsToo(parent)
  }
  const goesOn = open.filter((r) => !stopsToo(r))
  const waiting = waitingRuns().map(({ run }) => run).filter((r) => !stopsToo(r))
  return {
    busy: chatState(botId) !== 'idle',
    stops: stops.map(lineOf),
    asked: goesOn.filter((r) => r.requesterId === botId).map(lineOf),
    reviews: goesOn.filter((r) => r.reviewerId === botId && r.brief.criteria.length > 0).map(lineOf),
    decisions: waiting.filter((r) => r.employeeId === botId || contactFor(r) === botId).map(lineOf),
    items: ownItems().filter((i) => i.botId === botId && isOpen(i)).map((i) => i.title),
    routines: readRoutines().filter((r) => r.botId === botId && r.enabled).map((r) => r.name),
  }
}

// Nothing of an employee's may go on, or start again by itself when it is restored.
function settle(bot: Bot): void {
  turnOffRoutines(bot.id)
  for (const s of openSuggestions()) if (s.employeeId === bot.id) updateSuggestion(s.id, () => ({ status: 'failed', error: `${bot.name} was retired.` }))
  stopImproving(bot.id)
}

// Every step can be repeated. The mark comes first: from then on nothing new starts.
export async function retire(botId: BotId): Promise<void> {
  const bot = getBot(botId)
  if (!bot) throw new TaskError('There is no employee with that id.')
  if (bot.builtin === 'chief') throw new TaskError("The Chief of Staff can't be retired.")
  if (!isRetired(bot)) setRetired(botId, new Date().toISOString())
  settle(bot)
  releaseTasks(botId)
  await closeSession(botId)
  markChiefStale()
}

export function restore(botId: BotId): void {
  const bot = getBot(botId)
  if (!bot || !isRetired(bot)) throw new TaskError('That employee is not retired.')
  if (listBots().length >= MAX_BOTS) throw new TaskError(`Your team is full (${MAX_BOTS} employees). Retire someone first.`)
  settle(bot)
  setRetired(botId, null)
  markChiefStale()
}

// What deleting a retired employee for good removes, and what it leaves.
export type PurgePreview = {
  // Names exactly this preview. Deleting needs it back, so what is deleted is what was shown.
  id: string
  name: string
  // Removed: the tasks it worked on. waiting of them still wait for the user.
  worked: number
  waiting: number
  // Kept: other employees' tasks that it asked for or reviewed.
  requested: number
  reviewed: number
  // Removed.
  items: number
  routines: number
  chats: number
  memory: number
  tests: number
  // Kept on disk.
  delivered: string[]
  folder: string
  // Kept, but each has a part made by this employee, or was a part of its work.
  tied: TaskLine[]
  // Why it can't be deleted now.
  problem: string | null
}

export function purgePreview(botId: BotId): PurgePreview {
  const bot = getBot(botId)
  if (!bot || !isRetired(bot)) throw new TaskError('Only a retired employee can be deleted. Retire it first.')
  const runs = runsOf(botId, -1)
  const worked = runs.filter((r) => r.employeeId === botId)
  const others = runs.filter((r) => r.employeeId !== botId)
  const requested = others.filter((r) => r.requesterId === botId)
  const reviewed = others.filter((r) => r.reviewerId === botId)
  const items = readItems().filter((i) => i.botId === botId)
  const routines = readRoutines().filter((r) => r.botId === botId)
  const chat = readChat(botId)
  const chats = [...(chat.items.length ? [{ id: chat.id ?? 'first', at: chat.items.at(-1)!.at }] : []), ...pastChats(botId)]
  const memory = readMemory(botId)
  const { tests } = loadEvals(botId)
  // A report is delivered as a page and as text.
  const files = worked.flatMap((r) => (r.deliveredPath ? [r.deliveredPath, textVersion(r.deliveredPath)] : []))
  const delivered = [...new Set(files)].filter((f) => fs.existsSync(f)).sort()
  const tied = tasksTiedTo(botId)
  const unfinished = tied.filter((r) => !isOver(r.status))
  const state = (list: Run[]) => list.map((r) => [r.id, r.status])
  const seen = [bot.name, bot.folder, state(worked), state(requested), state(reviewed), state(tied), items, routines, chats, memory, tests, delivered]
  return {
    id: sha256(JSON.stringify(seen)), name: bot.name,
    worked: worked.length, waiting: worked.filter((r) => r.status === 'waiting_human').length, requested: requested.length, reviewed: reviewed.length,
    items: items.length, routines: routines.length, chats: chats.length, memory: memory.length, tests: tests.length,
    delivered, folder: bot.folder, tied: tied.map(lineOf),
    problem: unfinished.length ? `Its work is part of ${unfinished.length === 1 ? 'a task that is' : `${unfinished.length} tasks that are`} not finished: ${unfinished.map((r) => r.brief.goal).join('; ')}. Finish or cancel that first.` : null,
  }
}

// Synchronous from the check to the last file, so nothing changes in between.
export function purge(botId: BotId, previewId: string): void {
  const preview = purgePreview(botId)
  if (preview.id !== previewId) throw new TaskError('Something changed after you opened this. Nothing was deleted. Look at what would be deleted now, then decide.')
  if (preview.problem) throw new TaskError(preview.problem)
  stopImproving(botId)
  forgetRuns(botId)
  deleteBot(botId)
}
