import { randomUUID } from 'node:crypto'
import type { CatalogEntry } from './catalog'
import { entryOf, listCatalog } from './marketplace'
import { addExtraFolder, createBot, createRoutine, deleteBot, ensureFolder, getBot, listBots, updateBot, upsertChatItem } from './store'
import { MAX_BOTS, type Bot, type BotId, type Model } from './types'

// The one way an employee joins the team, from the marketplace or Dr Egg.
// Everything here is synchronous, so two clicks cannot hire the same entry twice.

export class HireError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type HireInput = { name: string; job: string; model: Model; browser: boolean; router: boolean; entry: CatalogEntry | null }
// relinked: employees given the new one's folder. The caller marks their sessions stale.
export type Hired = { bot: Bot; relinked: BotId[] }

export function pickNewest(bots: readonly Bot[], template: string): Bot | null {
  return bots.filter((b) => b.template === template)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null
}

function removeQuietly(id: BotId): void {
  try {
    deleteBot(id)
  } catch (e) {
    console.error(`will-bot: could not fully undo the hire of ${id}`, e)
  }
}

export function hireEmployee(h: HireInput): Hired {
  const { entry } = h
  const team = listBots()
  if (entry && team.some((b) => b.template === entry.id)) throw new HireError(409, `${entry.name} is already on your team.`)
  const bot = createBot(h.name, h.job, { model: h.model, browser: h.browser, router: h.router, template: entry?.id ?? null })
  if (!bot) throw new HireError(400, `Your team is full (${MAX_BOTS} employees). Remove someone first.`)
  if (!entry) return { bot, relinked: [] }

  const readers = team.filter((b) => entryOf(b)?.readsFolderOf === entry.id)
  try {
    const source = entry.readsFolderOf ? pickNewest(team, entry.readsFolderOf) : null
    if (source) addExtraFolder(bot.id, ensureFolder(source))
    for (const reader of readers) addExtraFolder(reader.id, ensureFolder(bot))
    for (const routine of entry.routines) createRoutine(bot.id, routine, undefined, false)
    upsertChatItem(bot.id, { kind: 'assistant', id: randomUUID(), botId: bot.id, text: entry.welcome, welcome: true, at: new Date().toISOString() })
  } catch (e) {
    for (const reader of readers) updateBot(reader.id, { extraFolders: reader.extraFolders })
    removeQuietly(bot.id)
    throw new HireError(500, `Could not hire ${h.name}: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { bot: getBot(bot.id) ?? bot, relinked: readers.map((b) => b.id) }
}

export function hireFromCatalog(id: string): Hired {
  const entry = listCatalog().find((e) => e.id === id && e.listed)
  if (!entry) throw new HireError(404, 'That employee is not in the marketplace.')
  return hireEmployee({ name: entry.name, job: entry.job, ...entry.settings, entry })
}
